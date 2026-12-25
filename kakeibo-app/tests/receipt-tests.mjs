// レシートの読み取りとPDFのテスト（ネットにはつながない）
// 実行方法: node tests/receipt-tests.mjs
import assert from 'node:assert/strict';
import { receiptSchema, receiptPrompt, cleanReceipt, receiptEntries, RECEIPT_MODEL, GEMINI_MODEL, geminiSchema, readReceipt, PROVIDERS, ReceiptError } from '../js/receipt.js';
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

await test('Gemini：決まった形で頼み、答えを整える。キーの間違いや混雑はわかる言葉に', async () => {
  const sc = geminiSchema(cats);
  assert.deepEqual(sc.properties.items.items.properties.category.enum, cats);
  assert.match(GEMINI_MODEL, /^gemini-/);
  assert.ok(PROVIDERS.gemini.keyRe.test(`AIza${'a'.repeat(35)}`));
  assert.ok(!PROVIDERS.gemini.keyRe.test('sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx'));
  const seen = [];
  const answer = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ store: 'A', date: '2026-12-20', total: 500, items: [{ name: 'パン', amount: 500, category: '食費' }] }) }] } }] };
  const fetchFn = async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify(answer), { status: 200 }); };
  const r = await readReceipt({ provider: 'gemini', apiKey: 'AIzaKEY', imageBase64: 'QUJD', categories: cats, today: '2026-12-25', fetchFn });
  assert.equal(r.items[0].amount, 500);
  assert.equal(r.date, '2026-12-20');
  assert.match(seen[0].url, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-[^:]+:generateContent$/);
  assert.equal(seen[0].init.headers['x-goog-api-key'], 'AIzaKEY');
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.contents[0].parts[0].inline_data.data, 'QUJD');
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  const fail = (status, text) => async () => new Response(text, { status });
  await assert.rejects(readReceipt({ provider: 'gemini', apiKey: 'x', imageBase64: '', categories: cats, today: '2026-12-25', fetchFn: fail(400, '{"error":{"message":"API key not valid","details":[{"reason":"API_KEY_INVALID"}]}}') }), (e) => e instanceof ReceiptError && /APIキーが正しくない/.test(e.message));
  await assert.rejects(readReceipt({ provider: 'gemini', apiKey: 'x', imageBase64: '', categories: cats, today: '2026-12-25', fetchFn: fail(429, '{}') }), /少し待って/);
  // 形の指定を断られたら、指定なしで送り直す
  let n2 = 0;
  const schemaFail = async (url, init) => { n2++; return JSON.parse(init.body).generationConfig.responseSchema ? new Response('{"error":{"message":"Invalid responseSchema"}}', { status: 400 }) : new Response(JSON.stringify(answer), { status: 200 }); };
  const r2 = await readReceipt({ provider: 'gemini', apiKey: 'x', imageBase64: '', categories: cats, today: '2026-12-25', fetchFn: schemaFail });
  assert.equal(n2, 2);
  assert.equal(r2.store, 'A');
  // 安全のために止められたとき
  const blocked = async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] }), { status: 200 });
  await assert.rejects(readReceipt({ provider: 'gemini', apiKey: 'x', imageBase64: '', categories: cats, today: '2026-12-25', fetchFn: blocked }), /読み取れません/);
});

console.log(`\n${n}件のレシート・PDFのテストがすべて通りました`);
