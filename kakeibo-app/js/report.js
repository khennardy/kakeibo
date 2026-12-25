// 月ごとの書き出し（CSV）。画面に依存しないのでテストできます。
import { summarize, monthOf, monthLabel, budgetStatus } from './logic.js';

const TYPE_LABEL = { expense: '支出', income: '収入' };

// 表計算ソフトで数式として動かないように、文字の項目は先頭の = + - @ などを無害にする
function textCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const numCell = (n) => String(Math.round(Number(n) || 0));
const row = (cells) => cells.join(',');

// その月の明細と集計を1つのCSVにする。Excelで日本語が化けないように、先頭にBOMを付ける。
export function monthCsv(entries, month, budgets = {}) {
  const list = entries
    .filter((e) => monthOf(e.date) === month)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
  const s = summarize(entries, month);
  const b = budgetStatus(entries, month, budgets);
  const lines = [];
  lines.push(row([textCell(`家計簿 ${monthLabel(month)}`)]));
  lines.push('');
  lines.push(row(['日付', '種類', 'カテゴリ', '金額', 'メモ'].map(textCell)));
  for (const e of list) {
    lines.push(row([e.date, TYPE_LABEL[e.type] || e.type, textCell(e.category), numCell(e.amount), textCell(e.memo || '')]));
  }
  lines.push('');
  lines.push(row(['集計', '金額'].map(textCell)));
  lines.push(row([textCell('収入合計'), numCell(s.income)]));
  lines.push(row([textCell('支出合計'), numCell(s.expense)]));
  lines.push(row([textCell('収支'), numCell(s.balance)]));
  if (b.totalLimit) {
    lines.push(row([textCell('予算合計'), numCell(b.totalLimit)]));
    lines.push(row([textCell('予算の残り'), numCell(b.totalLeft)]));
  }
  lines.push('');
  lines.push(row(['カテゴリ', '種類', '金額', '予算', '予算の残り'].map(textCell)));
  const limits = new Map(b.rows.map((r) => [r.category, r]));
  for (const r of s.expenseByCategory) {
    const lim = limits.get(r.category);
    lines.push(row([textCell(r.category), '支出', numCell(r.amount), lim ? numCell(lim.limit) : '', lim ? numCell(lim.left) : '']));
  }
  // 予算はあるが、まだ使っていないカテゴリ
  for (const r of b.rows) {
    if (!s.expenseByCategory.some((x) => x.category === r.category)) {
      lines.push(row([textCell(r.category), '支出', '0', numCell(r.limit), numCell(r.left)]));
    }
  }
  for (const r of s.incomeByCategory) lines.push(row([textCell(r.category), '収入', numCell(r.amount), '', '']));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export const csvFileName = (month) => `kakeibo-${month}.csv`;
