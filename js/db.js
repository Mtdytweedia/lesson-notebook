// =============================================================
// db.js  ―  タブレットの中にデータを保存するしくみ（IndexedDB）
// -------------------------------------------------------------
// IndexedDB は、ブラウザの中にある「データベース」です。
// ネットにつながっていなくても保存・読み出しができます。
// 写真や手書きのような大きなデータも入れられます。
//
// このファイルの関数を使えば、IndexedDB のむずかしい書き方を
// 知らなくても保存・読み出しができます。
//   例）await put('lessons', { id: '2026-12-09_p1', ... });
//       const rec = await get('lessons', '2026-12-09_p1');
// =============================================================

import { SCHEMA_VERSION } from './schema.js';

const DB_NAME = 'lesson-notebook';

/**
 * IndexedDB の版。
 * 「入れ物（ストア）」を増やしたり索引を足したりしたら 1 増やし、
 * 下の upgrade の中に「版 N のときにすること」を書き足す。
 */
const DB_VERSION = 1;

/**
 * 入れ物（ストア）の一覧。
 * key  : 1 件ずつを見分けるための項目名
 * index: あとで「この項目で探す」ために作っておく索引
 * くわしい中身は docs/DATA_MODEL.md を見てください。
 */
export const STORES = {
  settings:   { key: 'id',     index: [] },                    // アプリの設定（1件だけ: id='app'）
  classes:    { key: 'id',     index: ['grade'] },             // 担当クラス
  timetables: { key: 'id',     index: [] },                    // 基本の時間割（学期ごと）
  overrides:  { key: 'id',     index: ['date'] },              // その日だけの時間割変更
  curricula:  { key: 'grade',  index: [] },                    // 単元一覧（学年ごとに1件）
  planQueues: { key: 'classId', index: [] },                   // クラスごとの予定の列
  lessons:    { key: 'id',     index: ['date', 'classId'] },   // 授業記録（日付＋時限ごと）
  inks:       { key: 'id',     index: ['lessonId'] },          // 手書きメモ
  photos:     { key: 'id',     index: ['lessonId'] },          // 板書写真
  meta:       { key: 'key',    index: [] },                    // 同期の記録など
};

let dbPromise = null;

/** データベースを開く（2回目からは開いたものを使い回す） */
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('このブラウザは IndexedDB に対応していません。Chrome で開いてください。'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    // 初めて開いたとき・版が上がったときだけ動く
    req.onupgradeneeded = (event) => {
      const db = req.result;
      const oldVersion = event.oldVersion; // 0 なら初めて
      console.log(`[db] データベースを準備します（版 ${oldVersion} → ${DB_VERSION}）`);

      if (oldVersion < 1) {
        for (const [name, def] of Object.entries(STORES)) {
          const store = db.createObjectStore(name, { keyPath: def.key });
          for (const idx of def.index) store.createIndex(idx, idx, { unique: false });
        }
      }
      // 将来：if (oldVersion < 2) { ... } のように書き足す
    };

    req.onsuccess = () => {
      const db = req.result;
      // 別のタブで新しい版が開かれたら、古い接続を閉じる
      db.onversionchange = () => {
        db.close();
        alert('アプリが更新されました。画面を読み込み直してください。');
      };
      resolve(db);
    };
    req.onerror = () => reject(new Error(`データベースを開けませんでした: ${req.error?.message || req.error}`));
    req.onblocked = () => reject(new Error('ほかのタブでこのアプリが開いているため、データベースを更新できません。ほかのタブを閉じてください。'));
  });
  return dbPromise;
}

/** IndexedDB の「リクエスト」を Promise（await できる形）に変える */
function wrap(req, what) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error(`${what} に失敗しました: ${req.error?.message || req.error}`));
  });
}

/** ストア名が正しいか確かめる（打ちまちがい防止） */
function checkStore(storeName) {
  if (!STORES[storeName]) throw new Error(`"${storeName}" というストアはありません。db.js の STORES を確認してください。`);
}

/** 1件読み出す。なければ undefined */
export async function get(storeName, key) {
  checkStore(storeName);
  const db = await openDB();
  return wrap(db.transaction(storeName).objectStore(storeName).get(key), `${storeName} の読み出し（${key}）`);
}

/** 全件読み出す */
export async function getAll(storeName) {
  checkStore(storeName);
  const db = await openDB();
  return wrap(db.transaction(storeName).objectStore(storeName).getAll(), `${storeName} の全件読み出し`);
}

/** 索引で探す。例）getAllByIndex('lessons', 'date', '2026-12-09') */
export async function getAllByIndex(storeName, indexName, value) {
  checkStore(storeName);
  const db = await openDB();
  const index = db.transaction(storeName).objectStore(storeName).index(indexName);
  return wrap(index.getAll(value), `${storeName} を ${indexName}=${value} で検索`);
}

/** 範囲で探す。例）日付が from 以上 to 以下の授業記録 */
export async function getAllInRange(storeName, indexName, from, to) {
  checkStore(storeName);
  const db = await openDB();
  const index = db.transaction(storeName).objectStore(storeName).index(indexName);
  return wrap(index.getAll(IDBKeyRange.bound(from, to)), `${storeName} を ${indexName} ${from}～${to} で検索`);
}

/** 1件保存する（同じ key があれば上書き） */
export async function put(storeName, value) {
  checkStore(storeName);
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const result = await wrap(tx.objectStore(storeName).put(value), `${storeName} への保存`);
  await txDone(tx, `${storeName} への保存`);
  return result;
}

/** まとめて保存する（全部成功か、全部失敗のどちらか） */
export async function putMany(storeName, values) {
  checkStore(storeName);
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const v of values) store.put(v);
  await txDone(tx, `${storeName} へのまとめて保存（${values.length}件）`);
}

/** 1件消す */
export async function remove(storeName, key) {
  checkStore(storeName);
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await txDone(tx, `${storeName} からの削除（${key}）`);
}

/** ストアの件数 */
export async function count(storeName) {
  checkStore(storeName);
  const db = await openDB();
  return wrap(db.transaction(storeName).objectStore(storeName).count(), `${storeName} の件数`);
}

/** 書き込みが最後まで終わるのを待つ */
function txDone(tx, what) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(new Error(`${what} に失敗しました: ${tx.error?.message || tx.error}`));
    tx.onabort = () => reject(new Error(`${what} が中止されました: ${tx.error?.message || '容量不足の可能性があります'}`));
  });
}

/**
 * 全データを 1 つのオブジェクトにまとめる（バックアップ用）。
 * 写真の中身（Blob）は大きいので、ここには入れず件数だけ書く。
 */
export async function exportAll() {
  const out = { app: 'lesson-notebook', schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), stores: {} };
  for (const name of Object.keys(STORES)) {
    const rows = await getAll(name);
    out.stores[name] = name === 'photos'
      ? rows.map(({ blob, ...rest }) => ({ ...rest, blobSize: blob?.size ?? 0 }))
      : rows;
  }
  return out;
}

/** 全データを消す（設定画面の「全部消す」から使う） */
export async function clearAll() {
  const db = await openDB();
  const names = Object.keys(STORES);
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) tx.objectStore(name).clear();
  await txDone(tx, '全データの削除');
}
