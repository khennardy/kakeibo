// レシートの読み取りとPDFのテスト（ネットにはつながない）
// 実行方法: node tests/receipt-tests.mjs
import assert from 'node:assert/strict';
import { receiptSchema, receiptPrompt, cleanReceipt, receiptEntries, RECEIPT_MODEL } from '../js/receipt.js';
import { buildPdf } from '../js/pdf.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };
const cats = ['食費', '日用品', '交通費', 'その他'];

await test('読み取りの形：カテゴリは自分のカテゴリからだけ選ぶ', () => {
  const sc = receiptSchema(cats);
  assert.deepEqual(sc.properties.items.items.properties.category.enum, cats);
  assert.equal(sc.additionalProperties, false);
  assert.deepEqual(sc.required, ['store', 'date', 'total', 'items']);
  assert.match(receiptPrompt(cats, '2026-12-25'), /食費、日用品、交通費、その他/);
  assert.match(RECEIPT_MODEL, /^claude-/);
});

await test('AIの答えを整える：知らないカテゴリは「その他」、未来の日付や読めない日付は今日、0円は捨てる', () => {
  const r = cleanReceipt({
    store: ' スーパーA ', date: '2027-01-30', total: 1280,
    items: [
      { name: '牛乳', amount: 230, category: '食費' },
      { name: '洗剤', amount: 398, category: '日用品' },
      { name: 'なぞ', amount: 500, category: 'ペット' },
      { name: '袋', amount: 0, category: '日用品' },
      { name: '値引き', amount: -50, category: '食費' },
      { name: '消費税', amount: 202, category: '食費' },
    ],
  }, cats, '2026-12-25');
  assert.equal(r.store, 'スーパーA');
  assert.equal(r.date, '2026-12-25');
  assert.equal(r.dateRead, false);
  assert.equal(r.items.length, 5);
  assert.equal(r.items[2].category, 'その他');
  assert.equal(r.total, 1280);
  const ok = cleanReceipt({ store: '', date: '2026-12-24', total: 0, items: [{ name: 'パン', amount: 180, category: '食費' }] }, cats, '2026-12-25');
  assert.equal(ok.date, '2026-12-24');
  assert.equal(ok.dateRead, true);
  assert.equal(ok.total, 180, '合計が読めなければ品目の合計');
  assert.deepEqual(cleanReceipt(null, cats, '2026-12-25').items, []);
});

await test('記録にする：カテゴリごとに1件（値引きと税もまとめる）、または品目ごと', () => {
  let i = 0;
  const newId = () => `id${++i}`;
  const items = [
    { name: '牛乳', amount: 230, category: '食費' },
    { name: '値引き', amount: -50, category: '食費' },
    { name: '洗剤', amount: 398, category: '日用品' },
  ];
  const byCat = receiptEntries({ store: 'スーパーA', date: '2026-12-24', items }, { newId, now: 1 });
  assert.deepEqual(byCat.map((e) => [e.category, e.amount, e.date, e.type]), [['食費', 180, '2026-12-24', 'expense'], ['日用品', 398, '2026-12-24', 'expense']]);
  assert.match(byCat[0].memo, /^スーパーA 牛乳・値引き$/);
  const byItem = receiptEntries({ store: 'スーパーA', date: '2026-12-24', items }, { byItem: true, newId, now: 1 });
  assert.equal(byItem.length, 2, '品目ごとでは、マイナスの品目は記録しない');
  assert.equal(byItem[1].memo, 'スーパーA 洗剤');
  assert.equal(new Set([...byCat, ...byItem].map((e) => e.id)).size, 4);
});

await test('PDF：ページの画像と目次の位置が正しい', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = buildPdf([{ width: 1190, height: 1684, jpeg }, { width: 1190, height: 1684, jpeg }]);
  const text = new TextDecoder('latin1').decode(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.match(text, /\/Count 2/);
  assert.equal((text.match(/\/Subtype \/Image/g) || []).length, 2);
  // xref の各位置が「n 0 obj」を指している
  const start = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.ok(text.slice(start).startsWith('xref'));
  const offs = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  assert.equal(offs.length, 8);
  offs.forEach((o, k) => assert.ok(text.slice(o).startsWith(`${k + 1} 0 obj`), `obj ${k + 1}`));
});

console.log(`\n${n}件のレシート・PDFのテストがすべて通りました`);
