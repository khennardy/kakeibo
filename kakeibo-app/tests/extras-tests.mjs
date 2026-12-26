// 検索・よく使う・貯金の目標のテスト
// 実行方法: node tests/extras-tests.mjs
import assert from 'node:assert/strict';
import { searchEntries, cleanQuick, sameQuick, MAX_QUICK, cleanGoals, goalStatus } from '../js/extras.js';
import { validateBackupData } from '../js/logic.js';

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok -', name); };
const e = (id, date, amount, category, memo = '', type = 'expense') => ({ id, date, amount, category, memo, type, createdAt: 1 });
const list = [
  e('1', '2026-11-03', 1280, '食費', 'スーパーA 牛乳'),
  e('2', '2026-12-01', 220, '交通費', '電車'),
  e('3', '2026-12-05', 1280, '日用品', ''),
  e('4', '2026-12-10', 3000, '給料', '', 'income'),
];

test('検索：メモ・カテゴリ・金額、全角半角や大文字小文字を気にしない、新しい順', () => {
  assert.deepEqual(searchEntries(list, '1280').map((x) => x.id), ['3', '1']);
  assert.deepEqual(searchEntries(list, '¥1,280').map((x) => x.id), ['3', '1']);
  assert.deepEqual(searchEntries(list, 'ｽｰﾊﾟｰa').map((x) => x.id), ['1']);
  assert.deepEqual(searchEntries(list, '食費 牛乳').map((x) => x.id), ['1']);
  assert.deepEqual(searchEntries(list, '収入').map((x) => x.id), ['4']);
  assert.deepEqual(searchEntries(list, '  '), []);
  assert.deepEqual(searchEntries(list, 'ないもの'), []);
});

test('よく使う：おかしなものは捨てる、同じものは1つ、上限まで', () => {
  const q = cleanQuick([
    { id: 'a', type: 'expense', category: '交通費', amount: 220, memo: '電車' },
    { id: 'a', type: 'expense', category: '交通費', amount: 220 },
    { id: 'b', category: '食費', amount: 0 },
    { id: 'bad id!', category: '食費', amount: 100 },
    { id: 'c', type: 'income', category: '', amount: 100 },
    null,
  ]);
  assert.deepEqual(q, [{ id: 'a', type: 'expense', category: '交通費', amount: 220, memo: '電車' }]);
  assert.ok(sameQuick(q[0], { type: 'expense', category: '交通費', amount: 220, memo: '電車' }));
  assert.ok(!sameQuick(q[0], { type: 'expense', category: '交通費', amount: 220, memo: '' }));
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `q${i}`, category: '食費', amount: i + 1 }));
  assert.equal(cleanQuick(many).length, MAX_QUICK);
  assert.deepEqual(cleanQuick('x'), []);
});

test('目標：残り・割合・月にいくら（期日までの月末の回数で割る）', () => {
  const [g] = cleanGoals([{ id: 'g1', name: '旅行', target: 120000, saved: 30000, due: '2027-03-31' }]);
  const st = goalStatus(g, '2026-12-26');
  assert.equal(st.left, 90000);
  assert.equal(st.ratio, 0.25);
  assert.equal(st.monthsLeft, 4); // 12月・1月・2月・3月の月末
  assert.equal(st.perMonth, 22500);
  assert.equal(goalStatus({ ...g, due: '2027-01-15' }, '2026-12-26').monthsLeft, 1);
  assert.equal(goalStatus({ ...g, due: '2026-12-27' }, '2026-12-26').monthsLeft, 1);
  assert.ok(goalStatus({ ...g, due: '2026-12-01' }, '2026-12-26').overdue);
  const noDue = goalStatus({ ...g, due: '' }, '2026-12-26');
  assert.equal(noDue.perMonth, null);
  const done = goalStatus({ ...g, saved: 130000 }, '2026-12-26');
  assert.ok(done.done); assert.equal(done.left, 0); assert.equal(done.ratio, 1); assert.ok(!done.overdue);
});

test('目標：おかしな値は直すか捨てる', () => {
  const out = cleanGoals([
    { id: 'g1', name: '', target: 1000, saved: -5, due: 'いつか', log: [{ date: '2026-12-01', amount: 100 }, { date: 'x', amount: 1 }, { date: '2026-12-02', amount: 0 }] },
    { id: 'g2', target: 0 },
    { id: 'g1', target: 10 },
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { id: 'g1', name: '目標', target: 1000, saved: 0, due: '', log: [{ date: '2026-12-01', amount: 100 }] });
});

test('バックアップ：よく使う・目標が入ったものも、入っていない古いものも読める', () => {
  const base = { version: 1, entries: [], categories: { expense: ['食費'], income: ['給料'] } };
  const withExtras = validateBackupData({ ...base, quick: [{ id: 'q', category: '食費', amount: 1 }], goals: [{ id: 'g', target: 1 }] });
  assert.equal(withExtras.quick.length, 1);
  assert.equal(withExtras.goals.length, 1);
  const old = validateBackupData(base);
  assert.equal(old.quick, undefined);
  assert.equal(old.goals, undefined);
});

console.log(`\n${n}件の検索・よく使う・目標のテストがすべて通りました`);
