export const HELP_TEXT = [
  '記帳 Bot 指令',
  '.help：查看指令說明',
  '用 <金額> <備註>：記錄支出，例如「用 100 早」',
  '餐別可用早/早餐、午/午餐、晚/夜/晚餐，會統一記錄為完整名稱',
  '入 <金額> <備註>：記錄收入，例如「入 100 退款」',
  '統計：查看本月收入、支出、結餘及各用戶支出',
  '統計 YYYY-MM：查看指定月份，例如「統計 2026-11」',
  '刪除：刪除自己在本群組最後一筆紀錄',
  '金額必須大於 0。',
].join('\n');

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
