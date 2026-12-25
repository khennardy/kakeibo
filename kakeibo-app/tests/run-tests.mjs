// 実行方法: node tests/run-tests.mjs
import assert from 'node:assert/strict';
import { encryptBackup, decryptBackup } from '../js/crypto.js';
import {
  parseAmount, summarize, shiftMonth, validateBackupData, groupByDate, formatYen,
  dailyExpense, monthlyTrend, recentEntries, daysInMonth, cleanBudgets, budgetStatus, budgetLevel,
  applyPresetBudgets, DEFAULT_CATEGORIES,
} from '../js/logic.js';
import { categoryStyle } from '../js/categories.js';
import { monthCsv, csvFileName } from '../js/report.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

const sample = {
  entries: [
    { id: 'a', type: 'expense', amount: 1200, date: '2026-12-01', category: '食費', memo: '<b>スーパー</b>', createdAt: 1, updatedAt: 1 },
    { id: 'b', type: 'expense', amount: 800, date: '2026-12-03', category: '交通費', memo: '', createdAt: 2, updatedAt: 2 },
    { id: 'c', type: 'income', amount: 300000, date: '2026-12-25', category: '給料', memo: '', createdAt: 3, updatedAt: 3 },
    { id: 'd', type: 'expense', amount: 500, date: '2026-11-30', category: '食費', memo: '', createdAt: 4, updatedAt: 4 },
  ],
  categories: { expense: ['食費', '交通費'], income: ['給料'] },
};

await test('暗号化して同じパスワードで戻せる', async () => {
  const text = await encryptBackup(sample, 'correct horse battery');
  assert.ok(!text.includes('スーパー'), '暗号文に中身が見えてはいけない');
  assert.deepEqual(await decryptBackup(text, 'correct horse battery'), sample);
});

await test('同じデータでも毎回ちがう暗号文になる', async () => {
  const a = await encryptBackup(sample, 'password123');
  const b = await encryptBackup(sample, 'password123');
  assert.notEqual(JSON.parse(a).data, JSON.parse(b).data);
});

await test('パスワードが違うと戻せない', async () => {
  const text = await encryptBackup(sample, 'password123');
  await assert.rejects(decryptBackup(text, 'password124'), /パスワードが違う/);
});

await test('ファイルが書き換えられていると戻せない', async () => {
  const f = JSON.parse(await encryptBackup(sample, 'password123'));
  const bytes = Buffer.from(f.data, 'base64'); bytes[5] ^= 1; f.data = bytes.toString('base64');
  await assert.rejects(decryptBackup(JSON.stringify(f), 'password123'), /壊れて/);
});

await test('短いパスワードは使えない', async () => {
  await assert.rejects(encryptBackup(sample, 'short'), /8文字以上/);
});

await test('関係ないファイルは読み込まない', async () => {
  await assert.rejects(decryptBackup('{"hello":1}', 'password123'), /バックアップファイルではありません/);
  await assert.rejects(decryptBackup('not json', 'password123'), /形式/);
});

await test('金額の読み取り（全角・カンマ・円記号）', () => {
  assert.equal(parseAmount('1200'), 1200);
  assert.equal(parseAmount('１，２００円'), 1200);
  assert.equal(parseAmount('¥3,000'), 3000);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount('12.5'), null);
  assert.equal(parseAmount(''), null);
});

await test('月ごとの集計', () => {
  const s = summarize(sample.entries, '2026-12');
  assert.equal(s.income, 300000);
  assert.equal(s.expense, 2000);
  assert.equal(s.balance, 298000);
  assert.equal(s.count, 3);
  assert.deepEqual(s.expenseByCategory.map((r) => r.category), ['食費', '交通費']);
  assert.equal(summarize(sample.entries, '2026-11').expense, 500);
});

await test('月の移動（年またぎ）', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});

await test('日付ごとのまとめは新しい順', () => {
  assert.deepEqual(groupByDate(sample.entries).map((g) => g.date), ['2026-12-25', '2026-12-03', '2026-12-01', '2026-11-30']);
});

await test('バックアップの中身チェック', () => {
  assert.equal(validateBackupData(sample).entries.length, 4);
  assert.throws(() => validateBackupData({ entries: [{ id: 'x', type: 'expense', amount: -1, date: '2026-12-01', category: 'a' }] }));
  assert.throws(() => validateBackupData({}));
});

await test('円の表示', () => {
  assert.match(formatYen(1234567), /1,234,567/);
});

await test('日ごとの支出と月の日数', () => {
  assert.equal(daysInMonth('2026-02'), 28);
  assert.equal(daysInMonth('2028-02'), 29);
  const d = dailyExpense(sample.entries, '2026-12');
  assert.equal(d.length, 31);
  assert.equal(d[0], 1200);
  assert.equal(d[2], 800);
  assert.equal(d[24], 0, '収入は日ごとの支出に入れない');
});

await test('半年の推移', () => {
  const t = monthlyTrend(sample.entries, '2027-01', 3);
  assert.deepEqual(t.map((r) => r.month), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(t[1], { month: '2026-12', income: 300000, expense: 2000 });
  assert.equal(t[0].expense, 500);
});

await test('最近の記録', () => {
  assert.deepEqual(recentEntries(sample.entries, 2).map((e) => e.id), ['c', 'b']);
});

await test('カテゴリの色とアイコン', () => {
  assert.equal(categoryStyle('食費', 'expense').icon, 'food');
  const custom = categoryStyle('ペット', 'expense');
  assert.equal(custom.icon, null);
  assert.equal(custom.letter, 'ペ');
  assert.equal(categoryStyle('ペット', 'expense').color, custom.color, '同じ名前なら同じ色');
});

await test('予算データの整理', () => {
  assert.deepEqual(cleanBudgets({ 食費: 50000, 交通費: -1, 日用品: 1.5, 住居: '80000' }), { 食費: 50000 });
  assert.deepEqual(cleanBudgets(null), {});
  assert.deepEqual(cleanBudgets([1, 2]), {});
});

await test('予算の状態（残り・注意・オーバー）', () => {
  assert.equal(budgetLevel(100, 1000), 'ok');
  assert.equal(budgetLevel(800, 1000), 'warn');
  assert.equal(budgetLevel(1001, 1000), 'over');
  const b = budgetStatus(sample.entries, '2026-12', { 食費: 1000, 交通費: 6000 }, '2026-12-22');
  const food = b.rows.find((r) => r.category === '食費');
  assert.equal(food.spent, 1200);
  assert.equal(food.left, -200);
  assert.equal(food.level, 'over');
  assert.equal(b.totalLimit, 7000);
  assert.equal(b.totalSpent, 2000);
  assert.equal(b.totalLeft, 5000);
  assert.equal(b.daysLeft, 10);
  assert.equal(b.perDay, 500);
  assert.deepEqual(b.unbudgeted, []);
  const b2 = budgetStatus(sample.entries, '2026-12', { 交通費: 6000 }, '2026-12-22');
  assert.deepEqual(b2.unbudgeted, [{ category: '食費', amount: 1200 }]);
  assert.equal(budgetStatus(sample.entries, '2026-11', { 食費: 1000 }, '2026-12-22').daysLeft, null);
});

await test('予算はバックアップに入り、古いバックアップでも読める', async () => {
  const withBudget = { ...sample, budgets: { 食費: 40000 } };
  const back = validateBackupData(await decryptBackup(await encryptBackup(withBudget, 'password123'), 'password123'));
  assert.deepEqual(back.budgets, { 食費: 40000 });
  assert.deepEqual(validateBackupData(sample).budgets, {}, '予算のない古いバックアップ');
});

await test('おすすめ予算の入れ方', () => {
  const sampleBudgets = { 食費: 40000, 交通費: 6000, 日用品: 7000 };
  const p = applyPresetBudgets(DEFAULT_CATEGORIES.expense, sampleBudgets);
  assert.equal(Object.keys(p.budgets).length, 3);
  assert.equal(p.total, 53000);
  assert.deepEqual(p.expense, DEFAULT_CATEGORIES.expense, '既定のカテゴリならカテゴリは増えない');
  const q = applyPresetBudgets(['食費'], { 食費: 40000, 住居: 60000 });
  assert.deepEqual(q.expense, ['食費', '住居'], '消したカテゴリは最後に戻す');
  assert.deepEqual(applyPresetBudgets(['食費'], {}).budgets, {}, '空なら何も入らない');
});

// CSVを行と列に分ける（テスト用の簡単な読み取り）
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\r') { /* skip */ } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

await test('月のCSV：BOM付き、明細と集計、予算との比較', () => {
  const entries = [
    ...sample.entries,
    { id: 'e', type: 'expense', amount: 3000, date: '2026-12-10', category: '食費', memo: 'ランチ, "友達"と\n2人', createdAt: 5 },
    { id: 'f', type: 'expense', amount: 500, date: '2026-12-11', category: '日用品', memo: '=HYPERLINK("x")', createdAt: 6 },
  ];
  const text = monthCsv(entries, '2026-12', { 食費: 4000, 住居: 50000 });
  assert.equal(text.charCodeAt(0), 0xFEFF, '先頭にBOM');
  assert.ok(text.includes('\r\n'), '改行はCRLF');
  const rows = parseCsv(text.slice(1));
  assert.deepEqual(rows[0], ['家計簿 2026年12月']);
  const hi = rows.findIndex((r) => r[0] === '日付');
  assert.deepEqual(rows[hi], ['日付', '種類', 'カテゴリ', '金額', 'メモ']);
  const detail = [];
  for (let i = hi + 1; rows[i] && rows[i].length > 1; i++) detail.push(rows[i]);
  assert.equal(detail.length, 5, '12月の5件だけ（11月は入れない）');
  assert.deepEqual(detail[0], ['2026-12-01', '支出', '食費', '1200', '<b>スーパー</b>']);
  assert.deepEqual(detail.find((r) => r[3] === '3000'), ['2026-12-10', '支出', '食費', '3000', 'ランチ, "友達"と\n2人'], 'カンマ・引用符・改行も壊れない');
  assert.equal(detail.find((r) => r[3] === '500')[4], `'=HYPERLINK("x")`, '数式として動かないようにする');
  const get = (k) => rows.find((r) => r[0] === k);
  assert.equal(get('収入合計')[1], '300000');
  assert.equal(get('支出合計')[1], '5500');
  assert.equal(get('収支')[1], '294500');
  assert.equal(get('予算合計')[1], '54000');
  const ci = rows.findIndex((r) => r[0] === 'カテゴリ' && r[1] === '種類');
  const cats = rows.slice(ci + 1).filter((r) => r.length > 1);
  assert.deepEqual(cats.find((r) => r[0] === '食費'), ['食費', '支出', '4200', '4000', '-200'], '予算を超えたらマイナス');
  assert.deepEqual(cats.find((r) => r[0] === '住居'), ['住居', '支出', '0', '50000', '50000'], '使っていない予算のカテゴリも出す');
  assert.deepEqual(cats.find((r) => r[0] === '交通費'), ['交通費', '支出', '800', '', ''], '予算なしのカテゴリは空欄');
  assert.deepEqual(cats.find((r) => r[0] === '給料'), ['給料', '収入', '300000', '', '']);
  assert.equal(csvFileName('2026-12'), 'kakeibo-2026-12.csv');
});

await test('月のCSV：記録がない月でも作れる', () => {
  const rows = parseCsv(monthCsv([], '2027-01').slice(1));
  assert.equal(rows.find((r) => r[0] === '支出合計')[1], '0');
  assert.ok(!rows.some((r) => r[0] === '予算合計'), '予算がなければ予算の行は出さない');
});

console.log(`\n${n}件のテストがすべて通りました`);
