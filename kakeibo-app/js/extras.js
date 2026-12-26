// 履歴の検索・よく使う記録・貯金の目標（画面に依存しない部分）
// どれも端末の中だけに保存し、暗号化したバックアップに入れます。
import { daysInMonth } from './logic.js';

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const intIn = (v, min, max) => (Number.isSafeInteger(v) && v >= min && v <= max ? v : null);

// ---------- 検索 ----------
// メモ・カテゴリ・金額で探す。スペースで区切った言葉はすべて含むもの。数字だけの言葉は金額にも当てる
export function searchEntries(entries, query, limit = 200) {
  const words = String(query || '').normalize('NFKC').toLowerCase().replace(/[¥,円]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = entries.filter((e) => {
    const hay = `${e.memo || ''} ${e.category || ''} ${e.type === 'income' ? '収入' : '支出'}`.normalize('NFKC').toLowerCase();
    return words.every((w) => hay.includes(w) || (/^\d+$/.test(w) && String(e.amount).includes(w)));
  });
  return hits.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, limit);
}

// ---------- よく使う記録 ----------
export const MAX_QUICK = 12;

export function cleanQuick(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const q of raw) {
    if (!q || typeof q !== 'object' || !ID_RE.test(q.id) || seen.has(q.id)) continue;
    const amount = intIn(q.amount, 1, 999999999);
    const category = str(q.category, 40);
    if (amount == null || !category) continue;
    seen.add(q.id);
    out.push({ id: q.id, type: q.type === 'income' ? 'income' : 'expense', category, amount, memo: str(q.memo, 200) });
    if (out.length >= MAX_QUICK) break;
  }
  return out;
}

// 同じ内容（種類・カテゴリ・金額・メモ）がすでにあるか
export const sameQuick = (a, b) => a.type === b.type && a.category === b.category && a.amount === b.amount && (a.memo || '') === (b.memo || '');

export const quickLabel = (q) => q.memo || q.category;

// ---------- 貯金の目標 ----------
export function cleanGoals(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const g of raw) {
    if (!g || typeof g !== 'object' || !ID_RE.test(g.id) || seen.has(g.id)) continue;
    const target = intIn(g.target, 1, 9999999999);
    if (target == null) continue;
    seen.add(g.id);
    out.push({
      id: g.id,
      name: str(g.name, 40) || '目標',
      target,
      saved: intIn(g.saved, 0, 9999999999) ?? 0,
      due: typeof g.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(g.due) ? g.due : '',
      log: (Array.isArray(g.log) ? g.log : [])
        .filter((l) => l && /^\d{4}-\d{2}-\d{2}$/.test(l.date) && Number.isSafeInteger(l.amount) && l.amount !== 0)
        .slice(-200).map((l) => ({ date: l.date, amount: l.amount })),
    });
    if (out.length >= 20) break;
  }
  return out;
}

// 残り・割合・期日までの月数と、月にいくら貯めればよいか
export function goalStatus(goal, today) {
  const left = Math.max(0, goal.target - goal.saved);
  const ratio = goal.target ? Math.min(1, goal.saved / goal.target) : 0;
  const done = goal.saved >= goal.target;
  let daysLeft = null;
  let monthsLeft = null;
  let perMonth = null;
  if (goal.due) {
    const ms = Date.parse(`${goal.due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
    daysLeft = Math.round(ms / 86400000);
    if (daysLeft >= 0) {
      // 今日から期日までにある月末の数（多くの人は月末前後にお金が入るので、その回数で割る）。最低1回
      let ends = 0;
      let [y, m] = today.slice(0, 7).split('-').map(Number);
      for (let i = 0; i < 600; i++) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const end = `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`;
        if (end > goal.due) break;
        if (end >= today) ends++;
        m += 1; if (m > 12) { m = 1; y += 1; }
      }
      monthsLeft = Math.max(1, ends);
      perMonth = left ? Math.ceil(left / monthsLeft) : 0;
    }
  }
  return { left, ratio, done, daysLeft, monthsLeft, perMonth, overdue: daysLeft != null && daysLeft < 0 && !done };
}
