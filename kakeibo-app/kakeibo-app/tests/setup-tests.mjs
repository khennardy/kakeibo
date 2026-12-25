// はじめの設定と毎月の固定費のテスト
// 実行方法: node tests/setup-tests.mjs
import assert from 'node:assert/strict';
import {
  cleanProfile, cleanRecurring, dueDate, firstMonthFor, generateRecurring, recurringEntryId,
  suggestBudgets, expectedIncome, MAX_CATCHUP_MONTHS,
} from '../js/recurring.js';
import { validateBackupData } from '../js/logic.js';
import { encryptBackup, decryptBackup } from '../js/crypto.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

const rule = (over = {}) => ({ id: 'rent1', kind: 'rent', name: '家賃', amount: 60000, category: '住居', day: 27, active: true, startMonth: '2026-12', lastMonth: null, ...over });
const run = (rules, today, entries = []) => generateRecurring(rules, today, new Set(entries.map((e) => e.id)), 1);

await test('月末の日：31日は短い月なら月末になる', () => {
  assert.equal(dueDate('2027-02', 31), '2027-02-28');
  assert.equal(dueDate('2028-02', 31), '2028-02-29');
  assert.equal(dueDate('2027-04', 31), '2027-04-30');
  assert.equal(dueDate('2027-01', 31), '2027-01-31');
  assert.equal(dueDate('2027-02', 30), '2027-02-28');
  assert.equal(dueDate('2027-03', 5), '2027-03-05');
});

await test('最初の月：今月の日がまだ来ていなければ今月から、過ぎていれば来月から', () => {
  assert.equal(firstMonthFor(27, '2026-12-25'), '2026-12');
  assert.equal(firstMonthFor(25, '2026-12-25'), '2026-12', '今日が当日なら今月');
  assert.equal(firstMonthFor(1, '2026-12-25'), '2027-01');
  assert.equal(firstMonthFor(31, '2027-02-28'), '2027-02', '2月の31日指定は28日');
});

await test('期日が来たら記録し、まだなら記録しない', () => {
  assert.equal(run([rule()], '2026-12-26').entries.length, 0);
  const r = run([rule()], '2026-12-27');
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries[0], {
    id: 'rec-rent1-2026-12', type: 'expense', amount: 60000, date: '2026-12-27', category: '住居',
    memo: '家賃', createdAt: 1, updatedAt: 1, recurringId: 'rent1',
  });
  assert.equal(r.rules[0].lastMonth, '2026-12');
});

await test('同じ日に何度開いても、同じ月の固定費は1回だけ', () => {
  const first = run([rule()], '2026-12-28');
  assert.equal(first.entries.length, 1);
  const second = run(first.rules, '2026-12-28', first.entries);
  assert.equal(second.entries.length, 0, 'lastMonth で止まる');
  const lost = run([rule()], '2026-12-29', first.entries);
  assert.equal(lost.entries.length, 0, '記録が残っていれば、lastMonth が消えても重ならない');
});

await test('自分で消した固定費の記録は、作り直さない', () => {
  const first = run([rule()], '2026-12-28');
  const again = run(first.rules, '2026-12-30', []);
  assert.equal(again.entries.length, 0);
});

await test('しばらく開かなかったら、その間の月をさかのぼって記録する（年をまたいでも）', () => {
  const r = run([rule({ day: 31, startMonth: '2026-12' })], '2027-04-02');
  assert.deepEqual(r.entries.map((e) => e.date), ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
  assert.equal(r.rules[0].lastMonth, '2027-03', '4月30日はまだ');
  const next = run(r.rules, '2027-04-30', r.entries);
  assert.deepEqual(next.entries.map((e) => e.date), ['2027-04-30']);
});

await test(`さかのぼるのは最大${MAX_CATCHUP_MONTHS}か月`, () => {
  const r = run([rule({ day: 1, startMonth: '2024-01' })], '2026-12-25');
  assert.equal(r.entries.length, MAX_CATCHUP_MONTHS);
  assert.equal(r.entries[0].date, '2026-01-01');
  assert.equal(r.entries.at(-1).date, '2026-12-01');
});

await test('止めている固定費は記録しない／金額を変えたら次の月から新しい金額', () => {
  assert.equal(run([rule({ active: false })], '2027-03-01').entries.length, 0);
  const a = run([rule()], '2026-12-27');
  const changed = a.rules.map((r) => ({ ...r, amount: 65000 }));
  const b = run(changed, '2027-01-27', a.entries);
  assert.equal(b.entries[0].amount, 65000);
  assert.equal(a.entries[0].amount, 60000, 'すでにある記録は変えない');
});

await test('記録のIDは固定費と月で決まる', () => {
  assert.equal(recurringEntryId('abc', '2027-01'), 'rec-abc-2027-01');
});

await test('予算の提案：固定費はそのまま、残りは貯金20%を除いて分ける', () => {
  const r = suggestBudgets(250000, [
    { category: '住居', amount: 70000 }, { category: '通信費', amount: 5000 }, { category: '趣味・娯楽', amount: 1500 },
  ]);
  assert.equal(r.fixedTotal, 76500);
  assert.equal(r.free, 173500);
  assert.equal(r.savings, 35000);
  assert.equal(r.budgets['住居'], 70000);
  assert.equal(r.budgets['通信費'], 5000);
  assert.equal(r.budgets['食費'], 55000, '(173,500 − 35,000) × 40% を1,000円単位で切り捨て');
  assert.equal(r.budgets['趣味・娯楽'], 1500 + 20000, '固定費と同じカテゴリには足す');
  const total = Object.values(r.budgets).reduce((a, b) => a + b, 0);
  assert.ok(total <= 250000 - r.savings, '貯金の分を残す');
  assert.deepEqual(suggestBudgets(0, [{ category: '住居', amount: 50000 }]).budgets, { 住居: 50000 }, '月収がなければ固定費だけ');
});

await test('ホームの収入：記録があればそれ、なければ月収を見込みとして使う', () => {
  assert.deepEqual(expectedIncome(280000, 250000), { amount: 280000, estimated: false });
  assert.deepEqual(expectedIncome(0, 250000), { amount: 250000, estimated: true });
  assert.deepEqual(expectedIncome(0, null), { amount: 0, estimated: false });
});

await test('プロフィールと固定費の中身チェック', () => {
  assert.deepEqual(cleanProfile({ name: '  テスト  ', salary: 250000, age: 30, setupDone: true, extra: 'x' }),
    { name: 'テスト', salary: 250000, age: 30, setupDone: true, skipped: false });
  assert.deepEqual(cleanProfile({ salary: -1, age: 999 }), { name: '', salary: null, age: null, setupDone: false, skipped: false });
  assert.deepEqual(cleanProfile(null), { name: '', salary: null, age: null, setupDone: false, skipped: false });
  const rules = cleanRecurring([
    rule(), rule(), { ...rule(), id: 'bad id!' }, { ...rule(), id: 'x2', amount: 0 }, { ...rule(), id: 'x3', day: 32 },
    { id: 'x4', amount: 3000, day: 5, name: '', category: '' },
  ]);
  assert.deepEqual(rules.map((r) => r.id), ['rent1', 'x4'], '重複や正しくないものは捨てる');
  assert.deepEqual(rules[1], { id: 'x4', kind: 'fixed', name: '固定費', amount: 3000, category: 'その他', day: 5, active: true, startMonth: null, lastMonth: null });
  assert.deepEqual(cleanRecurring('nope'), []);
});

await test('バックアップにプロフィールと固定費が入り、固定費の印も残る（古いバックアップも読める）', async () => {
  const data = {
    entries: [{ id: 'rec-rent1-2026-12', type: 'expense', amount: 60000, date: '2026-12-27', category: '住居', memo: '家賃', createdAt: 1, updatedAt: 1, recurringId: 'rent1' }],
    categories: { expense: ['住居'], income: ['給料'] },
    budgets: { 住居: 60000 },
    profile: { name: 'テスト', salary: 250000, age: 30, setupDone: true },
    recurring: [rule({ lastMonth: '2026-12' })],
  };
  const back = validateBackupData(await decryptBackup(await encryptBackup(data, 'password123'), 'password123'));
  assert.equal(back.entries[0].recurringId, 'rent1');
  assert.deepEqual(cleanProfile(back.profile).name, 'テスト');
  assert.equal(cleanRecurring(back.recurring)[0].lastMonth, '2026-12');
  const old = validateBackupData({ entries: [], categories: data.categories });
  assert.equal(old.profile, undefined, '古いバックアップにはない（いまの設定を残す）');
  assert.equal(old.recurring, undefined);
  const badTag = validateBackupData({ entries: [{ ...data.entries[0], recurringId: '<script>' }] });
  assert.equal(badTag.entries[0].recurringId, undefined);
});

console.log(`\n${n}件の設定・固定費のテストがすべて通りました`);
