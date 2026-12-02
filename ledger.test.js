import assert from 'node:assert/strict';
import test from 'node:test';
import { getPairingQrSvg } from './pairingQr.js';
import {
  createStatsPipeline,
  createPendingActionStore,
  formatDetailedStatsMessage,
  formatDate,
  formatStatsMessage,
  getDateRangePeriod,
  getReconnectDelay,
  getWhatsAppHealth,
  formatPeriodLabel,
  HELP_TEXT,
  normalizeNote,
  parseDate,
  parseTransactionText,
  timestampOnDate,
} from './ledger.js';

test('stats pipeline matches the requested group and date range and groups expenses by user', () => {
  const start = new Date('2026-11-01T00:00:00.000Z');
  const end = new Date('2026-12-01T00:00:00.000Z');
  const pipeline = createStatsPipeline('group@g.us', { start, end });

  assert.deepEqual(pipeline[0], {
    $match: {
      groupId: 'group@g.us',
      createdAt: { $gte: start, $lt: end },
    },
  });
  assert.deepEqual(pipeline[1].$facet.spenders[1], { $sort: { createdAt: -1 } });
  assert.deepEqual(pipeline[1].$facet.spenders[2].$group._id, '$user');
  assert.deepEqual(pipeline[1].$facet.spenders[2].$group.total, { $sum: '$amount' });
});

test('stats message includes totals and each spender name', () => {
  const message = formatStatsMessage('2026-11', {
    totals: [
      { _id: 'income', total: 500 },
      { _id: 'expense', total: 125 },
    ],
    spenders: [
      { _id: 'user@lid', name: 'Alice', total: 100 },
      { _id: 'other@lid', total: 25 },
    ],
  });

  assert.match(message, /放入：500/);
  assert.match(message, /支出：125/);
  assert.match(message, /結餘：375/);
  assert.match(message, /Alice：100/);
  assert.match(message, /other@lid：25/);
});

test('help message lists all supported commands', () => {
  for (const command of [
    '1. 用 <金額> <備註>',
    '餐別可用早/早餐、午/午餐、晚/夜/晚餐。',
    '2. 入 <金額> [備註]',
    '3. 統計：查看上次結算至今',
    '4. 日期統計：直接輸入 YYYY-MM-DD 或 YYYYMMDD',
    '5. 刪除：確認後',
    '6. 結算：輸出本期統計',
    '確認需在 5 分鐘內完成',
    '金額必須大於 0。',
  ]) {
    assert.ok(HELP_TEXT.includes(command));
  }
  assert.equal(HELP_TEXT.includes('統計 YYYY-MM-DD'), false);
});

test('period labels show both full date boundaries', () => {
  assert.equal(
    formatPeriodLabel(new Date(2026, 11, 1), new Date(2026, 11, 15)),
    '2026-12-01 至 2026-12-15',
  );
});

test('meal note aliases normalize to full meal names while other notes stay unchanged', () => {
  for (const [input, expected] of [
    ['早', '早餐'],
    ['早餐', '早餐'],
    ['午', '午餐'],
    ['午餐', '午餐'],
    ['晚', '晚餐'],
    ['晚餐', '晚餐'],
    ['夜', '晚餐'],
  ]) {
    assert.equal(normalizeNote(input), expected);
  }

  assert.equal(normalizeNote(' 早餐 '), '早餐');
  assert.equal(normalizeNote('早餐咖啡'), '早餐咖啡');
});

test('transaction commands accept compact and spaced formats', () => {
  assert.deepEqual(parseTransactionText('用100早'), {
    type: 'expense',
    amount: 100,
    note: '早餐',
  });
  assert.deepEqual(parseTransactionText('用 100 早'), {
    type: 'expense',
    amount: 100,
    note: '早餐',
  });
  assert.deepEqual(parseTransactionText('入200薪水'), {
    type: 'income',
    amount: 200,
    note: '薪水',
  });
  assert.deepEqual(parseTransactionText('入3000'), {
    type: 'income',
    amount: 3000,
    note: '',
  });
  assert.deepEqual(parseTransactionText('入 3000'), {
    type: 'income',
    amount: 3000,
    note: '',
  });
  assert.equal(parseTransactionText('用100'), null);
  assert.equal(parseTransactionText('用0早'), null);
  assert.equal(parseTransactionText('用abc早'), null);
});

test('pending confirmations are isolated by group and user and can be removed', () => {
  const store = createPendingActionStore(1000);
  const action = { kind: 'record', transaction: { amount: 100 } };

  store.set('group-a', 'user-a', action);
  assert.equal(store.get('group-a', 'user-a'), action);
  assert.equal(store.get('group-a', 'user-b'), undefined);
  assert.equal(store.get('group-b', 'user-a'), undefined);
  assert.equal(store.remove('group-a', 'user-a'), true);
  assert.equal(store.get('group-a', 'user-a'), undefined);
  assert.equal(store.remove('group-a', 'user-a'), false);
});

test('health endpoint result reports WhatsApp connection state', () => {
  assert.deepEqual(getWhatsAppHealth(true), {
    statusCode: 200,
    body: { status: 'connected' },
  });
  assert.deepEqual(getWhatsAppHealth(false), {
    statusCode: 503,
    body: { status: 'disconnected' },
  });
});

test('WhatsApp reconnect delay increases and is capped at five minutes', () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 7].map(getReconnectDelay),
    [3000, 6000, 12000, 24000, 48000, 96000, 192000, 300000],
  );
  assert.equal(getReconnectDelay(8), 300000);
});

test('pairing QR requires its current token and expires', () => {
  const qr = {
    token: 'private-token',
    svg: '<svg />',
    expiresAt: 2000,
  };

  assert.equal(getPairingQrSvg(qr, 'private-token', 1999), '<svg />');
  assert.equal(getPairingQrSvg(qr, 'wrong-token', 1999), null);
  assert.equal(getPairingQrSvg(qr, 'private-token', 2000), null);
  assert.equal(getPairingQrSvg(null, 'private-token', 1999), null);
});

test('pending confirmations expire', async () => {
  const store = createPendingActionStore(10);
  store.set('group', 'user', { kind: 'delete', transactionId: 'tx-id' });

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store.get('group', 'user'), undefined);
});

test('date parsing accepts valid calendar dates and rejects invalid ones', () => {
  assert.equal(parseDate('2026-02-29'), null);
  assert.equal(parseDate('2024-02-29')?.getDate(), 29);
  assert.equal(parseDate('2026-13-01'), null);
  assert.equal(parseDate('2026-1-01'), null);
  assert.equal(formatDate(parseDate('20261129')), '2026-11-29');
});

test('date range includes both selected local calendar dates', () => {
  const startDate = parseDate('2026-11-29');
  const endDate = parseDate('20261201');
  const { start, end } = getDateRangePeriod(startDate, endDate);

  assert.equal(start.getFullYear(), 2026);
  assert.equal(start.getMonth(), 10);
  assert.equal(start.getDate(), 29);
  assert.equal(start.getHours(), 0);
  assert.equal(end.getDate(), 2);
  assert.equal(end.getMonth(), 11);
  assert.equal(end.getHours(), 0);

  const reverseRange = getDateRangePeriod(endDate, startDate);
  assert.equal(reverseRange.start.getDate(), 29);
  assert.equal(reverseRange.start.getMonth(), 10);
  assert.equal(reverseRange.end.getDate(), 2);
  assert.equal(reverseRange.end.getMonth(), 11);

  const nov27 = parseDate('2026-11-27');
  const nov29 = parseDate('2026-11-29');
  const sameMonthReverseRange = getDateRangePeriod(nov29, nov27);
  assert.equal(sameMonthReverseRange.start.getDate(), 27);
  assert.equal(sameMonthReverseRange.end.getDate(), 30);
});

test('detailed stats list each transaction under its date with user names', () => {
  const message = formatDetailedStatsMessage(
    '2026-11-29 至 2026-11-30',
    { totals: [], spenders: [] },
    [
      {
        createdAt: parseDate('2026-11-29'),
        type: 'expense',
        amount: 100,
        note: '早餐',
        user: 'user@lid',
        userName: 'XXX',
      },
      {
        createdAt: parseDate('2026-11-29'),
        type: 'income',
        amount: 200,
        note: '',
        user: 'user@lid',
        userName: 'XXX',
      },
      {
        createdAt: parseDate('2026-11-30'),
        type: 'expense',
        amount: 50,
        note: '午餐',
        user: 'user@lid',
        userName: 'XXX',
      },
    ],
  );

  assert.match(message, /11-29\n用 100 早餐 用戶是XXX\n入 200 用戶是XXX\n11-30\n用 50 午餐 用戶是XXX/);
});

test('timestamp for a selected date keeps the supplied local time', () => {
  const date = parseDate('2026-11-29');
  const time = new Date(2026, 10, 30, 12, 34, 56, 789);
  const timestamp = timestampOnDate(date, time);

  assert.equal(timestamp.getFullYear(), 2026);
  assert.equal(timestamp.getMonth(), 10);
  assert.equal(timestamp.getDate(), 29);
  assert.equal(timestamp.getHours(), 12);
  assert.equal(timestamp.getMinutes(), 34);
});
