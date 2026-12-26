// 画面に依存しない計算まわり（テストしやすいように分けています）

export const DEFAULT_CATEGORIES = {
  expense: ['食費', '日用品', '交通費', '住居', '水道光熱費', '通信費', '交際費', '趣味・娯楽', '衣服・美容', '医療', '教育', 'その他'],
  income: ['給料', '副業', '賞与', 'その他'],
};

// 半角の¥で表示（数字の書体 Inter に合わせるため）
export const formatYen = (n) => `${n < 0 ? '-' : ''}¥${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

const pad = (n) => String(n).padStart(2, '0');

export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const monthOf = (dateISO) => dateISO.slice(0, 7);

export function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${y}年${m}月`;
}

export function dayLabel(dateISO) {
  const [y, m, d] = dateISO.split('-').map(Number);
  const w = '日月火水木金土'[new Date(y, m - 1, d).getDay()];
  return `${m}月${d}日（${w}）`;
}

// 全角数字・カンマ・円記号を取り除いて整数の円にする
export function parseAmount(input) {
  const s = String(input)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[,，¥￥円\s]/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 999999999) return null;
  return n;
}

export function summarize(entries, month) {
  const list = entries.filter((e) => monthOf(e.date) === month);
  let income = 0;
  let expense = 0;
  const byCat = { income: new Map(), expense: new Map() };
  for (const e of list) {
    if (e.type === 'income') income += e.amount;
    else expense += e.amount;
    const map = byCat[e.type];
    map.set(e.category, (map.get(e.category) || 0) + e.amount);
  }
  const sorted = (map) => [...map.entries()]
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);
  return {
    month,
    count: list.length,
    income,
    expense,
    balance: income - expense,
    expenseByCategory: sorted(byCat.expense),
    incomeByCategory: sorted(byCat.income),
  };
}

export function groupByDate(entries) {
  const groups = new Map();
  const sorted = [...entries].sort((a, b) =>
    b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
  for (const e of sorted) {
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }
  return [...groups.entries()].map(([date, items]) => ({ date, items }));
}

// 読み込んだバックアップの中身を確かめる（壊れたデータを入れないため）
export function validateBackupData(data) {
  if (!data || typeof data !== 'object') throw new Error('バックアップの中身が正しくありません');
  if (!Array.isArray(data.entries)) throw new Error('バックアップの中身が正しくありません');
  const entries = data.entries.map((e) => {
    const ok = e && typeof e.id === 'string'
      && (e.type === 'income' || e.type === 'expense')
      && Number.isSafeInteger(e.amount) && e.amount > 0
      && typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date)
      && typeof e.category === 'string';
    if (!ok) throw new Error('バックアップの中に読み込めない記録があります');
    return {
      id: e.id,
      type: e.type,
      amount: e.amount,
      date: e.date,
      category: e.category.slice(0, 40),
      memo: typeof e.memo === 'string' ? e.memo.slice(0, 200) : '',
      createdAt: Number(e.createdAt) || Date.now(),
      updatedAt: Number(e.updatedAt) || Date.now(),
      ...(typeof e.recurringId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(e.recurringId) ? { recurringId: e.recurringId } : {}),
    };
  });
  const cats = data.categories || DEFAULT_CATEGORIES;
  const clean = (arr, fallback) => (Array.isArray(arr) && arr.every((c) => typeof c === 'string') && arr.length
    ? [...new Set(arr.map((c) => c.slice(0, 40)))] : fallback);
  return {
    entries,
    // プロフィールと固定費は、入っているバックアップのときだけ（古いバックアップには無い）
    profile: data.profile,
    recurring: data.recurring,
    quick: data.quick,
    goals: data.goals,
    budgetMode: data.budgetMode === 'targets' ? 'targets' : undefined,
    budgets: cleanBudgets(data.budgets),
    categories: {
      expense: clean(cats.expense, DEFAULT_CATEGORIES.expense),
      income: clean(cats.income, DEFAULT_CATEGORIES.income),
    },
  };
}

export function newId() {
  if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

// その月の日ごとの支出（グラフ用）
export function dailyExpense(entries, month) {
  const days = new Array(daysInMonth(month)).fill(0);
  for (const e of entries) {
    if (e.type === 'expense' && monthOf(e.date) === month) days[Number(e.date.slice(8, 10)) - 1] += e.amount;
  }
  return days;
}

// 直近nか月の収入と支出（グラフ用、古い順）
export function monthlyTrend(entries, endMonth, n = 6) {
  const months = [];
  for (let i = n - 1; i >= 0; i--) months.push(shiftMonth(endMonth, -i));
  const map = new Map(months.map((m) => [m, { month: m, income: 0, expense: 0 }]));
  for (const e of entries) {
    const row = map.get(monthOf(e.date));
    if (row) row[e.type] += e.amount;
  }
  return months.map((m) => map.get(m));
}

export function recentEntries(entries, n = 5) {
  return [...entries]
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, n);
}

// ---------- 予算 ----------
export const BUDGET_WARN = 0.8; // 80%を超えたら注意の色にする

// 予算データ { カテゴリ名: 月の上限額 } を整える（正しくない値は捨てる）
export function cleanBudgets(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length <= 40 && Number.isSafeInteger(v) && v > 0 && v <= 999999999) out[k] = v;
  }
  return out;
}

export function budgetLevel(spent, limit) {
  if (spent > limit) return 'over';
  if (spent >= limit * BUDGET_WARN) return 'warn';
  return 'ok';
}

// today を渡すと、その月なら残り日数と1日あたりの目安も出す
export function budgetStatus(entries, month, budgets, today = null) {
  const spentBy = new Map();
  for (const e of entries) {
    if (e.type === 'expense' && monthOf(e.date) === month) spentBy.set(e.category, (spentBy.get(e.category) || 0) + e.amount);
  }
  const rows = Object.entries(budgets).map(([category, limit]) => {
    const spent = spentBy.get(category) || 0;
    return { category, limit, spent, left: limit - spent, ratio: spent / limit, level: budgetLevel(spent, limit) };
  });
  const totalLimit = rows.reduce((s, r) => s + r.limit, 0);
  const totalSpent = rows.reduce((s, r) => s + r.spent, 0);
  const unbudgeted = [...spentBy.entries()]
    .filter(([c]) => !(c in budgets))
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);
  let daysLeft = null;
  if (today && monthOf(today) === month) daysLeft = daysInMonth(month) - Number(today.slice(8, 10)) + 1;
  const totalLeft = totalLimit - totalSpent;
  return {
    rows,
    totalLimit,
    totalSpent,
    totalLeft,
    ratio: totalLimit ? totalSpent / totalLimit : 0,
    level: totalLimit ? budgetLevel(totalSpent, totalLimit) : 'ok',
    unbudgeted,
    daysLeft,
    perDay: daysLeft && totalLeft > 0 ? Math.floor(totalLeft / daysLeft) : 0,
  };
}

// おすすめ予算を入れる：予算は置き換え、一覧にないカテゴリは支出カテゴリの最後に足す
export function applyPresetBudgets(expenseCategories, preset) {
  const budgets = cleanBudgets(preset);
  const expense = [...expenseCategories];
  for (const c of Object.keys(budgets)) if (!expense.includes(c)) expense.push(c);
  const total = Object.values(budgets).reduce((s, v) => s + v, 0);
  return { expense, budgets, total };
}
