// Googleドライブへの自動バックアップ（画面に依存しない部分）
//
// しくみ
// - ログインは Google の「OAuth 2.0 クライアントサイド（implicit）」のリダイレクト方式です。
//   iPhoneのホーム画面アプリではポップアップがうまく戻らないことがあるため、ポップアップは使いません。
// - 権限は drive.file だけです。このアプリが作ったファイルしか見えず、ドライブのほかのファイルには触れません。
// - 受け取るのは1時間で切れるアクセストークンだけです。パスワードやクライアントシークレットは使いません。
// - アップロードするのは、手動バックアップと同じ形式の暗号化済みファイルです。
//
// fetch は引数で受け取ります（テストで偽物のドライブを使うため）。

export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const FOLDER_NAME = '家計簿バックアップ';
export const APP_TAG = 'kakeiboBackup';
// 残すバックアップの数（ここを変えれば日数を変えられます）
export const KEEP_DAILY = 7; // 直近7日分（1日につき、その日の最後の1つ）
export const KEEP_MONTHLY = 12; // さらに、各月の最後の1つを12か月分

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const REVOKE = 'https://oauth2.googleapis.com/revoke';

// トークンが切れた・取り消されたとき
export class DriveAuthError extends Error {
  constructor(message = 'Googleとの接続が切れました') { super(message); this.name = 'DriveAuthError'; }
}

// ---------- ログイン ----------
export function buildAuthUrl({ clientId, redirectUri, state, silent = false, chooseAccount = false }) {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  if (silent) p.set('prompt', 'none');
  else if (chooseAccount) p.set('prompt', 'select_account');
  return `${AUTH_URL}?${p.toString()}`;
}

// Google から戻ってきたときの URL の # 以降を読む。
// OAuth の返事でなければ null、state が合わなければ { error: 'state_mismatch' }。
export function parseAuthResponse(hash, expectedState, now = Date.now()) {
  const h = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  if (!h.has('access_token') && !h.has('error')) return null;
  if (!expectedState || h.get('state') !== expectedState) return { error: 'state_mismatch' };
  if (h.has('error')) return { error: h.get('error') };
  if (!String(h.get('scope') || SCOPE).split(' ').includes(SCOPE)) return { error: 'scope_missing' };
  const seconds = Number(h.get('expires_in')) || 3600;
  // 余裕を見て1分早く切れたことにする
  return { token: h.get('access_token'), expiresAt: now + Math.max(0, seconds - 60) * 1000 };
}

export function newState() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- 1日1回の判定 ----------
// 'none'：何もしない／'upload'：いまのトークンで送る／'reauth'：Googleに戻って新しいトークンをもらう
export function autoBackupAction({ today, configured, connected, enabled, hasKey, online, tokenValid, lastBackupDay, lastTryDay }) {
  if (!configured || !connected || !enabled || !hasKey || !online) return 'none';
  if (lastBackupDay === today) return 'none';
  if (tokenValid) return 'upload';
  // 同じ日に何度も Google へ飛ばない（失敗しても次の日まで待つ）
  if (lastTryDay === today) return 'none';
  return 'reauth';
}

const pad = (n) => String(n).padStart(2, '0');
export function backupFileName(d = new Date()) {
  return `kakeibo-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
}

// バックアップの日付。端末の時刻で付けたファイル名を優先し、なければ作成日時（端末の時刻）を使う
export function backupDay(f) {
  const m = /kakeibo-backup-(\d{4}-\d{2}-\d{2})/.exec((f && f.name) || '');
  if (m) return m[1];
  const d = new Date(f && f.createdTime);
  if (Number.isNaN(d.getTime())) return '0000-00-00';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 残すもの：直近 daily 日分の「その日の最後のバックアップ」と、直近 monthly か月分の「その月の最後のバックアップ」。
// それ以外の「このアプリが作ったバックアップ」だけを消す対象にする（ほかのファイルには触れない）。
export function filesToPrune(files, { daily = KEEP_DAILY, monthly = KEEP_MONTHLY } = {}) {
  const mine = files
    .filter((f) => f && f.appProperties && f.appProperties[APP_TAG] === '1')
    .sort((a, b) => String(b.createdTime).localeCompare(String(a.createdTime)));
  const keep = new Set();
  const days = new Set();
  const months = new Set();
  for (const f of mine) {
    const day = backupDay(f);
    const month = day.slice(0, 7);
    if (!days.has(day) && days.size < daily) { days.add(day); keep.add(f.id); }
    if (!months.has(month) && months.size < monthly) { months.add(month); keep.add(f.id); }
  }
  return mine.filter((f) => !keep.has(f.id));
}

// ---------- ドライブの操作 ----------
const ID_RE = /^[A-Za-z0-9_-]+$/;

async function call(fetchFn, token, url, opts = {}) {
  const res = await fetchFn(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  if (res.status === 401) throw new DriveAuthError();
  if (!res.ok) throw new Error(`Googleドライブでエラーが起きました（${res.status}）`);
  return res;
}

export async function findOrCreateFolder(fetchFn, token, knownId) {
  if (knownId && ID_RE.test(knownId)) {
    const res = await fetchFn(`${API}/${knownId}?fields=id,trashed`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) throw new DriveAuthError();
    if (res.ok) {
      const f = await res.json();
      if (!f.trashed) return f.id;
    }
  }
  const q = `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const list = await (await call(fetchFn, token, `${API}?${new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '10' })}`)).json();
  if (list.files && list.files.length) return list.files[0].id;
  const res = await call(fetchFn, token, `${API}?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  });
  return (await res.json()).id;
}

export async function uploadBackup(fetchFn, token, folderId, name, text) {
  if (!ID_RE.test(folderId)) throw new Error('フォルダが正しくありません');
  const boundary = `kakeibo${newState()}`;
  const meta = { name, parents: [folderId], mimeType: 'application/json', appProperties: { [APP_TAG]: '1' } };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`
    + `--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${boundary}--`;
  const res = await call(fetchFn, token, `${UPLOAD}?uploadType=multipart&fields=id,name,createdTime`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return res.json();
}

export async function listBackups(fetchFn, token, folderId) {
  if (!ID_RE.test(folderId)) throw new Error('フォルダが正しくありません');
  const q = `'${folderId}' in parents and trashed=false and appProperties has { key='${APP_TAG}' and value='1' }`;
  const params = new URLSearchParams({ q, orderBy: 'createdTime desc', pageSize: '100', fields: 'files(id,name,createdTime,size,appProperties)' });
  const data = await (await call(fetchFn, token, `${API}?${params}`)).json();
  return data.files || [];
}

export async function pruneBackups(fetchFn, token, folderId, rule = {}) {
  const old = filesToPrune(await listBackups(fetchFn, token, folderId), rule);
  for (const f of old) {
    if (ID_RE.test(f.id)) await call(fetchFn, token, `${API}/${f.id}`, { method: 'DELETE' });
  }
  return old.length;
}

export async function downloadBackup(fetchFn, token, id) {
  if (!ID_RE.test(id)) throw new Error('ファイルが正しくありません');
  return (await call(fetchFn, token, `${API}/${id}?alt=media`)).text();
}

// 接続を解除するときにトークンを取り消す（失敗しても気にしない）
export async function revokeToken(fetchFn, token) {
  try {
    await fetchFn(`${REVOKE}?${new URLSearchParams({ token })}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  } catch { /* 何もしない */ }
}
