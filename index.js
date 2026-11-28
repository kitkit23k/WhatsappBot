<<<<<<< HEAD
import { createServer } from 'node:http';
import makeWASocket, { DisconnectReason } from '@whiskeysockets/baileys';
import { MongoClient } from 'mongodb';
import pino from 'pino';
import { useMongoAuthState } from './mongoAuth.js';

const logger = pino({ level: 'warn' });
const mongoUri = process.env.MONGO_URI;

if (!mongoUri) {
  throw new Error('Missing required environment variable: MONGO_URI');
}

const port = Number(process.env.PORT ?? 3000);
const httpServer = createServer((_request, response) => {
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
await txCollection.createIndex({ groupId: 1, createdAt: -1 });

function reply(sock, jid, message, text) {
  return sock.sendMessage(jid, { text }, { quoted: message });
}

function parseMonth(monthText) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthText)) {
    return null;
  }

  const [year, month] = monthText.split('-').map(Number);
  const start = new Date(0);
  start.setFullYear(year, month - 1, 1);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setMonth(end.getMonth() + 1);
  return { start, end };
}

function currentMonth() {
  const now = new Date();
  return {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 1),
  };
}

function extractText(content) {
  let message = content;
  while (message?.ephemeralMessage?.message) {
    message = message.ephemeralMessage.message;
  }
  return message?.conversation ?? message?.extendedTextMessage?.text;
}

function formatAmount(amount) {
  return new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 }).format(amount);
}

async function handleText(sock, message, text) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;

  if (/^(用|入)(?:\s|$)/.test(text)) {
    const match = text.match(/^(用|入)\s+(\S+)\s+(.+)$/);
    if (!match || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(match[2])) {
      await reply(sock, groupId, message, '格式：用 50 午餐');
      return;
    }

    const amount = Number(match[2]);
    if (!Number.isFinite(amount) || amount <= 0) {
      await reply(sock, groupId, message, '格式：用 50 午餐');
      return;
    }

    await txCollection.insertOne({
      groupId,
      user,
      type: match[1] === '用' ? 'expense' : 'income',
      amount,
      note: match[3].trim(),
      createdAt: new Date(),
    });
    await reply(sock, groupId, message, '已記錄 ✅');
    return;
  }

  if (/^統計(?:\s|$)/.test(text)) {
    const match = text.match(/^統計(?:\s+(\S+))?\s*$/);
    if (!match) {
      await reply(sock, groupId, message, '格式：統計 或 統計 YYYY-MM');
      return;
    }

    const monthText = match[1];
    const period = monthText ? parseMonth(monthText) : currentMonth();
    if (!period) {
      await reply(sock, groupId, message, '格式：統計 YYYY-MM');
      return;
    }

    const totals = await txCollection
      .aggregate([
        {
          $match: {
            groupId,
            createdAt: { $gte: period.start, $lt: period.end },
          },
        },
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ])
      .toArray();
    const totalByType = Object.fromEntries(
      totals.map(({ _id, total }) => [_id, total]),
    );
    const income = totalByType.income ?? 0;
    const expense = totalByType.expense ?? 0;
    const label =
      monthText ??
      `${period.start.getFullYear()}-${String(period.start.getMonth() + 1).padStart(2, '0')}`;

    await reply(
      sock,
      groupId,
      message,
      `${label} 統計\n收入：${formatAmount(income)}\n支出：${formatAmount(expense)}\n結餘：${formatAmount(income - expense)}`,
    );
    return;
  }

  if (text.trim() === '刪除') {
    const deleted = await txCollection.findOneAndDelete(
      { groupId, user },
      { sort: { createdAt: -1, _id: -1 } },
    );
    await reply(
      sock,
      groupId,
      message,
      deleted ? '已刪除 ✅' : '找不到可刪除的紀錄',
    );
  }
}

async function startSocket() {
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
    if (type !== 'notify') {
      return;
    }

    for (const message of messages) {
      try {
        const groupId = message.key.remoteJid;
        const user = message.key.participant;
        const text = extractText(message.message);

        if (
          message.key.fromMe ||
          typeof groupId !== 'string' ||
          !groupId.endsWith('@g.us') ||
          typeof user !== 'string' ||
          typeof text !== 'string'
        ) {
          continue;
        }

        await handleText(sock, message, text.trim());
      } catch (error) {
        logger.error({ err: error }, 'Failed to process incoming message');
      }
    }
  });

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (connection === 'open') {
      console.log('WhatsApp connected');
    }

    if (qr && !state.creds.registered && !pairingRequested) {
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

    if (connection !== 'close' || closeHandled) {
      return;
    }

    closeHandled = true;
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

    setTimeout(() => {
      void startSocket().catch((error) => {
        logger.error({ err: error }, 'Failed to reconnect WhatsApp');
        process.exit(1);
      });
    }, 3000);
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
=======
import { createServer } from 'node:http';
import makeWASocket, { DisconnectReason } from '@whiskeysockets/baileys';
import { MongoClient } from 'mongodb';
import pino from 'pino';
import { useMongoAuthState } from './mongoAuth.js';

const logger = pino({ level: 'warn' });
const mongoUri = process.env.MONGO_URI;

if (!mongoUri) {
  throw new Error('Missing required environment variable: MONGO_URI');
}

const port = Number(process.env.PORT ?? 3000);
const httpServer = createServer((_request, response) => {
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
await txCollection.createIndex({ groupId: 1, createdAt: -1 });

function reply(sock, jid, message, text) {
  return sock.sendMessage(jid, { text }, { quoted: message });
}

function parseMonth(monthText) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthText)) {
    return null;
  }

  const [year, month] = monthText.split('-').map(Number);
  const start = new Date(0);
  start.setFullYear(year, month - 1, 1);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setMonth(end.getMonth() + 1);
  return { start, end };
}

function currentMonth() {
  const now = new Date();
  return {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 1),
  };
}

function extractText(content) {
  let message = content;
  while (message?.ephemeralMessage?.message) {
    message = message.ephemeralMessage.message;
  }
  return message?.conversation ?? message?.extendedTextMessage?.text;
}

function formatAmount(amount) {
  return new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 }).format(amount);
}

async function handleText(sock, message, text) {
  const groupId = message.key.remoteJid;
  const user = message.key.participant;

  if (/^(用|入)(?:\s|$)/.test(text)) {
    const match = text.match(/^(用|入)\s+(\S+)\s+(.+)$/);
    if (!match || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(match[2])) {
      await reply(sock, groupId, message, '格式：用 50 午餐');
      return;
    }

    const amount = Number(match[2]);
    if (!Number.isFinite(amount) || amount <= 0) {
      await reply(sock, groupId, message, '格式：用 50 午餐');
      return;
    }

    await txCollection.insertOne({
      groupId,
      user,
      type: match[1] === '用' ? 'expense' : 'income',
      amount,
      note: match[3].trim(),
      createdAt: new Date(),
    });
    await reply(sock, groupId, message, '已記錄 ✅');
    return;
  }

  if (/^統計(?:\s|$)/.test(text)) {
    const match = text.match(/^統計(?:\s+(\S+))?\s*$/);
    if (!match) {
      await reply(sock, groupId, message, '格式：統計 或 統計 YYYY-MM');
      return;
    }

    const monthText = match[1];
    const period = monthText ? parseMonth(monthText) : currentMonth();
    if (!period) {
      await reply(sock, groupId, message, '格式：統計 YYYY-MM');
      return;
    }

    const totals = await txCollection
      .aggregate([
        {
          $match: {
            groupId,
            createdAt: { $gte: period.start, $lt: period.end },
          },
        },
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ])
      .toArray();
    const totalByType = Object.fromEntries(
      totals.map(({ _id, total }) => [_id, total]),
    );
    const income = totalByType.income ?? 0;
    const expense = totalByType.expense ?? 0;
    const label =
      monthText ??
      `${period.start.getFullYear()}-${String(period.start.getMonth() + 1).padStart(2, '0')}`;

    await reply(
      sock,
      groupId,
      message,
      `${label} 統計\n收入：${formatAmount(income)}\n支出：${formatAmount(expense)}\n結餘：${formatAmount(income - expense)}`,
    );
    return;
  }

  if (text.trim() === '刪除') {
    const deleted = await txCollection.findOneAndDelete(
      { groupId, user },
      { sort: { createdAt: -1, _id: -1 } },
    );
    await reply(
      sock,
      groupId,
      message,
      deleted ? '已刪除 ✅' : '找不到可刪除的紀錄',
    );
  }
}

async function startSocket() {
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
    if (type !== 'notify') {
      return;
    }

    for (const message of messages) {
      try {
        const groupId = message.key.remoteJid;
        const user = message.key.participant;
        const text = extractText(message.message);

        if (
          message.key.fromMe ||
          typeof groupId !== 'string' ||
          !groupId.endsWith('@g.us') ||
          typeof user !== 'string' ||
          typeof text !== 'string'
        ) {
          continue;
        }

        await handleText(sock, message, text.trim());
      } catch (error) {
        logger.error({ err: error }, 'Failed to process incoming message');
      }
    }
  });

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (connection === 'open') {
      console.log('WhatsApp connected');
    }

    if (qr && !state.creds.registered && !pairingRequested) {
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

    if (connection !== 'close' || closeHandled) {
      return;
    }

    closeHandled = true;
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

    setTimeout(() => {
      void startSocket().catch((error) => {
        logger.error({ err: error }, 'Failed to reconnect WhatsApp');
        process.exit(1);
      });
    }, 3000);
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
>>>>>>> 44d641085cf5e4bfa310e8efc8c831a08fa822df
