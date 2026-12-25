// はじめの設定と毎月の固定費のテスト
// 実行方法: node tests/setup-tests.mjs
import assert from 'node:assert/strict';
import {
  cleanProfile, cleanRecurring, dueDate, firstMonthFor, generateRecurring, recurringEntryId,
  suggestBudgets, expectedIncome, MAX_CATCHUP_MONTHS, monthPlan, toTargetBudgets, upsertRule,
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

await test('目標予算の提案：固定費は入れず、固定費を引いた残りから貯金20%を除いて分ける', () => {
  const r = suggestBudgets(250000, [
    { category: '住居', amount: 70000 }, { category: '通信費', amount: 5000 }, { category: '趣味・娯楽', amount: 1500 },
  ]);
  assert.equal(r.fixedTotal, 76500);
  assert.equal(r.free, 173500);
  assert.equal(r.savings, 35000);
  assert.equal(r.budgets['住居'], undefined, '家賃は目標予算に入れない');
  assert.equal(r.budgets['通信費'], undefined);
  assert.equal(r.budgets['食費'], 55000, '(173,500 − 35,000) × 40% を1,000円単位で切り捨て');
  assert.equal(r.budgets['趣味・娯楽'], 20000, '固定費と同じカテゴリでも足さない');
  const total = Object.values(r.budgets).reduce((a, b) => a + b, 0);
  assert.ok(total <= 250000 - 76500 - r.savings, '固定費と貯金の分を残す');
  assert.deepEqual(suggestBudgets(0, [{ category: '住居', amount: 50000 }]).budgets, {}, '月収がなければ目標予算はなし');
});

await test('1.7.0までの予算（固定費込み）を目標予算だけにする', () => {
  const rules = [rule(), { ...rule(), id: 'p1', category: '通信費', amount: 5000 }, { ...rule(), id: 's1', category: '趣味・娯楽', amount: 1500 }];
  assert.deepEqual(toTargetBudgets({ 住居: 60000, 通信費: 5000, 食費: 50000, '趣味・娯楽': 21500 }, rules), { 食費: 50000, '趣味・娯楽': 20000 });
  assert.deepEqual(toTargetBudgets({ 食費: 40000 }, []), { 食費: 40000 });
  assert.deepEqual(toTargetBudgets(undefined, rules), {});
});

await test('固定費を足す・直す：新しいものは日付が過ぎていれば来月から、直しても今月の分は二重にならない', () => {
  let rules = upsertRule([], { id: 'e1', kind: 'fixed', name: '電気代', amount: 6000, category: '水道光熱費', day: 20, active: true }, '2027-01-25');
  assert.equal(rules[0].startMonth, '2027-02');
  rules = upsertRule(rules, { id: 's1', kind: 'sub', name: '動画', amount: 1490, category: 'サブスク', day: 28, active: true }, '2027-01-25');
  assert.equal(rules[1].startMonth, '2027-01');
  assert.equal(rules[1].kind, 'sub');
  const recorded = rules.map((r) => (r.id === 's1' ? { ...r, lastMonth: '2027-01' } : r));
  const edited = upsertRule(recorded, { ...recorded[1], amount: 1990, day: 30 }, '2027-01-29');
  assert.equal(edited[1].amount, 1990);
  assert.equal(edited[1].lastMonth, '2027-01', '今月はもう記録ずみ');
  assert.equal(edited.length, 2);
  const bad = upsertRule(rules, { id: 'x', amount: 0, day: 5 }, '2027-01-25');
  assert.equal(bad.length, 2, '正しくないものは足さない');
});

await test('ホームの収入：記録があればそれ、なければ月収を見込みとして使う', () => {
  assert.deepEqual(expectedIncome(280000, 250000), { amount: 280000, estimated: false });
  assert.deepEqual(expectedIncome(0, 250000), { amount: 250000, estimated: true });
  assert.deepEqual(expectedIncome(0, null), { amount: 0, estimated: false });
});

await test('プロフィールと固定費の中身チェック', () => {
  assert.deepEqual(cleanProfile({ name: '  テスト  ', salary: 250000, age: 30, setupDone: true, extra: 'x' }),
    { name: 'テスト', salary: 250000, age: 30, setupDone: true, skipped: false, setupDate: null });
  assert.deepEqual(cleanProfile({ salary: -1, age: 999 }), { name: '', salary: null, age: null, setupDone: false, skipped: false, setupDate: null });
  assert.deepEqual(cleanProfile(null), { name: '', salary: null, age: null, setupDone: false, skipped: false, setupDate: null });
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
  assert.equal(old.budgetMode, undefined, '古いバックアップの予算は、戻すときに目標予算だけにする');
  assert.equal(validateBackupData({ ...data, budgetMode: 'targets' }).budgetMode, 'targets');
  assert.equal(validateBackupData({ ...data, budgetMode: '<x>' }).budgetMode, undefined);
  const badTag = validateBackupData({ entries: [{ ...data.entries[0], recurringId: '<script>' }] });
  assert.equal(badTag.entries[0].recurringId, undefined);
});

// ---------- 3つのお金：固定費（手が出せない）・目標予算（おさえる）・貯金（残す） ----------
// 例：手取り 280,000円、家賃 67,000円（27日）、電気・ガス・水道 12,000円（25日）、スマホ 5,000円（1日・来月から）、
// サブスク 1,500円（10日・来月から）。12月25日に使い始めた。数字は作った例です
const planRules = [
  rule({ amount: 67000 }),
  { id: 'util1', kind: 'fixed', name: '光熱費', amount: 12000, category: '水道光熱費', day: 25, active: true, startMonth: '2026-12', lastMonth: null },
  { id: 'phone1', kind: 'fixed', name: 'スマホ', amount: 5000, category: '通信費', day: 1, active: true, startMonth: '2027-01', lastMonth: null },
  { id: 'sub1', kind: 'sub', name: '動画', amount: 1500, category: 'サブスク', day: 10, active: true, startMonth: '2027-01', lastMonth: null },
];
const FIXED_ALL = 67000 + 12000 + 5000 + 1500;
const planBudgets = suggestBudgets(280000, planRules).budgets;
const TARGETS = Object.values(planBudgets).reduce((a, v) => a + v, 0);
const ex = (id, date, category, amount, over = {}) => ({ id, type: 'expense', amount, date, category, memo: '', createdAt: 1, updatedAt: 1, ...over });
const inc = (id, date, amount) => ({ id, type: 'income', amount, date, category: '給料', memo: '', createdAt: 1, updatedAt: 1 });
const plan = (entries, today, extra = {}) => monthPlan({ entries, month: today.slice(0, 7), today, budgets: planBudgets, rules: planRules, salary: 280000, ...extra });

await test('収入 280,000円：固定費・目標予算・貯金に分かれ、合計が収入になる', () => {
  const p = plan([inc('i1', '2027-01-25', 280000)], '2027-01-25');
  assert.equal(p.fixed.total, FIXED_ALL);
  assert.equal(p.variable.fullLimit, TARGETS, '目標予算に固定費は入らない');
  assert.equal(p.savings, 280000 - FIXED_ALL - TARGETS);
  assert.equal(p.fixed.total + p.variable.fullLimit + p.savings, 280000);
  assert.ok(p.savings >= 38000, `貯金は固定費を引いた残りの約20%: ${p.savings}`);
  assert.equal(p.variable.daysLeft, 7);
  assert.equal(p.variable.perDay, Math.floor(TARGETS / 7), '1日あたりは目標予算だけから');
  assert.equal(p.over, 0);
  assert.equal(p.savingsNow, p.savings);
});

await test('固定費の記録は目標予算を減らさず、支払いずみになる', () => {
  const entries = [
    ex(recurringEntryId('rent1', '2027-01'), '2027-01-27', '住居', 67000, { recurringId: 'rent1' }),
    ex(recurringEntryId('phone1', '2027-01'), '2027-01-01', '通信費', 5000, { recurringId: 'phone1' }),
    ex('e1', '2027-01-28', '食費', 3000),
  ];
  const p = plan(entries, '2027-01-28');
  assert.equal(p.variable.spent, 3000, '目標予算で使ったのは食費だけ');
  assert.equal(p.fixed.paid, 72000);
  assert.equal(p.fixed.left, 0, '28日にはもう払うものはない（光熱費・サブスクは記録なしのまま）');
});

await test('目標予算を超えると、その分だけ貯金が減る', () => {
  const food = planBudgets['食費'];
  const p = plan([ex('e1', '2027-01-20', '食費', food + 8000), ex('e2', '2027-01-20', '交際費', 1000)], '2027-01-20');
  const foodRow = p.variable.rows.find((r) => r.category === '食費');
  assert.equal(foodRow.level, 'over');
  assert.equal(p.variable.rows.find((r) => r.category === '交際費').level, 'ok');
  assert.equal(p.over, 0, '全体ではまだ目標予算の中');
  const big = plan([ex('e1', '2027-01-20', '食費', TARGETS + 10000)], '2027-01-20');
  assert.equal(big.over, 10000);
  assert.equal(big.savingsNow, big.savings - 10000);
});

await test('80%でもうすぐ、超えるとオーバー', () => {
  const food = planBudgets['食費'];
  const p = plan([ex('e1', '2027-01-20', '食費', Math.ceil(food * 0.85))], '2027-01-20');
  assert.equal(p.variable.rows.find((r) => r.category === '食費').level, 'warn');
});

await test('家賃や光熱費を手で記録しても固定費として数える', () => {
  const p = plan([ex('e1', '2027-01-20', '住居', 67000), ex('e2', '2027-01-20', '水道光熱費', 12500), ex('e3', '2027-01-20', '食費', 1000)], '2027-01-20');
  assert.equal(p.variable.spent, 1000);
  assert.equal(p.fixed.items.find((i) => i.id === 'rent1').status, 'paid');
  assert.equal(p.fixed.items.find((i) => i.id === 'util1').status, 'paid');
  assert.equal(p.fixed.paid, 67000 + 12000 + 500, '多かった500円も固定費');
});

await test('解約して消したサブスクの今月の記録も、固定費として残る', () => {
  const rules = planRules.filter((r) => r.id !== 'sub1');
  const p = plan([ex(recurringEntryId('sub1', '2027-01'), '2027-01-10', 'サブスク', 1500, { recurringId: 'sub1' })], '2027-01-12', { rules });
  assert.equal(p.variable.spent, 0);
  assert.equal(p.fixed.total, FIXED_ALL);
});

await test('目標予算のないカテゴリの支出も、使えるお金から引く', () => {
  const p = plan([ex('e1', '2027-01-10', 'その他', 5000)], '2027-01-10');
  assert.equal(p.variable.spent, 5000);
  assert.equal(p.variable.left, p.variable.limit - 5000);
  assert.deepEqual(p.variable.unbudgeted, [{ category: 'その他', amount: 5000 }]);
});

await test('使い始めた月（12月25日）は目標予算を残り7日分に、来月からの固定費は数えない', () => {
  const p = plan([inc('i1', '2026-12-25', 280000)], '2026-12-25', { startDate: '2026-12-25' });
  assert.equal(p.variable.startDay, 25);
  assert.ok(p.variable.prorated);
  assert.ok(Math.abs(p.variable.limit - (TARGETS * 7) / 31) <= p.variable.rows.length, `日割り ${p.variable.limit}`);
  assert.equal(p.variable.perDay, Math.floor(p.variable.limit / 7));
  assert.equal(p.fixed.total, 67000 + 12000, 'スマホとサブスクは1月から');
  assert.deepEqual(p.fixed.items.map((i) => i.status), ['next', 'next', 'upcoming', 'upcoming']);
  const jan = plan([], '2027-01-01', { startDate: '2026-12-25' });
  assert.equal(jan.variable.prorated, false, '次の月からは1か月分');
  assert.equal(jan.variable.limit, TARGETS);
});

await test('目標予算がないときは 収入 − 固定費 が使えるお金（日割りしない）', () => {
  const p = monthPlan({ entries: [ex('e1', '2026-12-26', '食費', 2000)], month: '2026-12', today: '2026-12-26', rules: planRules, salary: 280000, startDate: '2026-12-25' });
  assert.equal(p.income.estimated, true);
  assert.equal(p.variable.limit, 280000 - 79000);
  assert.equal(p.variable.left, 280000 - 79000 - 2000);
});

await test('自動で記録しない固定費も、固定費として数える', () => {
  const p = monthPlan({ entries: [], month: '2027-01', today: '2027-01-05', rules: [rule({ active: false })], salary: 250000 });
  assert.equal(p.fixed.total, 60000);
  assert.equal(p.fixed.items[0].status, 'upcoming');
});

console.log(`\n${n}件の設定・固定費のテストがすべて通りました`);
