# データの形（全スレッド共通）

このアプリが保存するデータの決まりです。予定機能・手書きと写真・画面・同期のどの作業も、この形に合わせます。
形を変えるときは、この文書と `js/schema.js` の `SCHEMA_VERSION`、`js/db.js` の `DB_VERSION` と移行処理をいっしょに直します。

## 基本のきまり

- 保存先はタブレットのブラウザの中の **IndexedDB**（データベース名 `lesson-notebook`）。ネットがなくても読み書きできる。
- 日付は `"2026-12-09"` の文字列（ローカル時刻）。`new Date("2026-12-09")` は使わず、`schema.js` の `fromDateStr` / `toDateStr` を使う。
- 時刻（いつ保存したか）は ISO 形式の文字列（`nowIso()`）。
- どのレコードにも `updatedAt` を入れる。同期は「最後に同期した時刻より `updatedAt` が新しいもの」を送る。
- 生徒の個人情報（名前・出欠など）は、どのストアにも入れない。
- 手で文字を書き込む欄はできるだけ作らない。行事などは `EVENT_PRESETS` から選ぶ。

## ストア（入れ物）の一覧

| ストア | key | 索引 | 中身 |
|---|---|---|---|
| `settings` | `id`（常に `'app'`） | | アプリの設定 1 件 |
| `classes` | `id` | `grade` | 担当クラス |
| `timetables` | `id` | | 基本の時間割（学期ごと） |
| `overrides` | `id` | `date` | その日だけの時間割変更 |
| `curricula` | `grade` | | 単元一覧（学年ごとに 1 件） |
| `planQueues` | `classId` | | クラスごとの「予定の列」 |
| `lessons` | `id` | `date`, `classId` | 授業記録（日付＋時限で 1 件） |
| `inks` | `id` | `lessonId` | 手書きメモ（線のデータ） |
| `photos` | `id` | `lessonId` | 板書写真（画像そのもの） |
| `meta` | `key` | | 同期の記録など |

---

## settings（設定）

```js
{
  id: 'app',
  schemaVersion: 1,
  activeTimetableId: '2026-2',  // 期間のある時間割が 1 つもないときだけ使う予備
  subjectLabel: '数学',
  createdAt: '...'
}
```

## classes（担当クラス）

```js
{ id: '1-4', name: '1年4組', grade: 1, tracksProgress: true, color: '#16a34a', sortOrder: 1, updatedAt }
```

- `grade` … どの学年の単元一覧を使うか。`null` なら単元一覧を使わない。
- `tracksProgress` … `true` なら予定・進度を管理する。
- 支援学級は `{ id: 'shien', name: '支援学級', grade: null, tracksProgress: false }`。時間割に出て、手書き・写真は残せるが、進度は管理しない（2026-12-09 に決定）。

## timetables（基本の時間割）

```js
{
  id: '2026-2', name: '2026年2期',
  validFrom: null, validTo: '2026-12-24',  // 使う期間。null は「こちら側の期限なし」
  days: {
    mon: [ slot, slot, ... ],         // 配列の 1 番目が 1 時間目。長さ＝その曜日の時限数
    tue: [...], wed: [...], thu: [...], fri: [...], sat: [], sun: []
  },
  classLastDay: { '3-2': '2027-02-24' },  // 任意：学期の途中で終わるクラスの最後の授業日。次の日からそのコマは空き
  periodTimes: { mon: [['8:40', '9:30'], ...], ... },  // 任意：授業時間。1日表示の時限の下に出す
  updatedAt
}
```

- 学期ごとに 1 件。その日に使う時間割は `timetable.js` の `chooseTimetable()` が日付で選ぶ。どの期間にも入らない日（冬休みなど）は、全部のコマが `none` になる。
- 予定は、いちばん後ろの学期の `validTo` まで並べる。
- 新しい学期は `js/default-data.js` の `DEFAULT_TIMETABLES` に書き足す。起動のとき `ensureTimetables()` が、ない学期を足し、名前・期間・授業時間・`classLastDay` をそろえる（コマの中身 `days` は書きかえない）。

### slot（1 コマ）

| kind | 意味 | ほかの項目 |
|---|---|---|
| `lesson` | 授業 | `classId` |
| `other` | 会議・道徳・総合など | `label`（例：`'学年会'`） |
| `free` | 空き | なし |
| `none` | その時限がない | `label`（任意） |

## overrides（その日だけの時間割変更）

```js
{
  id: '2026-12-10_p3',     // overrideId(date, period)
  date: '2026-12-10',
  period: 3,               // 0 のときは「その日全体」（全コマを none にする。行事・休校など）
  slot: { kind: 'lesson', classId: '3-3' },   // 置きかえるコマ（period 0 のときは { kind: 'none', label: '体育祭' }）
  reason: '入れ替え',       // 任意
  updatedAt
}
```

- 1 日の時間割は `timetable.js` の `getDaySchedule(date)` で作る。順番は「基本 → その日全体の変更 → コマごとの変更」。
- 基本より大きい時限（7 時間目など）も追加できる。
- あるクラスの授業がある日・時限の一覧は `listClassOccurrences(classId, from, to)`。

## curricula（単元一覧）

単元一覧スレッドが作った `units.json` を学年ごとに分けて保存する（設定画面の「単元一覧を読み込む」）。

```js
{
  grade: 1,
  source: '啓林館『未来へひろがる数学』…から読み取り',
  version: 1,
  items: [ item, item, ... ],   // order の順
  importedAt
}
```

### item（教科書の「項」1 つ）＝ units.json の 1 要素と同じ形

```js
{
  id: 'g1-c1-s1-k1',          // 章末は 'g1-c1-end-k1'
  order: 1, grade: 1,
  chapterNo: 1, chapterTitle: '正の数・負の数', chapterHours: 25, period3term: '4月～6月中旬',
  sectionNo: 1, sectionTitle: '正の数・負の数', sectionHours: 5,   // 章末は sectionNo: null
  itemNo: 1, itemTitle: '0より小さい数',
  plannedHours: 2,            // 計画時数（目安）
  contents: ['負の数の意味と表し方', '正の数・負の数と数直線'],
  note: ''
}
```

- 「単元」＝章（`chapterNo`）として、計画時数と実際の時数の差を章ごとに出す。
- 啓林館の資料そのもの（PDF）はリポジトリに入れない。

## planQueues（クラスごとの予定の列）

授業 1 コマ分を 1 つの「枠（entry）」として、これからやる順に並べた列。
最初は単元一覧の各項目を `plannedHours` の数だけ並べて作る。予定の日付は保存せず、
「まだ終わっていない枠」を、そのクラスの今後の授業（`listClassOccurrences`）に先頭から順に当てはめて求める。
こうすると、1 コマ入れたり減らしたりするだけで、以降が自動で繰り下がる（繰り上がる）。

```js
{
  classId: '3-2',
  grade: 3,
  entries: [
    { entryId: 'e_xxx', kind: 'item',  itemId: 'g3-c1-s1-k1', part: 1, parts: 2 },  // 2時間扱いの1時間目
    { entryId: 'e_yyy', kind: 'item',  itemId: 'g3-c1-s1-k1', part: 2, parts: 2 },
    { entryId: 'e_zzz', kind: 'event', eventId: 'test-return' },                     // 行事など（EVENT_PRESETS から選ぶ）
    ...
  ],
  skippedItemIds: [],          // 「飛ばす」にした項目
  priorItemIds: [],            // アプリを使い始める前に終わっていた項目（進度画面の「開始位置」で決める。時数は計画どおりで数える）
  pins: { 'e_zzz': '2026-12-15_p2' },   // 任意：この枠はこのコマに固定する（entryId → lessonId）
  updatedAt
}
```

| 操作 | 列への変更 |
|---|---|
| まとめる（3 時間扱いを 2 時間で） | その項目の枠を 1 つ消す（`parts` を付け直す） |
| 分ける（続きにする） | その項目の枠を 1 つ足す |
| 飛ばす | その項目の枠を全部消し、`skippedItemIds` に入れる |
| テスト返しなどを入れる | その位置に `kind: 'event'` の枠を入れる（以降は自動で 1 コマずつ下がる） |
| この時間で項目を終える | その項目の、この枠より後ろの（未実施の）枠を消す |
| 開始位置を決める | それより前の項目の枠を消し、`priorItemIds` に入れる |

### 予定の当てはめ方（js/plan.js・js/plan-core.js）

- 当てはめ始めるのは「いちばん新しい `done` の授業記録」の次のコマから（記録がなければ今日から）。
- `status: 'cancelled'`（しなかった）のコマは飛ばす → その時間の予定は次の授業へ下がる。
- いちばん後ろの学期の終わり（`timetables` の `validTo`。`classLastDay` のあるクラスはその日）までに入りきらない枠は「学期内に入らない」と表示する。
- 祝日（`js/holidays.js`）は `getDaySchedule` で「その日全体なし」になる。祝日に授業をするときはコマごとの変更で入れ直す。
- 前の授業のチェックを忘れたまま後の授業にチェックすると、前のコマを「した／しなかった」のどちらにするか聞く（順番がずれないため）。
- 画面から使う関数：`getPlanForRange(from, to)`、`setLessonDone(date, period, done)`、`setLessonCancelled(date, period)`、`getLessonPlan`、`getProgress`、`ops.*`。

## lessons（授業記録）

```js
{
  id: '2026-12-09_p3',        // lessonId(date, period)。1 コマ 1 件
  date: '2026-12-09', period: 3, classId: '3-4',
  status: 'done',             // 'done'＝実施した / 'cancelled'＝授業をしなかった（以降の予定は次へ下がる）
                              // null＝まだ（チェックを外した／授業前に手書き・写真だけ付けたとき。js/lesson-record.js が作る）
  queueEntryIds: ['e_xxx'],   // この時間に終えた予定の枠（予定機能で入れる）
  eventId: null,              // 行事などのときの EVENT_PRESETS の id
  memo: '',                   // 短い文字メモ（任意。基本は手書き）
  inkIds: [], photoIds: [],
  createdAt, updatedAt
}
```

- 手書きや写真を足すと、記録がなければ `status: null` で作り、`inkIds` / `photoIds` に ID を足す（`lesson-record.js` の `linkToLesson`。1 つの取引で読み書きするので、ほかの項目を消さない）。
- 「この授業をした」にチェック → `status: 'done'` で保存。チェックの時点で、その時間の予定の枠を `queueEntryIds` に入れる。
- 実際の時数 ＝ その項目の枠を含む `done` の授業記録の数。
- 手書き・写真のために記録を作るときは `status: null` にする（`'cancelled'` にすると予定が次へ下がってしまう）。

## inks（手書きメモ）

線をベクトル（点の並び）で保存する。あとで書き直せて、容量も小さい。同期のときに画像（PNG）にしてドライブへ送る。

- 1 件＝1 ページ。座標はいつも横 1600 × 縦 2263（A4 たて）の紙の上の位置（`ink.js` の `PAGE_WIDTH` / `PAGE_HEIGHT`）。画面の大きさが変わっても同じに出る。
- 消しゴムは「さわった線を丸ごと消す」方式なので、`tool: 'eraser'` の線は保存されない（保存されるのは `pen` と `marker`）。
- 画像にするときは `ink.js` の `inkToPngBlob(ink, 横幅px)` を使う（同期スレッド用）。

```js
{
  id: 'ink_xxx', lessonId: '2026-12-09_p3',
  pageNo: 1,                         // 1 つの授業に複数ページ
  width: 1600, height: 2263,         // 書いたときの画面の大きさ（拡大縮小の基準）
  background: 'grid',                // 'blank' | 'grid' | 'lines'
  strokes: [
    { tool: 'pen', color: '#111827', size: 3,           // tool: 'pen' | 'marker' | 'eraser'
      points: [[x, y, pressure, t], ...] }              // pressure は 0～1（ペンの筆圧）、t は書き始めからのミリ秒
  ],
  updatedAt, driveFileId: null
}
```

## photos（板書写真）

```js
{
  id: 'photo_xxx', lessonId: '2026-12-09_p3',
  blob: Blob,                 // 画像そのもの（長い辺 2000px 程度に縮めて保存）
  mimeType: 'image/jpeg', width: 2000, height: 1500,
  takenAt, updatedAt,
  driveFileId: null           // ドライブに送ったら入る
}
```

## meta（同期の記録など）

```js
// 同期の記録
{ key: 'sync', lastSyncAt: null, lastPullAt: null, spreadsheetId: null, driveFolderId: null, spreadsheetUrl, folderUrl }
// 前回の同期のときのスプレッドシートの中身（見くらべる元。js/sync/merge.js）
{ key: 'syncBase', timetable: { '2026-2': '…' }, overrides: { '2026-12-10_p3': '…' }, plans: { '3-2': '…' }, savedAt }
// ドライブに送った手書き・写真と、作ったフォルダ
{ key: 'driveFiles',
  files:   { 'ink_xxx': { fileId, lessonId, name, syncedUpdatedAt } },   // syncedUpdatedAt と updatedAt がちがえば送り直す
  folders: { '3年2組': 'folderId', '3年2組/2026-12-09_p3': 'folderId' } }
```

- ドライブに送ったかどうかは `driveFiles` で管理する。`inks` / `photos` の `driveFileId` は使わない（手書き・写真のレコードを同期が書きかえないように）。

## Google 側の置き方（同期で確定。くわしくは js/sync/）

- 許可の範囲は `drive.file`（このアプリが作ったファイルだけ）。ファイルには `appProperties.lessonNotebook`（`root` / `spreadsheet`）の目印を付け、別の端末やデータを消したあとでも見つけ直す。
- ドライブ：`授業ノート/` フォルダの中に `クラス名/日付_N時間目/` のフォルダを作り、`手書き_1ページ.png` と `写真_HHMM_xxxx.jpg` を置く。タブレットで消した手書き・写真はドライブのゴミ箱へ移す。
- スプレッドシート `授業ノート_同期`（`授業ノート/` の中）のシート：

| シート | 向き | 中身 |
|---|---|---|
| `使い方` | 送るだけ | 家での直し方 |
| `時間割`（2期）/ `時間割_2026年3期` … | 双方向 | 学期ごとに 1 枚。 1 行目「時限, 月…土」、セルはクラス名・`空き`・`なし`・会議名など |
| `臨時変更` | 双方向 | 日付, 時限（0＝1日全部）, 内容, 理由。1 行 1 件 |
| `単元一覧_1年` / `単元一覧_3年` | 送るだけ | 項目ID と章・節・項・計画時数 |
| `予定_<classId>` | 双方向 | 順番, 種類（項目・行事・飛ばした）, 項目ID, 章, 項, 何時間目, 行事, 固定するコマ, 実施した授業, 枠ID |
| `授業記録` | 送るだけ | 日付・時限・クラス・内容・手書き/写真の数・ドライブのリンク |
| `進度` | 送るだけ | クラス×章の計画時数・実際の時数・差 |

- 双方向のシートは「前回の同期の中身（`syncBase`）」「タブレット」「シート」の 3 つを見くらべて合わせる。片方だけ変わっていればその変更を使い、両方変わっていれば新しく直したほう（タブレットは `updatedAt`、シートはファイルの更新時刻）を使う。この端末で初めての同期なら、シートを優先する。
- シートに読めない行があったら、そのシートは取り込まず書き直さずに残し、同期の画面で「確かめてほしいこと」として知らせる。
- 予定の列の `part` / `parts` は、取り込むときに並びからふり直す。枠に予定機能が足したほかの項目は、枠ID が同じなら残す。
