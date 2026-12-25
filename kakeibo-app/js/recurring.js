// プロフィールと毎月の固定費（画面に依存しない部分）
// 家賃や光熱費などを「毎月◯日に自動で記録する」ための計算です。データはすべて端末の中だけに保存します。
import { daysInMonth, shiftMonth, monthOf } from './logic.js';

export const MAX_CATCHUP_MONTHS = 12; // しばらく開かなかったときに、さかのぼって記録する最大の月数
export const SAVINGS_RATE = 0.2; // 予算の提案で、自由に使えるお金のうち貯金に回す割合
// 予算の提案で、固定費を引いた残り（貯金を除く）を分ける割合
export const VARIABLE_SPLIT = [
  ['食費', 0.4], ['日用品', 0.1], ['交通費', 0.1], ['交際費', 0.15], ['趣味・娯楽', 0.15], ['衣服・美容', 0.1],
];
// 固定費をすばやく足すための候補（名前・カテゴリ・種類）
export const FIXED_SUGGESTIONS = [
  ['電気代', '水道光熱費', 'fixed'], ['ガス代', '水道光熱費', 'fixed'], ['水道代', '水道光熱費', 'fixed'],
  ['スマホ', '通信費', 'fixed'], ['ネット', '通信費', 'fixed'], ['サブスク', 'サブスク', 'sub'],
  ['ジム', 'サブスク', 'sub'], ['保険', 'その他', 'fixed'], ['分割払い', 'その他', 'fixed'],
];
export const RULE_KINDS = { rent: '家賃', fixed: '固定費', sub: 'サブスク' };

const pad = (n) => String(n).padStart(2, '0');
const intIn = (v, min, max) => (Number.isSafeInteger(v) && v >= min && v <= max ? v : null);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const MONTH_RE = /^\d{4}-\d{2}$/;

export function cleanProfile(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    name: str(p.name, 30),
    salary: intIn(p.salary, 0, 999999999),
    age: intIn(p.age, 0, 120),
    setupDone: p.setupDone === true,
    skipped: p.skipped === true,
    setupDate: typeof p.setupDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.setupDate) ? p.setupDate : null,
  };
}

export function cleanRecurring(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const id = str(r.id, 40);
    const amount = intIn(r.amount, 1, 999999999);
    const day = intIn(r.day, 1, 31);
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id) || seen.has(id) || amount == null || day == null) continue;
    seen.add(id);
    out.push({
      id,
      kind: r.kind in RULE_KINDS ? r.kind : 'fixed',
      name: str(r.name, 40) || '固定費',
      amount,
      category: str(r.category, 40) || 'その他',
      day,
      active: r.active !== false,
      startMonth: MONTH_RE.test(r.startMonth) ? r.startMonth : null,
      lastMonth: MONTH_RE.test(r.lastMonth) ? r.lastMonth : null,
    });
  }
  return out;
}

// その月の記録日（31日にした固定費は、2月なら28日か29日になる）
export function dueDate(month, day) {
  return `${month}-${pad(Math.min(day, daysInMonth(month)))}`;
}

// 新しく作った固定費は、今月の日付がまだ来ていなければ今月から、過ぎていれば来月から記録する
// （今月すでに手で記録したものと重ならないように）
export function firstMonthFor(day, today) {
  const month = monthOf(today);
  return dueDate(month, day) >= today ? month : shiftMonth(month, 1);
}

export const recurringEntryId = (ruleId, month) => `rec-${ruleId}-${month}`;

// アプリを開いたときに、期日が来た固定費を記録にする。
// 同じ月の同じ固定費は、記録のIDが決まっているので2回できない。消した記録も、もう作り直さない。
export function generateRecurring(rules, today, existingIds = new Set(), now = Date.now()) {
  const current = monthOf(today);
  const earliest = shiftMonth(current, -(MAX_CATCHUP_MONTHS - 1));
  const entries = [];
  const updated = rules.map((r) => ({ ...r }));
  for (const r of updated) {
    if (!r.active) continue;
    let m = r.lastMonth ? shiftMonth(r.lastMonth, 1) : (r.startMonth || firstMonthFor(r.day, today));
    if (m < earliest) m = earliest;
    while (m <= current) {
      const date = dueDate(m, r.day);
      if (date > today) break;
      const id = recurringEntryId(r.id, m);
      if (!existingIds.has(id)) {
        entries.push({
          id, type: 'expense', amount: r.amount, date, category: r.category,
          memo: r.name, createdAt: now, updatedAt: now, recurringId: r.id,
        });
      }
      r.lastMonth = m;
      m = shiftMonth(m, 1);
    }
  }
  return { entries, rules: updated };
}

// 目標予算の提案：固定費を引いた残りから貯金の分（20%）を除き、日々のカテゴリに分ける（1,000円単位）。
// 固定費は目標予算に入れない（固定費は固定費のリストで管理する）
export function suggestBudgets(salary, fixed) {
  const budgets = {};
  let fixedTotal = 0;
  for (const f of fixed) if (f && f.amount > 0) fixedTotal += f.amount;
  const free = Math.max(0, (salary || 0) - fixedTotal);
  const savings = Math.round((free * SAVINGS_RATE) / 1000) * 1000;
  const spend = Math.max(0, free - savings);
  for (const [cat, share] of VARIABLE_SPLIT) {
    const v = Math.floor((spend * share) / 1000) * 1000;
    if (v > 0) budgets[cat] = v;
  }
  return { budgets, fixedTotal, free, savings };
}

// 1.7.0までの予算は固定費の分も入っていた。目標予算だけにする（固定費の分を引き、0になったカテゴリは外す）
export function toTargetBudgets(budgets, rules) {
  const fixedBy = new Map();
  for (const r of rules || []) fixedBy.set(r.category, (fixedBy.get(r.category) || 0) + r.amount);
  const out = {};
  for (const [c, v] of Object.entries(budgets || {})) {
    const left = v - (fixedBy.get(c) || 0);
    if (left > 0) out[c] = left;
  }
  return out;
}

// 固定費を足す・直す。新しいもの（と止めていたのをまた動かすもの）は、今月の日付が過ぎていれば来月から記録する
export function upsertRule(rules, draft, today) {
  const old = rules.find((r) => r.id === draft.id);
  const active = draft.active !== false;
  const keep = old && old.active && active;
  const rule = {
    ...(old || {}), ...draft, active,
    startMonth: keep ? old.startMonth : firstMonthFor(draft.day, today),
    lastMonth: keep ? old.lastMonth : null,
  };
  const clean = cleanRecurring([rule])[0];
  if (!clean) return rules;
  return old ? rules.map((r) => (r.id === clean.id ? clean : r)) : [...rules, clean];
}

// ホームの「収入」：今月の収入をまだ記録していなければ、手取りの月収を見込みとして使う
export function expectedIncome(recordedIncome, salary) {
  if (recordedIncome > 0) return { amount: recordedIncome, estimated: false };
  if (salary > 0) return { amount: salary, estimated: true };
  return { amount: 0, estimated: false };
}

// ---------- 月のお金の流れ ----------
// 収入 − 固定費 − 日々の予算 = 貯金にまわせるお金。
// 「1日あたり」は、日々の予算（固定費を除いた分）の残り ÷ 残りの日数。固定費は日々のお金に入れない。
//
// - 固定費の予算：予算のうち、そのカテゴリの固定費の合計まで。残りがそのカテゴリの日々の予算。
// - 固定費しかないカテゴリ（家賃の「住居」など）は、手で入れた記録も固定費として数える。
// - 使い始めた月（setupDate か最初の記録の日が2日以降）は、日々の予算を残りの日数の分だけにする。
export function monthPlan({ entries, month, today, budgets = {}, rules = [], salary = null, startDate = null }) {
  const inMonth = entries.filter((e) => monthOf(e.date) === month);
  const income = expectedIncome(inMonth.filter((e) => e.type === 'income').reduce((a, e) => a + e.amount, 0), salary);
  const ids = new Map(inMonth.map((e) => [e.id, e]));
  const dim = daysInMonth(month);
  const current = today ? monthOf(today) : null;

  // 固定費（今月の分）。自動で記録しない固定費も、固定費として数える
  const fixedByCat = new Map();
  for (const r of rules) fixedByCat.set(r.category, (fixedByCat.get(r.category) || 0) + r.amount);
  const items = rules.map((r) => {
    const date = dueDate(month, r.day);
    const entry = ids.get(recurringEntryId(r.id, month));
    let status = 'upcoming';
    if (entry) status = 'paid';
    else if (r.startMonth && month < r.startMonth) status = 'next';
    else if (current && month < current) status = 'unpaid';
    else if (today && month === current && date < today) status = 'unpaid'; // 日が過ぎたのに記録がない
    return { id: r.id, name: r.name, category: r.category, amount: entry ? entry.amount : r.amount, date, status };
  }).sort((a, b) => a.date.localeCompare(b.date));
  // カテゴリごとの目標予算（固定費は入っていない）
  const varBudget = (c) => Math.max(0, budgets[c] || 0);
  const fixedOnly = (c) => fixedByCat.has(c) && varBudget(c) === 0;
  const matched = new Set(items.filter((i) => i.status === 'paid').map((i) => recurringEntryId(i.id, month)));
  let orphanFixed = 0;
  let fixedManual = 0;
  const manualBy = new Map();
  const spentBy = new Map();
  for (const e of inMonth) {
    if (e.type !== 'expense') continue;
    // 消した固定費の記録（解約したサブスクなど）も、その月の固定費として数える
    if (e.recurringId) { if (!matched.has(e.id)) orphanFixed += e.amount; continue; }
    if (fixedOnly(e.category)) {
      fixedManual += e.amount;
      manualBy.set(e.category, (manualBy.get(e.category) || 0) + e.amount);
      continue;
    }
    spentBy.set(e.category, (spentBy.get(e.category) || 0) + e.amount);
  }
  // 家賃などを手で記録したときは、その固定費を支払いずみにする
  for (const i of items) {
    if (i.status !== 'upcoming' && i.status !== 'unpaid') continue;
    const m = manualBy.get(i.category) || 0;
    if (m >= i.amount) { i.status = 'paid'; i.manual = true; manualBy.set(i.category, m - i.amount); }
  }
  const counted = items.filter((i) => i.status !== 'next');
  const extraManual = [...manualBy.values()].reduce((a, v) => a + v, 0) + orphanFixed;
  const fixedPaid = counted.filter((i) => i.status === 'paid').reduce((a, i) => a + i.amount, 0) + extraManual;
  const fixedPlanned = counted.reduce((a, i) => a + i.amount, 0) + orphanFixed;
  // 手で入れた家賃などが予定より多ければ、そちらを固定費の合計にする
  const fixedTotal = Math.max(fixedPlanned, fixedPaid);
  const upcoming = counted.filter((i) => i.status === 'upcoming');
  const fixedLeft = upcoming.reduce((a, i) => a + i.amount, 0);

  // 使い始めた月は、残りの日数の分だけ
  const startDay = startDate && monthOf(startDate) === month ? Number(startDate.slice(8, 10)) : 1;
  const factor = startDay > 1 ? (dim - startDay + 1) / dim : 1;
  const hasBudgets = Object.values(budgets).some((v) => v > 0);
  let rows = [];
  let fullLimit;
  if (hasBudgets) {
    rows = Object.keys(budgets).filter((c) => varBudget(c) > 0).map((c) => {
      const limit = Math.round(varBudget(c) * factor);
      const spent = spentBy.get(c) || 0;
      const ratio = limit ? spent / limit : 0;
      return { category: c, limit, fullLimit: varBudget(c), fixed: fixedByCat.get(c) || 0, spent, left: limit - spent, ratio, level: spent > limit ? 'over' : ratio >= 0.8 ? 'warn' : 'ok' };
    });
    fullLimit = rows.reduce((a, r) => a + r.fullLimit, 0);
  } else {
    // 予算がないとき：収入から固定費を引いた分を日々のお金とする
    fullLimit = Math.max(0, income.amount - fixedTotal);
  }
  // 予算がないときは 収入 − 固定費 がそのまま使えるお金（日割りにしない）
  const limit = hasBudgets ? rows.reduce((a, r) => a + r.limit, 0) : fullLimit;
  const spent = [...spentBy.values()].reduce((a, v) => a + v, 0);
  const left = limit - spent;
  const daysLeft = today && current === month ? dim - Number(today.slice(8, 10)) + 1 : null;
  const unbudgeted = [...spentBy.entries()].filter(([c]) => !hasBudgets || !(c in budgets) || varBudget(c) === 0)
    .map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
  return {
    income,
    fixed: { total: fixedTotal, paid: fixedPaid, left: fixedLeft, items, manual: fixedManual },
    variable: {
      limit, fullLimit, spent, left, rows, unbudgeted,
      ratio: limit ? spent / limit : 0,
      level: limit ? (spent > limit ? 'over' : spent / limit >= 0.8 ? 'warn' : 'ok') : 'ok',
      daysLeft,
      perDay: daysLeft && left > 0 ? Math.floor(left / daysLeft) : 0,
      prorated: hasBudgets && factor < 1,
      startDay,
    },
    hasBudgets,
    // 収入 − 固定費 − 目標予算（1か月分）＝ 貯金。使い始めた月も1か月分で計算する
    savings: income.amount - fixedTotal - fullLimit,
    // 目標予算を超えた分だけ、貯金が減る
    over: Math.max(0, spent - limit),
    savingsNow: income.amount - fixedTotal - fullLimit - Math.max(0, spent - limit),
  };
}
