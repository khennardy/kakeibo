// Googleドライブ自動バックアップのテスト（本物のGoogleにはつなぎません）
// 実行方法: node tests/drive-tests.mjs
import assert from 'node:assert/strict';
import {
  buildAuthUrl, parseAuthResponse, autoBackupAction, backupFileName, filesToPrune, backupDay, KEEP_DAILY, KEEP_MONTHLY,
  findOrCreateFolder, uploadBackup, listBackups, pruneBackups, downloadBackup, DriveAuthError,
  SCOPE, FOLDER_NAME, APP_TAG,
} from '../js/drive.js';
import { createBackupKey, encryptBackupWithKey, decryptBackup } from '../js/crypto.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

const base = {
  today: '2026-12-25', configured: true, connected: true, enabled: true, hasKey: true,
  online: true, tokenValid: false, lastBackupDay: '2026-12-24', lastTryDay: null,
};

await test('1日1回：その日まだなら、トークンが生きていれば送る', () => {
  assert.equal(autoBackupAction({ ...base, tokenValid: true }), 'upload');
});

await test('1日1回：トークンが切れていればGoogleに戻ってもらう', () => {
  assert.equal(autoBackupAction(base), 'reauth');
});

await test('1日1回：今日すでに保存していたら何もしない', () => {
  assert.equal(autoBackupAction({ ...base, lastBackupDay: '2026-12-25', tokenValid: true }), 'none');
  assert.equal(autoBackupAction({ ...base, lastBackupDay: '2026-12-25' }), 'none');
});

await test('1日1回：今日すでにGoogleに戻って失敗していたら、明日まで待つ', () => {
  assert.equal(autoBackupAction({ ...base, lastTryDay: '2026-12-25' }), 'none');
  assert.equal(autoBackupAction({ ...base, lastTryDay: '2026-12-25', tokenValid: true }), 'upload', 'トークンがあれば送れる');
  assert.equal(autoBackupAction({ ...base, lastTryDay: '2026-12-24' }), 'reauth');
});

await test('1日1回：準備ができていないときは何もしない', () => {
  for (const k of ['configured', 'connected', 'enabled', 'hasKey', 'online']) {
    assert.equal(autoBackupAction({ ...base, tokenValid: true, [k]: false }), 'none', k);
  }
});

await test('1日1回：初めての日（まだ一度も保存していない）', () => {
  assert.equal(autoBackupAction({ ...base, lastBackupDay: null, tokenValid: true }), 'upload');
});

await test('ログインURL：drive.file だけ、トークン方式、静かに戻るときは prompt=none', () => {
  const u = new URL(buildAuthUrl({ clientId: 'abc.apps.googleusercontent.com', redirectUri: 'https://me.github.io/kakeibo/', state: 's1', silent: true }));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('scope'), SCOPE);
  assert.equal(u.searchParams.get('response_type'), 'token');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://me.github.io/kakeibo/');
  assert.equal(u.searchParams.get('prompt'), 'none');
  assert.equal(u.searchParams.get('state'), 's1');
  const v = new URL(buildAuthUrl({ clientId: 'x', redirectUri: 'https://me.github.io/kakeibo/', state: 's2', chooseAccount: true }));
  assert.equal(v.searchParams.get('prompt'), 'select_account');
});

await test('Googleからの戻り：トークンを受け取る／stateが違えば受け取らない', () => {
  const now = 1_000_000;
  const ok = parseAuthResponse(`#state=s1&access_token=tok&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(SCOPE)}`, 's1', now);
  assert.equal(ok.token, 'tok');
  assert.equal(ok.expiresAt, now + 3539 * 1000);
  assert.deepEqual(parseAuthResponse('#state=evil&access_token=tok', 's1'), { error: 'state_mismatch' });
  assert.deepEqual(parseAuthResponse('#state=s1&access_token=tok', null), { error: 'state_mismatch' });
  assert.deepEqual(parseAuthResponse('#state=s1&error=interaction_required', 's1'), { error: 'interaction_required' });
  assert.deepEqual(parseAuthResponse('#state=s1&access_token=t&scope=email', 's1'), { error: 'scope_missing' });
  assert.equal(parseAuthResponse('', 's1'), null);
  assert.equal(parseAuthResponse('#history', 's1'), null);
});

await test('ファイル名は日時入り', () => {
  assert.equal(backupFileName(new Date(2026, 11, 5, 7, 3)), 'kakeibo-backup-2026-12-05-0703.json');
});

await test('残すのは直近7日分（1日1つ）と、各月の最後の1つを12か月分', () => {
  // 2025-01-01 から 2026-12-25 まで毎日1つ、12月25日だけ3つ（手動で2回）
  const files = [];
  const start = new Date(2025, 0, 1);
  for (let d = new Date(start); d <= new Date(2026, 11, 25); d.setDate(d.getDate() + 1)) {
    const times = d.getMonth() === 11 && d.getDate() === 25 && d.getFullYear() === 2026 ? [9, 12, 21] : [8];
    for (const hr of times) {
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hr, 0);
      files.push({ id: `f${files.length}`, name: backupFileName(t), createdTime: t.toISOString(), appProperties: { [APP_TAG]: '1' } });
    }
  }
  const other = { id: 'x1', name: 'メモ', createdTime: '2020-01-01T00:00:00Z' };
  const del = filesToPrune([...files, other]);
  const delIds = new Set(del.map((f) => f.id));
  const kept = files.filter((f) => !delIds.has(f.id));
  const keptDays = kept.map((f) => backupDay(f)).sort();
  assert.ok(!delIds.has('x1'), 'このアプリのファイル以外は消さない');
  // 直近7日：12/19〜12/25（25日は最後の21時のものだけ）
  for (const day of ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']) {
    assert.equal(keptDays.filter((x) => x === day).length, 1, day);
  }
  assert.ok(kept.some((f) => f.name.endsWith('2026-12-25-2100.json')), 'その日の最後のものを残す');
  // 各月の最後：2026-01〜2026-11 の月末（12月は25日分が月の最後）
  for (const m of ['2026-01-31', '2026-02-28', '2026-06-30', '2026-11-30']) assert.ok(keptDays.includes(m), m);
  assert.ok(!keptDays.some((x) => x.startsWith('2025-')), '13か月以上前は消す');
  assert.equal(kept.length, 7 + 11, '7日分＋前の11か月の月末');
  assert.ok(KEEP_DAILY === 7 && KEEP_MONTHLY === 12);
});

await test('残す数は変えられる', () => {
  const files = Array.from({ length: 10 }, (_, i) => {
    const t = new Date(2026, 11, i + 1, 8);
    return { id: `f${i}`, name: backupFileName(t), createdTime: t.toISOString(), appProperties: { [APP_TAG]: '1' } };
  });
  assert.equal(filesToPrune(files, { daily: 3, monthly: 0 }).length, 7);
  assert.equal(filesToPrune(files, { daily: 30, monthly: 12 }).length, 0);
});

// ---------- 偽物のドライブ ----------
function fakeDrive({ expired = false } = {}) {
  const files = new Map();
  let seq = 0;
  const calls = [];
  const res = (status, body, text) => ({
    status, ok: status >= 200 && status < 300,
    json: async () => body, text: async () => text ?? JSON.stringify(body),
  });
  async function fetchFn(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method || 'GET';
    calls.push(`${method} ${u.pathname}`);
    assert.equal(opts.headers.Authorization, 'Bearer TOKEN');
    if (expired) return res(401, { error: 'expired' });
    const idMatch = u.pathname.match(/\/drive\/v3\/files\/([^/]+)$/);
    if (u.pathname === '/drive/v3/files' && method === 'GET') {
      const q = u.searchParams.get('q');
      let list = [...files.values()].filter((f) => !f.trashed);
      if (q.includes("mimeType='application/vnd.google-apps.folder'")) list = list.filter((f) => f.mimeType === 'application/vnd.google-apps.folder' && f.name === FOLDER_NAME);
      else {
        const parent = q.match(/'([^']+)' in parents/)[1];
        list = list.filter((f) => f.parents && f.parents.includes(parent) && f.appProperties && f.appProperties[APP_TAG] === '1');
        list.sort((a, b) => b.createdTime.localeCompare(a.createdTime));
      }
      return res(200, { files: list.map(({ content, ...m }) => m) });
    }
    if (u.pathname === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(opts.body);
      const id = `id${++seq}`;
      files.set(id, { id, ...meta, createdTime: new Date(2026, 0, 1, 0, 0, seq).toISOString() });
      return res(200, { id });
    }
    if (u.pathname === '/upload/drive/v3/files' && method === 'POST') {
      const boundary = opts.headers['Content-Type'].split('boundary=')[1];
      const parts = opts.body.split(`--${boundary}`);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1].trim());
      const content = parts[2].split('\r\n\r\n')[1].replace(/\r\n$/, '');
      const id = `id${++seq}`;
      files.set(id, { id, ...meta, content, createdTime: new Date(2026, 0, 1, 0, 0, seq).toISOString() });
      return res(200, { id, name: meta.name });
    }
    if (idMatch && method === 'GET') {
      const f = files.get(idMatch[1]);
      if (!f) return res(404, {});
      if (u.searchParams.get('alt') === 'media') return res(200, null, f.content);
      return res(200, { id: f.id, trashed: Boolean(f.trashed) });
    }
    if (idMatch && method === 'DELETE') {
      files.delete(idMatch[1]);
      return res(204, {});
    }
    return res(400, {});
  }
  return { fetchFn, files, calls };
}

await test('フォルダはなければ作り、2回目からは同じものを使う', async () => {
  const d = fakeDrive();
  const id1 = await findOrCreateFolder(d.fetchFn, 'TOKEN', null);
  const id2 = await findOrCreateFolder(d.fetchFn, 'TOKEN', id1);
  const id3 = await findOrCreateFolder(d.fetchFn, 'TOKEN', null);
  assert.equal(id1, id2);
  assert.equal(id1, id3, '名前で探して見つける');
  assert.equal([...d.files.values()].filter((f) => f.mimeType === 'application/vnd.google-apps.folder').length, 1);
});

await test('暗号化して送り、ドライブから取り出して同じパスワードで戻せる', async () => {
  const d = fakeDrive();
  const keyInfo = await createBackupKey('my long password');
  const data = { entries: [{ id: 'a', type: 'expense', amount: 1200, date: '2026-12-01', category: '食費', memo: 'スーパー' }], categories: { expense: ['食費'], income: ['給料'] }, budgets: { 食費: 40000 } };
  const text = await encryptBackupWithKey(data, keyInfo);
  assert.ok(!text.includes('スーパー'), '送る前に暗号化されている');
  const folder = await findOrCreateFolder(d.fetchFn, 'TOKEN', null);
  await uploadBackup(d.fetchFn, 'TOKEN', folder, 'kakeibo-backup-test.json', text);
  const list = await listBackups(d.fetchFn, 'TOKEN', folder);
  assert.equal(list.length, 1);
  const back = await downloadBackup(d.fetchFn, 'TOKEN', list[0].id);
  assert.deepEqual(await decryptBackup(back, 'my long password'), data);
  await assert.rejects(decryptBackup(back, 'wrong password!'), /パスワードが違う/);
});

await test('同じ鍵で何回作っても、毎回ちがう暗号文になる', async () => {
  const keyInfo = await createBackupKey('my long password');
  const a = JSON.parse(await encryptBackupWithKey({ entries: [] }, keyInfo));
  const b = JSON.parse(await encryptBackupWithKey({ entries: [] }, keyInfo));
  assert.notEqual(a.cipher.iv, b.cipher.iv);
  assert.equal(a.kdf.salt, b.kdf.salt);
  await assert.rejects(createBackupKey('short'), /8文字以上/);
});

await test('ドライブ上でも、ルールどおりに古いものだけ消える（ほかのファイルは消さない）', async () => {
  const d = fakeDrive();
  const folder = await findOrCreateFolder(d.fetchFn, 'TOKEN', null);
  d.files.set('mine-not-backup', { id: 'mine-not-backup', name: 'メモ', parents: [folder], createdTime: '2000-01-01T00:00:00Z' });
  for (let i = 0; i < 10; i++) await uploadBackup(d.fetchFn, 'TOKEN', folder, backupFileName(new Date(2026, 11, i + 1, 8)), '{}');
  const removed = await pruneBackups(d.fetchFn, 'TOKEN', folder);
  assert.equal(removed, 3);
  const left = await listBackups(d.fetchFn, 'TOKEN', folder);
  assert.equal(left.length, 7);
  assert.ok(!left.some((f) => /2026-12-0[123]-/.test(f.name)), 'いちばん古い3日分が消えた');
  assert.ok(d.files.has('mine-not-backup'));
  assert.ok(d.files.has(folder));
});

await test('トークンが切れていたら DriveAuthError（アプリは「つなぎ直す」を出す）', async () => {
  const d = fakeDrive({ expired: true });
  await assert.rejects(findOrCreateFolder(d.fetchFn, 'TOKEN', null), DriveAuthError);
  await assert.rejects(uploadBackup(d.fetchFn, 'TOKEN', 'folder1', 'x.json', '{}'), DriveAuthError);
});

await test('おかしなIDではドライブを呼ばない', async () => {
  const d = fakeDrive();
  await assert.rejects(listBackups(d.fetchFn, 'TOKEN', "x' or name contains '"), /正しくありません/);
  await assert.rejects(downloadBackup(d.fetchFn, 'TOKEN', '../etc'), /正しくありません/);
  assert.equal(d.calls.length, 0);
});

console.log(`\n${n}件のドライブのテストがすべて通りました`);
