// =============================================================
// lesson-record.js  ―  授業記録（lessons）に手書き・写真を結びつける道具
// -------------------------------------------------------------
// 手書きメモや写真は、授業をする前（板書計画）にも書けます。
// そのため、授業記録がまだないときは「status: null（まだ）」の記録を作り、
// その inkIds / photoIds に ID を足していきます。
// 「この授業をした」にチェックすると、同じ記録の status が 'done' になります。
//
// 読み出し → 書きかえ → 保存 を 1 つの「取引（トランザクション）」で行うので、
// 同時に保存しても、ほかの項目を消してしまうことがありません。
// =============================================================

import { openDB } from './db.js';
import { lessonId, nowIso } from './schema.js';

/** まだ記録がないときに作る、空の授業記録 */
function emptyLesson({ date, period, classId }) {
  return {
    id: lessonId(date, period),
    date, period, classId,
    status: null,            // null ＝ まだ（メモや写真だけある）
    queueEntryIds: [], eventId: null, memo: '',
    inkIds: [], photoIds: [],
    createdAt: nowIso(), updatedAt: nowIso(),
  };
}

/**
 * 授業記録を 1 つの取引の中で書きかえる。
 * @param {{date:string, period:number, classId:string}} lesson どの授業か
 * @param {(rec:object) => void} change  記録を直す関数（rec を直接書きかえる）
 */
async function updateLesson(lesson, change, what) {
  const db = await openDB();
  const id = lessonId(lesson.date, lesson.period);
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readwrite');
    const store = tx.objectStore('lessons');
    const req = store.get(id);
    let saved;
    req.onsuccess = () => {
      const rec = req.result || emptyLesson(lesson);
      // 古い記録に inkIds / photoIds がないときのための用心
      rec.inkIds = rec.inkIds || [];
      rec.photoIds = rec.photoIds || [];
      change(rec);
      rec.updatedAt = nowIso();
      saved = rec;
      store.put(rec);
    };
    tx.oncomplete = () => resolve(saved);
    tx.onerror = () => reject(new Error(`${what} に失敗しました: ${tx.error?.message || tx.error}`));
    tx.onabort = () => reject(new Error(`${what} が中止されました: ${tx.error?.message || '容量不足の可能性があります'}`));
  });
}

/**
 * 授業記録の inkIds か photoIds に ID を足す（すでにあれば何もしない）
 * @param field 'inkIds' または 'photoIds'
 */
export function linkToLesson(lesson, field, id) {
  return updateLesson(lesson, (rec) => {
    if (!rec[field].includes(id)) rec[field].push(id);
  }, `授業記録への${field === 'inkIds' ? '手書き' : '写真'}の登録`);
}

/** 授業記録の inkIds か photoIds から ID を外す */
export function unlinkFromLesson(lesson, field, id) {
  return updateLesson(lesson, (rec) => {
    rec[field] = rec[field].filter((x) => x !== id);
  }, `授業記録からの${field === 'inkIds' ? '手書き' : '写真'}の削除`);
}
