// 暗号化バックアップ（AES-GCM 256bit + PBKDF2-SHA256）
// パスワードから鍵を作り、端末内だけで暗号化・復号します。鍵やパスワードはどこにも保存しません。

const FORMAT = 'kakeibo-backup';
const VERSION = 1;
const ITERATIONS = 600000;

const subtle = () => globalThis.crypto.subtle;

function toB64(bytes) {
  let s = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, arr.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase, salt, iterations) {
  const base = await subtle().importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']
  );
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBackup(data, passphrase) {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('パスワードは8文字以上にしてください');
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain);
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    createdAt: new Date().toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: toB64(salt) },
    cipher: { name: 'AES-GCM', iv: toB64(iv) },
    data: toB64(ct),
  });
}

export async function decryptBackup(text, passphrase) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('バックアップファイルの形式が正しくありません');
  }
  if (!file || file.format !== FORMAT || file.version !== VERSION) {
    throw new Error('この家計簿アプリのバックアップファイルではありません');
  }
  const iterations = Number(file.kdf && file.kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 10000000) {
    throw new Error('バックアップファイルの形式が正しくありません');
  }
  const key = await deriveKey(passphrase, fromB64(file.kdf.salt), iterations);
  let plain;
  try {
    plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromB64(file.cipher.iv) }, key, fromB64(file.data)
    );
  } catch {
    throw new Error('パスワードが違うか、ファイルが壊れています');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------- 自動バックアップ用 ----------
// パスワードから「取り出せない鍵」を作ります。パスワード自体はどこにも保存しません。
// この鍵はこのアプリの中でだけ暗号化に使え、外へ書き出すことはできません。
export async function createBackupKey(passphrase) {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('パスワードは8文字以上にしてください');
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  return { key, salt: toB64(salt), iterations: ITERATIONS };
}

// 手動バックアップと同じ形式のファイルを、保存してある鍵で作る（戻すときは同じパスワードで開けます）
export async function encryptBackupWithKey(data, keyInfo) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(data));
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, keyInfo.key, plain);
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    createdAt: new Date().toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: keyInfo.iterations, salt: keyInfo.salt },
    cipher: { name: 'AES-GCM', iv: toB64(iv) },
    data: toB64(ct),
  });
}
