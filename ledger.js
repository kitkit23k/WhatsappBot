export const HELP_TEXT = [
  '記帳 Bot 指令',
  '.help：查看指令說明',
  '用 <金額> <備註>：記錄支出，例如「用 100 早」或「用100早」',
  '餐別可用早/早餐、午/午餐、晚/夜/晚餐，會統一記錄為完整名稱',
  '入 <金額> <備註>：記錄放入，例如「入 100 退款」或「入100退款」',
  '記錄支出或放入後：回覆 1 確定記錄，或 2 重新輸入修改',
  '統計：查看本月放入、支出、結餘及各用戶支出',
  '統計 YYYY-MM：查看指定月份，例如「統計 2026-11」',
  '統計 YYYY-MM-DD 或 YYYYMMDD：開啟日期選單：1 查看、2 修改、3 增加、4 退出',
  '操作後選 1 使用原日期，或選 2 輸入日期；查看時會自動排序並顯示兩日期間（含首尾）的明細。',
  '修改只列出自己的紀錄；增加可選支出或放入。',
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

export function parseTransactionText(text) {
  const commandMatch = text.match(/^(用|入)(.*)$/);
  if (!commandMatch) {
    return null;
  }

  const remainder = commandMatch[2].trimStart();
  const amountMatch = remainder.match(/^(?:\d+(?:\.\d+)?|\.\d+)/);
  if (!amountMatch) {
    return null;
  }

  const amount = Number(amountMatch[0]);
  const note = normalizeNote(remainder.slice(amountMatch[0].length));
  if (!Number.isFinite(amount) || amount <= 0 || !note) {
    return null;
  }

  return {
    type: commandMatch[1] === '用' ? 'expense' : 'income',
    amount,
    note,
  };
}

export function parseDate(dateText) {
  const normalizedText = /^\d{8}$/.test(dateText)
    ? `${dateText.slice(0, 4)}-${dateText.slice(4, 6)}-${dateText.slice(6, 8)}`
    : dateText;
  const match = normalizedText.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
}

export function formatDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function getDayPeriod(date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export function getDateRangePeriod(startDate, endDate) {
  const [firstDate, lastDate] =
    startDate <= endDate ? [startDate, endDate] : [endDate, startDate];
  return {
    start: getDayPeriod(firstDate).start,
    end: getDayPeriod(lastDate).end,
  };
}

export function timestampOnDate(date, time = new Date()) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    time.getHours(),
    time.getMinutes(),
    time.getSeconds(),
    time.getMilliseconds(),
  );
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
    `放入：${formatAmount(income)}`,
    `支出：${formatAmount(expense)}`,
    `結餘：${formatAmount(income - expense)}`,
    '各用戶支出：',
    spenderLines,
  ].join('\n');
}

export function formatDetailedStatsMessage(label, stats, transactions) {
  const summary = formatStatsMessage(label, stats);
  if (transactions.length === 0) {
    return `${summary}\n\n交易明細：\n無紀錄`;
  }

  const dailyLines = [];
  let currentDay;
  for (const transaction of transactions) {
    const date = transaction.createdAt;
    const day = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    if (day !== currentDay) {
      dailyLines.push(day);
      currentDay = day;
    }

    const command = transaction.type === 'expense' ? '用' : '入';
    const note = transaction.note ? ` ${transaction.note}` : '';
    const userName =
      typeof transaction.userName === 'string' && transaction.userName.trim()
        ? transaction.userName.replace(/\s+/g, ' ').trim()
        : String(transaction.user);
    dailyLines.push(
      `${command} ${formatAmount(transaction.amount)}${note} 用戶是${userName}`,
    );
  }

  return `${summary}\n\n交易明細：\n${dailyLines.join('\n')}`;
}
