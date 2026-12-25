// レシートの写真をAIで読み取る（自分のAPIキーを使う：Anthropic Claude か Google Gemini）
// 写真は選んだ会社のAPIにだけ送ります。キーはこのiPhoneの中だけに保存します。

export const RECEIPT_MODEL = 'claude-opus-5-6';
export const GEMINI_MODEL = 'gemini-3.8-flash';
export const PROVIDERS = {
  anthropic: { label: 'Anthropic（Claude）', company: 'Anthropic', keyHint: 'sk-ant-…', keyRe: /^sk-ant-[A-Za-z0-9_-]{20,}$/, keyName: 'Anthropic APIキー（sk-ant- で始まるもの）' },
  gemini: { label: 'Google Gemini', company: 'Google', keyHint: 'AIza…', keyRe: /^AIza[0-9A-Za-z_-]{30,}$/, keyName: 'Google AI StudioのAPIキー（AIza で始まるもの）' },
};
const MAX_EDGE = 1568; // 画像の長い辺（これより大きいと送るのに時間がかかるだけ）

// 読み取り結果の形（構造化出力のJSONスキーマ）
export function receiptSchema(categories) {
  return {
    type: 'object',
    properties: {
      store: { type: 'string', description: '店名。読めなければ空' },
      date: { type: 'string', description: 'レシートの日付 YYYY-MM-DD。読めなければ空' },
      total: { type: 'integer', description: '支払った合計（円）' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            amount: { type: 'integer', description: '税込みの金額（円）。値引きはマイナス' },
            category: { type: 'string', enum: categories },
          },
          required: ['name', 'amount', 'category'],
          additionalProperties: false,
        },
      },
    },
    required: ['store', 'date', 'total', 'items'],
    additionalProperties: false,
  };
}

export function receiptPrompt(categories, today) {
  return [
    'これは日本のお店のレシートの写真です。内容を読み取ってください。',
    '- 金額はすべて円の整数です。',
    '- items には買った品目を入れます。値引きはマイナスの金額の品目にします。',
    '- 税が別に書かれているときは「消費税」という品目にして、いちばん金額の大きい品目と同じカテゴリにします。items の合計が total と同じになるようにしてください。',
    `- category は次の中から、いちばん近いものを選びます：${categories.join('、')}`,
    `- 日付が読めないときは date を空にします（参考：今日は ${today}）。`,
    '- レシートでない写真や、読めないときは items を空にして total を 0 にします。',
  ].join('\n');
}

// 返ってきた内容を整える（AIの答えは信用しすぎない）
export function cleanReceipt(raw, categories, today) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fallback = categories.includes('その他') ? 'その他' : categories[0];
  const items = (Array.isArray(r.items) ? r.items : [])
    .map((it) => ({
      name: typeof it?.name === 'string' ? it.name.trim().slice(0, 60) : '',
      amount: Number.isSafeInteger(it?.amount) ? it.amount : Math.round(Number(it?.amount) || 0),
      category: categories.includes(it?.category) ? it.category : fallback,
    }))
    .filter((it) => it.amount !== 0)
    .slice(0, 100);
  const date = typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.date <= today ? r.date : today;
  return {
    store: typeof r.store === 'string' ? r.store.trim().slice(0, 40) : '',
    date,
    dateRead: date === r.date,
    total: Number.isSafeInteger(r.total) && r.total > 0 ? r.total : items.reduce((a, it) => a + it.amount, 0),
    items,
  };
}

// 確認した品目を、記録にする（カテゴリごとに1件、または品目ごとに1件）
export function receiptEntries({ store, date, items }, { byItem = false, now = Date.now(), newId }) {
  const memo = (extra) => [store, extra].filter(Boolean).join(' ').slice(0, 200);
  const base = (category, amount, m) => ({ id: newId(), type: 'expense', amount, date, category, memo: m, createdAt: now, updatedAt: now });
  if (byItem) return items.filter((it) => it.amount > 0).map((it) => base(it.category, it.amount, memo(it.name)));
  const by = new Map();
  for (const it of items) {
    const g = by.get(it.category) || { amount: 0, names: [] };
    g.amount += it.amount;
    if (it.name) g.names.push(it.name);
    by.set(it.category, g);
  }
  return [...by.entries()].filter(([, g]) => g.amount > 0)
    .map(([category, g]) => base(category, g.amount, memo(g.names.slice(0, 4).join('・') + (g.names.length > 4 ? ' ほか' : ''))));
}

// 写真を小さくしてJPEGのbase64にする
export async function imageToBase64(file) {
  const bmp = await window.createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  if (bmp.close) bmp.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return url.slice(url.indexOf(',') + 1);
}

export class ReceiptError extends Error {}

// Geminiの構造化出力の形（OpenAPIの書き方）
export function geminiSchema(categories) {
  return {
    type: 'OBJECT',
    properties: {
      store: { type: 'STRING' },
      date: { type: 'STRING' },
      total: { type: 'INTEGER' },
      items: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: { name: { type: 'STRING' }, amount: { type: 'INTEGER' }, category: { type: 'STRING', enum: categories } },
          required: ['name', 'amount', 'category'],
        },
      },
    },
    required: ['store', 'date', 'total', 'items'],
  };
}

// Geminiに読み取ってもらう（generateContent をそのまま呼ぶ）
async function readWithGemini({ apiKey, imageBase64, categories, today, fetchFn = fetch }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const prompt = `${receiptPrompt(categories, today)}\n- 答えは JSON だけにします：{"store": 店名, "date": "YYYY-MM-DD", "total": 合計, "items": [{"name": 品目, "amount": 金額, "category": カテゴリ}]}`;
  const body = (withSchema) => JSON.stringify({
    contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }, { text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', ...(withSchema ? { responseSchema: geminiSchema(categories) } : {}) },
  });
  const send = (withSchema) => fetchFn(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: body(withSchema),
  });
  let res;
  try {
    res = await send(true);
    // 形の指定を受け付けないモデルのときは、指定なしでもう一度
    if (res.status === 400) {
      const t = await res.clone().text();
      if (/schema|responseSchema|enum/i.test(t) && !/API_KEY|api key/i.test(t)) res = await send(false);
    }
  } catch {
    throw new ReceiptError('読み取れませんでした。インターネットにつながっているか確かめてください');
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    if (res.status === 400 && /API_KEY|api key/i.test(t)) throw new ReceiptError('APIキーが正しくないようです。設定で確かめてください');
    if (res.status === 401 || res.status === 403) throw new ReceiptError('このAPIキーでは使えないようです（キーの権限や、Gemini APIが使える設定か確かめてください）');
    if (res.status === 404) throw new ReceiptError(`このモデル（${GEMINI_MODEL}）が使えないようです`);
    if (res.status === 429) throw new ReceiptError('混み合っているか、無料枠や使える量を超えました。少し待ってからもう一度どうぞ');
    throw new ReceiptError(`読み取れませんでした（エラー ${res.status}）`);
  }
  const data = await res.json().catch(() => null);
  if (data?.promptFeedback?.blockReason) throw new ReceiptError('この写真は読み取れませんでした');
  const cand = data?.candidates?.[0];
  if (!cand || (cand.finishReason && !['STOP', 'MAX_TOKENS'].includes(cand.finishReason))) throw new ReceiptError('この写真は読み取れませんでした');
  const textOut = (cand.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim()
    .replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  try {
    return cleanReceipt(JSON.parse(textOut), categories, today);
  } catch {
    throw new ReceiptError('読み取れませんでした。もう一度撮ってみてください');
  }
}

// 選んだAIで読み取る
export async function readReceipt({ provider = 'anthropic', ...args }) {
  if (provider === 'gemini') return readWithGemini(args);
  return readWithClaude(args);
}

// Claudeに読み取ってもらう。SDKは大きいので、使うときだけ読み込む
async function readWithClaude({ apiKey, imageBase64, categories, today }) {
  const { Anthropic } = await import('./vendor/anthropic-sdk.js');
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 120000 });
  const send = () => client.beta.messages.create({
    model: RECEIPT_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: receiptSchema(categories) } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: receiptPrompt(categories, today) },
      ],
    }],
  });
  let res;
  try {
    res = await send();
    // 形が合わなかったときは、1回だけ送り直す
    if (res.stop_reason === 'schema_enforcement_failed') res = await send();
  } catch (e) {
    const status = e && e.status;
    if (status === 401) throw new ReceiptError('APIキーが正しくないようです。設定で確かめてください');
    if (status === 403) throw new ReceiptError('このAPIキーでは使えないようです（権限か残高を確かめてください）');
    if (status === 429) throw new ReceiptError('混み合っているか、使える量を超えました。少し待ってからもう一度どうぞ');
    if (status === 400 && /credit|balance/i.test(String(e.message))) throw new ReceiptError('APIの残高が足りないようです');
    if (status) throw new ReceiptError(`読み取れませんでした（エラー ${status}）`);
    throw new ReceiptError('読み取れませんでした。インターネットにつながっているか確かめてください');
  }
  if (res.stop_reason === 'refusal') throw new ReceiptError('この写真は読み取れませんでした');
  if (res.stop_reason !== 'end_turn') throw new ReceiptError('読み取れませんでした。もう一度撮ってみてください');
  const textOut = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return cleanReceipt(JSON.parse(textOut), categories, today);
  } catch {
    throw new ReceiptError('読み取れませんでした。もう一度撮ってみてください');
  }
}
