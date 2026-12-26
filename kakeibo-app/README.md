# 家計簿（自分用PWA）

iPhoneのホーム画面に追加して使う、自分用の家計簿Webアプリです。

- はじめの設定：名前、手取りの月収、年齢、家賃、ほかの固定費を聞きます（どれも空欄で進めます。設定 →「設定し直す」でいつでも変えられ、記録は消えません）
- 固定費の自動記録：家賃などを毎月決まった日に自動で記録します（アプリを開いたとき。同じ月に2回は記録しません。31日にすると短い月は月末）
- 予算の提案：手取りから固定費を引き、20%を貯金の目安として残して、残りを食費などに分けます（金額は直せます）
- ホーム：今月の残り・収入・支出と、収入のうち使った割合（今月の収入をまだ記録していないときは、手取りの月収を「収入（見込み）」として使います）
- 支出・収入の入力（金額・日付・カテゴリ・メモ）。カテゴリはアイコンと色つき
- 予算：カテゴリごとに毎月の上限を決めて、残り額・使った割合・1日あたりの目安を輪グラフとバーで表示。80%で注意、超えるとオーバーの色になります
- 3つのお金：毎月の収入を「固定費（手が出せないお金：家賃・光熱費・スマホ・サブスクなど）」「目標予算（おさえるお金：食費・交際費など。超えないようにする上限）」「貯金（残すお金）」に分けて、ホームと予算の画面に棒グラフで出します。目標予算を超えると、その分だけ貯金が減って見えます
- 固定費は予算の画面の「固定費」で、足す・金額や日を直す・解約したら消す・目標予算に移す、ができます。目標予算の編集画面の「固定費へ」で、カテゴリを固定費に移すこともできます。「1日あたり」は目標予算の残りだけで計算します
- 使い始めた月：はじめの設定をした日（またはいちばん古い記録の日）が2日以降なら、その月の目標予算は残りの日数の分になります。次の月からは1か月分です
- 履歴：月ごとの記録と合計。上の検索で、メモ・お店・カテゴリ・金額からすべての月の記録を探せます
- 記録の行：左にスワイプすると「削除」、長押しで「直す・よく使うに入れる・削除する」。削除はいつも確かめてから
- よく使う：記録を長押しして「よく使うに入れる」と、記録の画面の上に出ます。タップで今日の記録になり（すぐ取り消せます）、長押しで外せます（12個まで）
- 貯金の目標：予算の画面で、名前・目標の金額・いつまでに、を入れると、あといくら・月にいくら貯めればよいか（期日までの月末の回数で割ります）を出します。「入れた」「引き出した」で貯まった額を更新します（支出の記録にはなりません）。ホームにも2つまで出ます
- 集計：カテゴリ別のドーナツグラフ、日ごとの支出、半年の推移
- 月ごとの書き出し：集計タブの「CSVで書き出す」（明細と集計を1つのファイルに。Excelで開けます）と「PDFにする」（アプリの中でPDFを作り、共有の画面から保存）
- レシートの読み取り（AI・任意）：設定で使うAI（Anthropic Claude か Google Gemini）を選び、自分のAPIキーを入れると、記録の画面に「レシート」ボタンが出ます。撮った写真を Claude（claude-opus-5-6）または Gemini（gemini-3.8-flash）が読み取り、品目・金額・カテゴリ・日付を出すので、確かめてから記録します。写真は読み取りのために選んだ会社に送られます（Geminiの無料枠では、送った内容がGoogleのサービス改善に使われることがあります）（このモデルはAnthropic側で30日間データが保持される設定のアカウントで使えます）。キーは端末の中だけに保存し、バックアップには入れません。SDKは js/vendor/anthropic-sdk.js（Apache-2.0、ライセンスは同じフォルダ）で、レシートを読むときだけ読み込みます
- カテゴリの追加・並べ替え・削除
- パスワードで暗号化したバックアップの書き出しと読み込み（予算も含みます）
- Googleドライブへの毎日の自動バックアップ（その日はじめて開いたとき。下の5章）
- ダークモード対応、オフラインでも動きます

見た目のルールは `STYLE.md`（スタイルガイド「静かなインク」）にまとめています。

## データの安全について

- 記録は **iPhoneの中（IndexedDB）だけ** に保存します。サーバーやGitHubには送りません。
- 名前・月収・年齢・固定費も、記録と同じくiPhoneの中だけに保存し、バックアップ（ファイル・Googleドライブ）には暗号化して入れます。コードには入りません。
- アプリ内の設定（CSP）で、外部への通信はGoogleドライブ（自分でつないだときだけ）以外できないようにしています。
- バックアップは AES-GCM（256bit）で暗号化し、鍵はパスワードから PBKDF2（SHA-256、60万回）で作ります。パスワードを知らない人は中身を読めません。
- パスワードはどこにも保存しません。**忘れると誰にも戻せない** ので、パスワード管理アプリなどに控えてください。
- リポジトリにはアプリのコードだけを入れます。バックアップファイルは `.gitignore` で除外しています。

## 1. GitHubに公開する（GitHub Pages）

無料プランの GitHub Pages は **公開リポジトリ** で使います。公開されるのはコードだけで、家計簿のデータは入りません。

1. https://github.com にログインし、右上の「＋」→「New repository」を押します。
2. Repository name に `kakeibo` と入れ、「Public」を選んで「Create repository」を押します。
3. 次の画面の「uploading an existing file」を押します。
4. zipを展開した `kakeibo-app` フォルダの **中身**（`index.html`、`js` フォルダ、`icons` フォルダなど全部）をパソコンのブラウザにドラッグし、「Commit changes」を押します。
5. リポジトリの「Settings」→ 左の「Pages」を開きます。
6. 「Build and deployment」の Source を「Deploy from a branch」、Branch を `main` と `/ (root)` にして「Save」を押します。
7. 1〜2分待つと、同じページに `https://ユーザー名.github.io/kakeibo/` というURLが出ます。

## 2. iPhoneのホーム画面に追加する

1. iPhoneの **Safari** で、上のURLを開きます。
2. 下の共有ボタン（四角から矢印）を押し、「ホーム画面に追加」を選びます。
3. 「Webアプリとして開く」がある場合はオンのままにして、「追加」を押します。
4. ホーム画面の「家計簿」アイコンから開いて使います。

注意：Safariのタブで開いたときのデータと、ホーム画面のアプリのデータは別々です。入力はホーム画面のアプリから行ってください。

## 3. バックアップ

ホーム画面のアプリを削除すると、中の記録も消えます。ふだんのバックアップは、5章のGoogleドライブの自動バックアップを使ってください。

ファイルへの書き出しは予備です。Googleドライブを使わないときや、機種変更のときに使えます。

- **書き出す：** 設定 →「ファイルに書き出す」→ パスワードを2回入力 → 共有メニューで保存先を選ぶ。
- **戻す：** 設定 →「ファイルから戻す」→ 保存したファイルを選ぶ → パスワードを入力 → 確認して置き換え。

最後のバックアップ（ドライブかファイルの新しいほう）から14日以上あくと、入力画面にお知らせが出ます。Googleドライブの毎日のバックアップが動いていれば、お知らせは出ません。

## 5. Daily backup to Google Drive (Googleドライブへの毎日の自動バックアップ)

Once a day, the first time you open the app, it encrypts a backup and saves it to a folder called 「家計簿バックアップ」 in your Google Drive. It keeps the last backup of each of the most recent 7 days, plus the last backup of each month for 12 months (at most 18 files), and deletes older ones. You can change these numbers with `KEEP_DAILY` and `KEEP_MONTHLY` at the top of `js/drive.js`.

### How it works, and its limits

- **Not in the background:** iPhone doesn't let home-screen web apps run while they're closed, so the backup happens when you open the app. Open it once a day and you get one backup a day.
- **Encrypted before upload:** the file is the same format as the manual backup (AES-256). Google can't read it, and you need your backup password to restore it.
- **The app only sees its own files:** it asks for the `drive.file` permission only, so it can see and delete only the files it created, not the rest of your Drive.
- **Sign-in:** the app uses Google's redirect sign-in (no pop-up), because pop-ups often fail to come back to an iPhone home-screen app. Google gives the app a token that lasts 1 hour, so on most days the app briefly shows a Google page on first open and comes straight back. If Google wants you to sign in again, the app doesn't force it. It shows 「つなぎ直す」 (reconnect) on the home screen instead.
- **Password:** you type it once when you connect. The password itself is not saved. The app saves a locked key on the phone that it can use to encrypt, but nobody can copy it out. Anyone who can open the app on your unlocked phone can already see your records, so this adds little risk, and the files on Drive stay unreadable without the password. If you forget the password, the Drive backups can't be opened. 「接続を解除」 (disconnect) deletes the key from the phone.
- **Empty data is never uploaded:** with 0 records (for example on a new phone), nothing is uploaded, so an empty backup never becomes the newest one.

### Setup (about 10 minutes, once)

Do this before you upload the app to GitHub. Your GitHub Pages address will be `https://YOUR-GITHUB-NAME.github.io/kakeibo/`.

1. Open https://console.cloud.google.com and sign in with the Google account whose Drive you want to use.
2. Create a project (top bar → project picker → **New project**), for example named `kakeibo`.
3. **APIs & Services → Library**, search for **Google Drive API**, and press **Enable**.
4. Open **Google Auth Platform** (on older screens: **APIs & Services → OAuth consent screen**) and press **Get started**:
   - App name: `家計簿`. User support email: your address.
   - Audience: **External**. Contact email: your address. Agree and **Create**.
5. **Audience → Test users → Add users**, and add your own Gmail address. Leave the publishing status as **Testing**.
6. **Data access → Add or remove scopes**, tick `.../auth/drive.file`, and save.
7. **Clients → Create client**:
   - Application type: **Web application**. Name: `kakeibo web`.
   - **Authorized JavaScript origins:** `https://YOUR-GITHUB-NAME.github.io`
   - **Authorized redirect URIs:** `https://YOUR-GITHUB-NAME.github.io/kakeibo/` (exactly like this, with `/kakeibo/` and the slash at the end)
   - Press **Create** and copy the **Client ID** (it ends with `.apps.googleusercontent.com`).
   - Ignore the client secret. The app doesn't use it, and it must never go in the repository.
8. Open `js/config.js` and paste the Client ID between the quotes:
   `export const GOOGLE_CLIENT_ID = '1234...apps.googleusercontent.com';`
   The Client ID isn't secret (anyone can see it on the page), so it's fine in a public repository.
9. Upload the app to GitHub as in section 1, then add it to the home screen as in section 2.
10. Open the app from the home screen → 設定 → **Googleドライブにつなぐ** → choose a backup password → sign in to Google → allow access. Because the app is in Testing, Google shows a "Google hasn't verified this app" screen: press **Continue**. You come back to the app, and the first backup is saved.

If you add the Client ID after the app is already on your home screen, also raise `CACHE_VERSION` in `sw.js` (see section 4), or the phone keeps using the old empty setting.

### File size

Measured with 10 records a day: about 75 KB per month of records, 0.9 MB after 1 year and 2.7 MB after 3 years per backup file. With at most 18 files kept, that is about 50 MB on Drive after 3 years, out of Google's free 15 GB.

### iPhone notes

- The first sign-in has to happen inside the home-screen app. Its Google login is separate from Safari's.
- Google's page usually opens inside the app and comes back by itself. If you end up in Safari instead, close Safari, open the app from the home screen, and press 「つなぎ直す」.
- While the app is in **Testing**, Google may ask you to sign in again after about 7 days. If that gets annoying, go to **Google Auth Platform → Audience** and press **Publish app**. `drive.file` is on Google's non-sensitive list, so you shouldn't need a Google review, but check what the Console shows.
- Restoring: 設定 → **ドライブから戻す** opens the newest backup on Drive and asks for its password. On a new phone, connect first (this uploads nothing while you have 0 records), then restore.

## 4. アプリを更新するとき

ファイルを直してGitHubにアップロードし直すときは、次の2か所の数字を上げてください。上げないと、iPhoneに古い版が残ります。

- `sw.js` の `CACHE_VERSION`（例：`kakeibo-v1.9.6` → `kakeibo-v1.9.7`）
- `js/app.js` の `APP_VERSION`

アプリを開くと「新しいバージョンがあります」と出るので、「更新する」を押すと切り替わります。
すぐに確かめたいときは、設定 → 「アップデートを確認」を押してください。記録や設定は消えません。

## パソコンで試す

```
npm start
```

ブラウザで http://localhost:8080 を開きます（Node.jsが必要です）。テストは `npm test` で動きます（本物のGoogleにはつなぎません）。

## ファイル構成

```
index.html        画面
style.css         見た目（ダークモード対応）
manifest.json     ホーム画面用の設定
sw.js             オフライン用（アプリ本体だけをキャッシュ）
js/app.js         画面の動き
js/db.js          IndexedDBへの保存
js/crypto.js      バックアップの暗号化
js/drive.js       Googleドライブへの自動バックアップ
js/config.js      GoogleのクライアントID（自分で入れる）
js/logic.js       集計・予算などの計算
js/report.js      月のCSV
js/recurring.js   はじめの設定・固定費の自動記録・予算の提案
js/categories.js  カテゴリのアイコンと色
js/preset.js      おすすめ予算ボタン用（空のときボタンは出ません。自分の金額は書かないでください）
js/hot.js         プレビュー画面用（iPhoneでは何もしません）
icons/            アイコン
fonts/            書体（Zen Kaku Gothic New と Inter、どちらもSIL Open Font License）
STYLE.md          スタイルガイド
tests/            テスト
js/pdf.js         月のレポートのPDF（キャンバスで描いてPDFにまとめる）
js/receipt.js     レシートの読み取り（Anthropic API）
js/extras.js      履歴の検索・よく使う記録・貯金の目標
js/vendor/        Anthropic の公式SDK（ブラウザ用にまとめたもの）
```

## 今後の候補

- Supabaseでのクラウド同期（ログインと行ごとのアクセス制限つき）
- CSVの書き出し
