// プロフィールと毎月の固定費（画面に依存しない部分）
// 家賃や光熱費などを「毎月◯日に自動で記録する」ための計算です。データはすべて端末の中だけに保存します。
import { daysInMonth, shiftMonth, monthOf } from './logic.js';

export const MAX_CATCHUP_MONTHS = 12; // しばらく開かなかったときに、さかのぼって記録する最大の月数
export const SAVINGS_RATE = 0.2; // 予算の提案で、自由に使えるお金のうち貯金に回す割合
// 予算の提案で、固定費を引いた残り（貯金を除く）を分ける割合
export const VARIABLE_SPLIT = [
  ['食費', 0.4], ['日用品', 0.1], ['交通費', 0.1], ['交際費', 0.15], ['趣味・娯楽', 0.15], ['衣服・美容', 0.1],
];
// 固定費をすばやく足すための候補（名前とカテゴリ）
export const FIXED_SUGGESTIONS = [
  ['水道光熱費', '水道光熱費'], ['スマホ', '通信費'], ['ネット', '通信費'], ['サブスク', '趣味・娯楽'],
  ['ジム', '趣味・娯楽'], ['保険', 'その他'], ['分割払い', 'その他'],
];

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
      kind: r.kind === 'rent' ? 'rent' : 'fixed',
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

// 予算の提案：固定費はそのカテゴリの予算に、残りは貯金の分を除いて日々のカテゴリに分ける（1,000円単位）
export function suggestBudgets(salary, fixed) {
  const budgets = {};
  let fixedTotal = 0;
  for (const f of fixed) {
    if (!f || !(f.amount > 0)) continue;
    budgets[f.category] = (budgets[f.category] || 0) + f.amount;
    fixedTotal += f.amount;
  }
  const free = Math.max(0, (salary || 0) - fixedTotal);
  const savings = Math.round((free * SAVINGS_RATE) / 1000) * 1000;
  const spend = Math.max(0, free - savings);
  for (const [cat, share] of VARIABLE_SPLIT) {
    const v = Math.floor((spend * share) / 1000) * 1000;
    if (v > 0) budgets[cat] = (budgets[cat] || 0) + v;
  }
  return { budgets, fixedTotal, free, savings };
}

// ホームの「収入」：今月の収入をまだ記録していなければ、手取りの月収を見込みとして使う
export function expectedIncome(recordedIncome, salary) {
  if (recordedIncome > 0) return { amount: recordedIncome, estimated: false };
  if (salary > 0) return { amount: salary, estimated: true };
  return { amount: 0, estimated: false };
}
