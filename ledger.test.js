import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createStatsPipeline,
  createPendingActionStore,
  formatStatsMessage,
  HELP_TEXT,
  normalizeNote,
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

  assert.match(message, /收入：500/);
  assert.match(message, /支出：125/);
  assert.match(message, /結餘：375/);
  assert.match(message, /Alice：100/);
  assert.match(message, /other@lid：25/);
});

test('help message lists all supported commands', () => {
  for (const command of [
    '.help',
    '用 <金額> <備註>',
    '入 <金額> <備註>',
    '統計',
    '刪除',
    '回覆 1 確定記錄',
    '2 重新輸入修改',
  ]) {
    assert.ok(HELP_TEXT.includes(command));
  }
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

test('pending confirmations expire', async () => {
  const store = createPendingActionStore(10);
  store.set('group', 'user', { kind: 'delete', transactionId: 'tx-id' });

  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(store.get('group', 'user'), undefined);
});
