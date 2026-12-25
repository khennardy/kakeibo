// IndexedDB（iPhoneの中だけに保存。サーバーには送りません）

const DB_NAME = 'kakeibo';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) {
        const s = db.createObjectStore('entries', { keyPath: 'id' });
        s.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const req2p = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export const getAllEntries = () =>
  tx(['entries'], 'readonly', (t) => req2p(t.objectStore('entries').getAll()));

export const putEntry = (entry) =>
  tx(['entries'], 'readwrite', (t) => { t.objectStore('entries').put(entry); });

export const deleteEntry = (id) =>
  tx(['entries'], 'readwrite', (t) => { t.objectStore('entries').delete(id); });

export const getMeta = (key) =>
  tx(['meta'], 'readonly', (t) => req2p(t.objectStore('meta').get(key)));

export const setMeta = (key, value) =>
  tx(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(value, key); });

// バックアップから全部入れ替える（1つの処理で行うので途中で止まっても半端になりません）
export const replaceAll = (entries, categories, budgets = {}, extra = {}) =>
  tx(['entries', 'meta'], 'readwrite', (t) => {
    const s = t.objectStore('entries');
    s.clear();
    for (const e of entries) s.put(e);
    t.objectStore('meta').put(categories, 'categories');
    t.objectStore('meta').put(budgets, 'budgets');
    for (const [k, v] of Object.entries(extra)) if (v !== undefined) t.objectStore('meta').put(v, k);
  });
