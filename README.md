# 授業ノート（lesson-notebook）

中学校数学の授業記録と授業計画のためのノートアプリです。
Android タブレットの Chrome で、ネットにつながっていなくても使えます（PWA）。

- 記録はタブレットの中（IndexedDB）に保存します。このリポジトリには記録を置きません。
- 家の Wi-Fi で「⇅ 同期」すると、個人の Google ドライブとスプレッドシートに送り、家で直した時間割・予定を取り込みます。
  はじめに [Google との同期の設定](docs/GOOGLE_SETUP.md) が 1 回だけ必要です。
- 生徒の個人情報は扱いません。

## ファイルの役わり

| ファイル | 役わり |
|---|---|
| `index.html` | 画面の入れ物 |
| `css/app.css` | 見た目 |
| `js/app.js` | 起動と画面の切り替え（1日・カレンダー・授業・設定） |
| `js/schema.js` | データの形のきまり・日付の道具・形のチェック |
| `js/db.js` | タブレットの中への保存（IndexedDB） |
| `js/timetable.js` | 基本の時間割＋臨時変更から「その日の時間割」を作る |
| `js/default-data.js` | 初めて開いたときの時間割・クラス |
| `js/errors.js` | エラーを画面の上に赤い帯で出す |
| `js/sync/sync-view.js` | 同期の画面（#/sync） |
| `js/sync/sync.js` | 同期の流れ（フォルダ・スプレッドシートの用意 → 取り込み → 送信） |
| `js/sync/google-auth.js` | Google へのログイン（クライアント ID の保存も） |
| `js/sync/google-api.js` | Google ドライブ・スプレッドシートとのやりとり |
| `js/sync/sheets-format.js` | タブレットのデータ ⇔ スプレッドシートの表 |
| `js/sync/merge.js` | タブレットと家の変更を見くらべて合わせる |
| `js/sync/ink-render.js` | 手書きを PNG 画像にする |
| `tests/` | パソコンで動かすテスト（`node --test tests/sync-format.test.mjs`、`node tests/e2e-sync-mock.mjs`） |
| `docs/GOOGLE_SETUP.md` | Google Cloud の設定手順 |
| `sw.js` | オフラインで動かすしくみ（ファイルを直したら `CACHE_VERSION` を変える） |
| `docs/DATA_MODEL.md` | データの形の説明（全機能で共通） |

## 動かなくなったとき

画面の上に赤い帯が出たら「内容をコピー」を押して、その文を Claude に貼ってください。
「どこで」「何が」起きたかが書かれています。
