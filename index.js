import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import makeWASocket, { DisconnectReason } from '@whiskeysockets/baileys';
import { MongoClient } from 'mongodb';
import pino from 'pino';
import QRCode from 'qrcode';
import { useMongoAuthState } from './mongoAuth.js';
import { getPairingQrSvg } from './pairingQr.js';
import {
  createStatsPipeline,
  createPendingActionStore,
  formatDate,
  formatDetailedStatsMessage,
  formatPeriodLabel,
  formatStatsMessage,
  getDateRangePeriod,
  getReconnectDelay,
  getWhatsAppHealth,
  HELP_TEXT,
  parseDate,
  parseTransactionText,
  timestampOnDate,
} from './ledger.js';

const logger = pino({ level: 'warn' });
const mongoUri = process.env.MONGO_URI;
const pairingMode = process.env.WA_PAIRING_MODE ?? 'code';
const pairingQrTtlMs = 2 * 60 * 1000;

if (!mongoUri) {
  throw new Error('Missing required environment variable: MONGO_URI');
}

if (!['code', 'qr'].includes(pairingMode)) {
  throw new Error('WA_PAIRING_MODE must be either "code" or "qr"');
}

const port = Number(process.env.PORT ?? 3000);
let whatsappConnected = false;
let reconnectAttempts = 0;
let stableConnectionTimer;
let activePairingQr;
let pairingQrGeneration = 0;
const httpServer = createServer((request, response) => {
  const requestUrl = new URL(request.url ?? '/', 'http://localhost');
  if (requestUrl.pathname === '/pairing-qr') {
    const svg = getPairingQrSvg(
      activePairingQr,
      requestUrl.searchParams.get('token'),
    );
    if (!svg) {
      response.writeHead(404, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      });
      response.end('QR unavailable or expired');
      return;
    }

    response.writeHead(200, {
      'cache-control': 'no-store, max-age=0',
      'content-type': 'image/svg+xml; charset=utf-8',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
    response.end(svg);
    return;
  }

  if (request.url?.split('?')[0] === '/health') {
    const health = getWhatsAppHealth(whatsappConnected);
    response.writeHead(health.statusCode, {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
    });
    response.end(JSON.stringify(health.body));
    return;
  }

  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('ok');
});

await new Promise((resolve, reject) => {
  httpServer.once('error', reject);
  httpServer.listen(port, '0.0.0.0', resolve);
});

const client = new MongoClient(mongoUri);
await client.connect();

const database = client.db('ledger');
const txCollection = database.collection('tx');
const authCollection = database.collection('auth');
const settlementStateCollection = database.collection('settlementState');
await txCollection.createIndex({ groupId: 1, createdAt: -1 });
const pendingActions = createPendingActionStore();

function reply(sock, jid, message, text) {
  return sock.sendMessage(jid, { text }, { quoted: message });
}

function currentMonthStart(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

const initialPeriodId = '__initial_period_start__';
await settlementStateCollection.updateOne(
  { _id: initialPeriodId },
  { $setOnInsert: { periodStart: currentMonthStart() } },
  { upsert: true },
);
const initialPeriodState = await settlementStateCollection.findOne({
  _id: initialPeriodId,
});
if (!initialPeriodState?.periodStart) {
  throw new Error('Missing initial settlement period start');
}
const initialPeriodStart = initialPeriodState.periodStart;

async function getSettlementPeriodStart(groupId) {
  await settlementStateCollection.updateOne(
    { _id: groupId },
    { $setOnInsert: { periodStart: initialPeriodStart } },
    { upsert: true },
  );
  const state = await settlementStateCollection.findOne({ _id: groupId });
  if (!state?.periodStart) {
    throw new Error(`Missing settlement period state for group ${groupId}`);
  }
  return state.periodStart;
}

function extractText(content) {
  let message = content;
  while (message?.ephemeralMessage?.message) {
    message = message.ephemeralMessage.message;
  }
  return message?.conversation ?? message?.extendedTextMessage?.text;
}

function parseTransactionCommand(text, groupId, user, pushName) {
  const parsed = parseTransactionText(text);
  if (!parsed) {
    return null;
  }

  const transaction = {
    groupId,
    user,
    ...parsed,
  };
  if (typeof pushName === 'string' && pushName.trim()) {
    transaction.userName = pushName.trim();
  }
  return transaction;
}

function transactionTypeLabel(type) {
  return type === 'expense' ? '支出' : '放入';
}

async function askRecordConfirmation(
  sock,
  message,
  transaction,
  editTransactionId,
  targetDate,
) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;
  const isEdit = editTransactionId !== undefined;
  pendingActions.set(groupId, user, {
    kind: isEdit ? 'confirm-edit' : 'confirm-record',
    transaction,
    transactionId: editTransactionId,
    targetDate,
  });
  const actionText = isEdit ? '修改為' : '記錄';
  const noteLine = transaction.note ? `\n備註：${transaction.note}` : '';

  await reply(
    sock,
    groupId,
    message,
    `請確認${actionText}${transactionTypeLabel(transaction.type)}：\n金額：${transaction.amount}${noteLine}\n回覆 1 確定，或 2 修改。`,
  );
}

async function runDailyAction(sock, message, action, date, endDate = date) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;
  const period = getDateRangePeriod(date, endDate);
  const startLabel = formatDate(date);
  const endLabel = formatDate(endDate);
  const label =
    startLabel === endLabel ? startLabel : `${startLabel} 至 ${endLabel}`;

  if (action === 'view') {
    const [stats] = await txCollection
      .aggregate(createStatsPipeline(groupId, period))
      .toArray();
    const transactions = await txCollection
      .find(
        { groupId, createdAt: { $gte: period.start, $lt: period.end } },
        {
          projection: {
            createdAt: 1,
            type: 1,
            amount: 1,
            note: 1,
            user: 1,
            userName: 1,
          },
        },
      )
      .sort({ createdAt: 1, _id: 1 })
      .toArray();
    await reply(
      sock,
      groupId,
      message,
      formatDetailedStatsMessage(label, stats ?? {}, transactions),
    );
    return;
  }

  if (action === 'edit') {
    const transactions = await txCollection
      .find({ groupId, user, createdAt: { $gte: period.start, $lt: period.end } })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    if (transactions.length === 0) {
      await reply(sock, groupId, message, `${label} 沒有你可修改的紀錄。`);
      return;
    }

    pendingActions.set(groupId, user, { kind: 'choose-edit', transactions });
    const choices = transactions.map(
      (transaction, index) => {
        const note = transaction.note ? ` ${transaction.note}` : '';
        return `${index + 1}. ${transactionTypeLabel(transaction.type)} ${transaction.amount}${note}`;
      },
    );
    await reply(
      sock,
      groupId,
      message,
      `${label} 你的紀錄：\n${choices.join('\n')}\n請輸入要修改的紀錄編號。`,
    );
    return;
  }

  pendingActions.set(groupId, user, { kind: 'choose-add-type', date });
  await reply(
    sock,
    groupId,
    message,
    `要在 ${label} 增加哪種紀錄？\n1 支出\n2 放入`,
  );
}

async function handlePendingAction(sock, message, text, action) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;

  if (action.kind === 'confirm-record' || action.kind === 'confirm-edit') {
    if (text === '1') {
      pendingActions.remove(groupId, user);
      if (action.kind === 'confirm-edit') {
        const updates = {
          type: action.transaction.type,
          amount: action.transaction.amount,
          note: action.transaction.note,
          updatedAt: new Date(),
        };
        if (action.transaction.userName) {
          updates.userName = action.transaction.userName;
        }
        const result = await txCollection.updateOne(
          { _id: action.transactionId, groupId, user },
          { $set: updates },
        );
        await reply(
          sock,
          groupId,
          message,
          result.modifiedCount === 1 ? '已修改 ✅' : '紀錄已不存在或內容未變更',
        );
      } else {
        await txCollection.insertOne({
          ...action.transaction,
          createdAt: action.targetDate ? timestampOnDate(action.targetDate) : new Date(),
        });
        await reply(sock, groupId, message, '已記錄 ✅');
      }
      return;
    }

    if (text === '2') {
      if (action.kind === 'confirm-edit') {
        pendingActions.set(groupId, user, {
          kind: 'enter-edit-command',
          transactionId: action.transactionId,
        });
        await reply(
          sock,
          groupId,
          message,
          '請輸入修改後的完整指令，例如：用 120 早餐 或 入 500 薪水。',
        );
      } else {
        pendingActions.remove(groupId, user);
        await reply(
          sock,
          groupId,
          message,
          '已取消待確認紀錄。請重新輸入修改後的完整指令。',
        );
      }
      return;
    }

    await reply(sock, groupId, message, '請回覆 1 確定，或 2 修改。');
    return;
  }

  if (action.kind === 'confirm-delete') {
    if (text === '1') {
      pendingActions.remove(groupId, user);
      const result = await txCollection.deleteOne({
        _id: action.transactionId,
        groupId,
        user,
      });
      await reply(
        sock,
        groupId,
        message,
        result.deletedCount === 1 ? '已刪除 ✅' : '這筆紀錄已不存在，未刪除',
      );
    } else if (text === '2') {
      pendingActions.remove(groupId, user);
      await reply(sock, groupId, message, '已取消刪除，紀錄保留。');
    } else {
      await reply(sock, groupId, message, '請回覆 1 確定刪除，或 2 取消。');
    }
    return;
  }

  if (action.kind === 'daily-menu') {
    if (text === '4') {
      pendingActions.remove(groupId, user);
      await reply(sock, groupId, message, '已退出日期統計選單。');
      return;
    }
    const operation = { '1': 'view', '2': 'edit', '3': 'add' }[text];
    if (!operation) {
      await reply(sock, groupId, message, '請輸入 1 查看、2 修改、3 增加或 4 退出。');
      return;
    }

    pendingActions.set(groupId, user, {
      kind: 'daily-date-scope',
      operation,
      initialDate: action.date,
      dateText: action.dateText,
    });
    await reply(
      sock,
      groupId,
      message,
      `日期選擇：\n1 使用 ${action.dateText} 這一天\n2 輸入其他日期`,
    );
    return;
  }

  if (action.kind === 'daily-date-scope') {
    if (text === '1') {
      pendingActions.remove(groupId, user);
      await runDailyAction(sock, message, action.operation, action.initialDate);
    } else if (text === '2') {
      if (action.operation === 'view') {
        pendingActions.set(groupId, user, {
          kind: 'enter-date-range-end',
          startDate: action.initialDate,
        });
        await reply(
          sock,
          groupId,
          message,
          '請輸入另一個日期（包含當天；系統會自動排序日期），格式：YYYY-MM-DD 或 YYYYMMDD',
        );
      } else {
        pendingActions.set(groupId, user, {
          kind: 'enter-daily-date',
          operation: action.operation,
        });
        await reply(sock, groupId, message, '請輸入日期，格式：YYYY-MM-DD 或 YYYYMMDD');
      }
    } else {
      await reply(sock, groupId, message, '請輸入 1 使用原日期，或 2 輸入其他日期。');
    }
    return;
  }

  if (action.kind === 'enter-daily-date') {
    const date = parseDate(text);
    if (!date) {
      await reply(sock, groupId, message, '日期格式無效，請輸入有效日期：YYYY-MM-DD');
      return;
    }
    pendingActions.remove(groupId, user);
    await runDailyAction(sock, message, action.operation, date);
    return;
  }

  if (action.kind === 'enter-date-range-end') {
    const endDate = parseDate(text);
    if (!endDate) {
      await reply(
        sock,
        groupId,
        message,
        '日期格式無效，請輸入有效日期：YYYY-MM-DD 或 YYYYMMDD',
      );
      return;
    }
    pendingActions.remove(groupId, user);
    await runDailyAction(sock, message, 'view', action.startDate, endDate);
    return;
  }

  if (action.kind === 'choose-add-type') {
    const expectedType = { '1': 'expense', '2': 'income' }[text];
    if (!expectedType) {
      await reply(sock, groupId, message, '請輸入 1 記錄支出，或 2 記錄放入。');
      return;
    }
    pendingActions.set(groupId, user, {
      kind: 'enter-add-command',
      expectedType,
      date: action.date,
    });
    await reply(
      sock,
      groupId,
      message,
      expectedType === 'expense'
        ? '請輸入支出指令，例如：用 100 早餐'
        : '請輸入放入指令，例如：入 500（備註可省略）',
    );
    return;
  }

  if (action.kind === 'choose-edit') {
    const index = Number(text);
    if (!Number.isInteger(index) || index < 1 || index > action.transactions.length) {
      await reply(
        sock,
        groupId,
        message,
        `請輸入 1 到 ${action.transactions.length} 之間的紀錄編號。`,
      );
      return;
    }
    const selected = action.transactions[index - 1];
    pendingActions.set(groupId, user, {
      kind: 'enter-edit-command',
      transactionId: selected._id,
    });
    await reply(
      sock,
      groupId,
      message,
      `已選擇：${transactionTypeLabel(selected.type)} ${selected.amount} ${selected.note}\n請輸入修改後的完整指令，例如：用 120 早餐 或 入 500 薪水。`,
    );
    return;
  }

  if (action.kind === 'enter-add-command' || action.kind === 'enter-edit-command') {
    const transaction = parseTransactionCommand(text, groupId, user, message.pushName);
    if (!transaction) {
      await reply(sock, groupId, message, '格式錯誤，請輸入：用 100 早餐 或 入 500 薪水');
      return;
    }
    if (action.kind === 'enter-add-command' && transaction.type !== action.expectedType) {
      await reply(
        sock,
        groupId,
        message,
        action.expectedType === 'expense'
          ? '你選擇了支出，請用「用 金額 備註」格式重新輸入。'
          : '你選擇了放入，請用「入 金額」格式重新輸入；備註可省略。',
      );
      return;
    }
    await askRecordConfirmation(
      sock,
      message,
      transaction,
      action.kind === 'enter-edit-command' ? action.transactionId : undefined,
      action.kind === 'enter-add-command' ? action.date : undefined,
    );
    return;
  }
}

async function settleCurrentPeriod(sock, message) {
  const groupId = message.key.remoteJid;
  const session = client.startSession();
  let report;

  try {
    await session.withTransaction(
      async () => {
        const settledAt = new Date();
        const state = await settlementStateCollection.findOne(
          { _id: groupId },
          { session },
        );
        const periodStart = state?.periodStart ?? initialPeriodStart;
        const period = { start: periodStart, end: settledAt };
        const [stats] = await txCollection
          .aggregate(createStatsPipeline(groupId, period), { session })
          .toArray();

        await txCollection.insertOne(
          {
            groupId,
            user: 'system',
            userName: '結算系統',
            type: 'income',
            amount: 3000,
            note: '結算補入',
            createdAt: settledAt,
          },
          { session },
        );
        await settlementStateCollection.updateOne(
          { _id: groupId },
          { $set: { periodStart: settledAt } },
          { upsert: true, session },
        );

        report = `${formatStatsMessage(formatPeriodLabel(periodStart, settledAt), stats ?? {})}\n\n已開始新一期，系統已放入 3,000 元（計入新一期）。`;
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
      },
    );
  } catch (error) {
    logger.error({ err: error, groupId }, 'Failed to settle ledger period');
    await reply(
      sock,
      groupId,
      message,
      '結算遇到資料庫錯誤，請先查看 Bot Logs 和「統計」，確認狀態前不要立即重複輸入。',
    );
    return;
  } finally {
    await session.endSession();
  }

  if (!report) {
    throw new Error(`Settlement completed without a report for group ${groupId}`);
  }
  await reply(sock, groupId, message, report);
}

async function handleText(sock, message, text) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;

  if (text === '.help') {
    await reply(sock, groupId, message, HELP_TEXT);
    return;
  }

  const pendingAction = pendingActions.get(groupId, user);
  if (pendingAction) {
    await handlePendingAction(sock, message, text, pendingAction);
    return;
  }

  if (/^[1-4]$/.test(text)) {
    await reply(sock, groupId, message, '目前沒有待確認的動作，請重新輸入指令。');
    return;
  }

  const date = parseDate(text);
  if (date) {
    const dateText = formatDate(date);
    pendingActions.set(groupId, user, {
      kind: 'daily-menu',
      date,
      dateText,
    });
    await reply(
      sock,
      groupId,
      message,
      `日期 ${dateText}：\n1 查看\n2 修改\n3 增加\n4 退出`,
    );
    return;
  }
  if (/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(text)) {
    await reply(sock, groupId, message, '日期無效，請輸入 YYYY-MM-DD 或 YYYYMMDD。');
    return;
  }

  if (/^(用|入)/.test(text)) {
    const transaction = parseTransactionCommand(text, groupId, user, message.pushName);
    if (!transaction) {
      await reply(sock, groupId, message, '格式：用 50 午餐 或 入 3000（備註可省略）');
      return;
    }

    await askRecordConfirmation(sock, message, transaction);
    return;
  }

  if (text === '結算' || text === '(結算)') {
    await settleCurrentPeriod(sock, message);
    return;
  }

  if (text === '統計') {
    const now = new Date();
    const period = {
      start: await getSettlementPeriodStart(groupId),
      end: now,
    };
    const [stats] = await txCollection
      .aggregate(createStatsPipeline(groupId, period))
      .toArray();

    await reply(
      sock,
      groupId,
      message,
      formatStatsMessage(formatPeriodLabel(period.start, now), stats ?? {}),
    );
    return;
  }

  if (/^統計(?:\s|$)/.test(text)) {
    await reply(
      sock,
      groupId,
      message,
      '請輸入「統計」查看本期；指定日期請直接輸入 YYYY-MM-DD 或 YYYYMMDD。',
    );
    return;
  }

  if (text.trim() === '刪除') {
    const lastTransaction = await txCollection.findOne(
      { groupId, user },
      { sort: { createdAt: -1, _id: -1 } },
    );
    if (!lastTransaction) {
      await reply(sock, groupId, message, '找不到可刪除的紀錄');
      return;
    }

    pendingActions.set(groupId, user, {
      kind: 'confirm-delete',
      transactionId: lastTransaction._id,
    });
    const typeLabel = transactionTypeLabel(lastTransaction.type);
    await reply(
      sock,
      groupId,
      message,
      `請確認刪除你最後一筆紀錄：\n${typeLabel} ${lastTransaction.amount} ${lastTransaction.note}\n回覆 1 確定刪除，或 2 取消。`,
    );
  }
}

async function publishPairingQr(qr) {
  const generation = ++pairingQrGeneration;
  const token = randomBytes(32).toString('hex');
  const svg = await QRCode.toString(qr, { type: 'svg', margin: 4 });

  if (generation !== pairingQrGeneration) {
    return;
  }

  activePairingQr = {
    token,
    svg,
    expiresAt: Date.now() + pairingQrTtlMs,
  };
  const baseUrl = process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${port}`;
  const pairingUrl = new URL('/pairing-qr', baseUrl);
  pairingUrl.searchParams.set('token', token);
  console.log(`[WhatsApp] Temporary QR page (expires in 2 minutes): ${pairingUrl}`);

  const expiryTimer = setTimeout(() => {
    if (activePairingQr?.token === token) {
      activePairingQr = undefined;
    }
  }, pairingQrTtlMs);
  expiryTimer.unref?.();
}

async function startSocket() {
  whatsappConnected = false;
  const { state, saveCreds } = await useMongoAuthState(authCollection);
  const sock = makeWASocket({
    auth: state,
    logger,
    syncFullHistory: false,
  });
  let closeHandled = false;
  let pairingRequested = false;

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    console.log(`[WhatsApp] messages.upsert type=${type} count=${messages.length}`);
    if (type !== 'notify') {
      return;
    }

    for (const message of messages) {
      try {
        const groupId = message.key.remoteJid;
        const user = message.key.participant;
        const text = extractText(message.message);
        const isGroup = typeof groupId === 'string' && groupId.endsWith('@g.us');
        const hasParticipant = typeof user === 'string';
        const isText = typeof text === 'string';

        console.log(
          `[WhatsApp] message received isGroup=${isGroup} fromMe=${Boolean(message.key.fromMe)} participant=${hasParticipant} text=${isText}`,
        );

        if (
          message.key.fromMe ||
          !isGroup ||
          !hasParticipant ||
          !isText
        ) {
          continue;
        }
        await handleText(sock, message, text.trim());
        console.log('[WhatsApp] group text handled');
      } catch (error) {
        logger.error({ err: error }, 'Failed to process incoming message');
      }
    }
  });

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (connection === 'open') {
      whatsappConnected = true;
      activePairingQr = undefined;
      pairingQrGeneration += 1;
      clearTimeout(stableConnectionTimer);
      stableConnectionTimer = setTimeout(() => {
        reconnectAttempts = 0;
      }, 30_000);
      stableConnectionTimer.unref?.();
      console.log('WhatsApp connected');
    }

    if (qr && !state.creds.registered) {
      if (pairingMode === 'qr') {
        void publishPairingQr(qr).catch((error) => {
          logger.error({ err: error }, 'Failed to publish WhatsApp pairing QR');
        });
      } else if (!pairingRequested) {
        pairingRequested = true;
        const phone = process.env.WA_PHONE;
        if (!phone) {
          logger.error('Missing WA_PHONE; set it without a leading plus sign to pair this account');
        } else {
          void sock
            .requestPairingCode(phone)
            .then((code) => console.log(`WhatsApp pairing code: ${code}`))
            .catch((error) => logger.error({ err: error }, 'Failed to request pairing code'));
        }
      }
    }

    if (connection !== 'close' || closeHandled) {
      return;
    }

    closeHandled = true;
    whatsappConnected = false;
    activePairingQr = undefined;
    pairingQrGeneration += 1;
    clearTimeout(stableConnectionTimer);
    sock.ev.removeAllListeners();
    const statusCode = lastDisconnect?.error?.output?.statusCode;
    logger.warn(
      { err: lastDisconnect?.error, statusCode },
      'WhatsApp connection closed',
    );

    if (statusCode === DisconnectReason.loggedOut) {
      void authCollection
        .deleteMany({})
        .then(() => {
          logger.warn('WhatsApp logged out; auth state cleared');
          process.exit(1);
        })
        .catch((error) => {
          logger.error({ err: error }, 'Failed to clear logged-out auth state');
          process.exit(1);
        });
      return;
    }

    const retryDelay = getReconnectDelay(reconnectAttempts);
    reconnectAttempts += 1;
    logger.warn(
      { retryDelay, reconnectAttempts },
      'Scheduling WhatsApp reconnect',
    );
    setTimeout(() => {
      void startSocket().catch((error) => {
        logger.error({ err: error }, 'Failed to reconnect WhatsApp');
        process.exit(1);
      });
    }, retryDelay);
  });
}

await startSocket();

async function shutdown() {
  httpServer.close();
  await client.close();
  process.exit(0);
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
