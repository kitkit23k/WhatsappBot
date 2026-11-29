export const HELP_TEXT = [
  '記帳 Bot 指令',
  '.help：查看指令說明',
  '用 <金額> <備註>：記錄支出，例如「用 100 早」',
  '餐別可用早/早餐、午/午餐、晚/夜/晚餐，會統一記錄為完整名稱',
  '入 <金額> <備註>：記錄收入，例如「入 100 退款」',
  '記錄支出或收入後：回覆 1 確定記錄，或 2 重新輸入修改',
  '統計：查看本月收入、支出、結餘及各用戶支出',
  '統計 YYYY-MM：查看指定月份，例如「統計 2026-11」',
  '刪除：確認後刪除自己在本群組最後一筆紀錄（1 確定，2 取消）',
  '確認需在 5 分鐘內完成；逾時或 Bot 重啟後請重新輸入指令。',
  '金額必須大於 0。',
].join('\n');

export function createPendingActionStore(timeoutMs = 5 * 60 * 1000) {
  const pendingActions = new Map();
  const getKey = (groupId, user) => JSON.stringify([groupId, user]);

  function remove(groupId, user) {
    const key = getKey(groupId, user);
    const entry = pendingActions.get(key);
    if (!entry) {
      return false;
    }

    clearTimeout(entry.timeout);
    pendingActions.delete(key);
    return true;
  }

  return {
    get(groupId, user) {
      return pendingActions.get(getKey(groupId, user))?.action;
    },
    set(groupId, user, action) {
      remove(groupId, user);
      const key = getKey(groupId, user);
      const entry = { action, timeout: undefined };
      entry.timeout = setTimeout(() => {
        if (pendingActions.get(key) === entry) {
          pendingActions.delete(key);
        }
      }, timeoutMs);
      entry.timeout.unref?.();
      pendingActions.set(key, entry);
    },
    remove,
  };
}

const MEAL_NOTE_ALIASES = new Map([
  ['早', '早餐'],
  ['早餐', '早餐'],
  ['午', '午餐'],
  ['午餐', '午餐'],
  ['晚', '晚餐'],
  ['晚餐', '晚餐'],
  ['夜', '晚餐'],
]);

export function normalizeNote(note) {
  const trimmedNote = note.trim();
  return MEAL_NOTE_ALIASES.get(trimmedNote) ?? trimmedNote;
}

export function createStatsPipeline(groupId, period) {
  return [
    {
      $match: {
        groupId,
        createdAt: { $gte: period.start, $lt: period.end },
      },
    },
    {
      $facet: {
        totals: [{ $group: { _id: '$type', total: { $sum: '$amount' } } }],
        spenders: [
          { $match: { type: 'expense' } },
          { $sort: { createdAt: -1 } },
          {
            $group: {
              _id: '$user',
              name: { $first: '$userName' },
              total: { $sum: '$amount' },
            },
          },
          { $sort: { total: -1, _id: 1 } },
        ],
      },
    },
  ];
}

function formatAmount(amount) {
  return new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 20 }).format(amount);
}

export function formatStatsMessage(label, { totals = [], spenders = [] }) {
  const totalByType = Object.fromEntries(
    totals.map(({ _id, total }) => [_id, total]),
  );
  const income = totalByType.income ?? 0;
  const expense = totalByType.expense ?? 0;
  const spenderLines = spenders.length
    ? spenders
        .map(({ _id, name, total }) => {
          const displayName =
            typeof name === 'string' && name.trim()
              ? name.replace(/\s+/g, ' ').trim()
              : String(_id);
          return `- ${displayName}：${formatAmount(total)}`;
        })
        .join('\n')
    : '無';

  return [
    `${label} 統計`,
    `收入：${formatAmount(income)}`,
    `支出：${formatAmount(expense)}`,
    `結餘：${formatAmount(income - expense)}`,
    '各用戶支出：',
    spenderLines,
  ].join('\n');
}
