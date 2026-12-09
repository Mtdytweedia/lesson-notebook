// =============================================================
// view-utils.js  ―  1日表示・カレンダーで使う小さな道具
// =============================================================

import * as db from './db.js';
import { fromDateStr, weekdayOf, WEEKDAY_LABELS, today } from './schema.js';

/** 文字を HTML に入れても安全な形にする（< などをそのまま表示する） */
export function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** "2026-12-09" → "12月9日（水）" */
export function formatDate(date) {
  const d = fromDateStr(date);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAY_LABELS[weekdayOf(date)]}）`;
}

/** クラスの短い名前："1年4組" → "1-4"、"支援学級" → "支援" */
export function shortClassName(cls, classId) {
  const name = cls?.name || classId || '';
  const m = /^(\d)年(\d+)組$/.exec(name);
  if (m) return `${m[1]}-${m[2]}`;
  if (name.startsWith('支援')) return '支援';
  return name;
}

/**
 * 授業の記録の状態を決める。
 *  done      … 「この授業をした」にチェック済み
 *  cancelled … チェックを外した（しなかった）
 *  missing   … 過ぎた日なのにまだ記録していない（使い始めた日より後だけ）
 *  past      … 使い始める前の過ぎた日（記録がなくても注意しない）
 *  today     … 今日の授業で、まだ記録していない
 *  planned   … これからの授業
 */
export function lessonStatus(date, record, trackFrom = null) {
  if (record?.status === 'done') return 'done';
  if (record?.status === 'cancelled') return 'cancelled';
  const t = today();
  // アプリを使い始める前の日は「未記録」と責めずに、ただの過去として扱う
  if (date < t) return (trackFrom && date >= trackFrom) ? 'missing' : 'past';
  if (date === t) return 'today';
  return 'planned';
}

/** 状態の表示名 */
export const STATUS_LABELS = {
  done: '✓ 記録済み',
  cancelled: 'しなかった',
  missing: '未記録',
  past: '記録なし',
  today: '今日',
  planned: '予定',
};

/**
 * 「使い始めた日」＝いちばん古い授業記録の日付。記録が 1 件もなければ null。
 * これより前の授業は「未記録」の注意を出さない。
 */
export async function getTrackingStart() {
  const conn = await db.openDB();
  return new Promise((resolve) => {
    try {
      const req = conn.transaction('lessons', 'readonly').objectStore('lessons').index('date').openCursor();
      req.onsuccess = () => resolve(req.result ? req.result.value.date : null);
      req.onerror = () => resolve(null);
    } catch (err) {
      console.warn('[view-utils] 使い始めた日を調べられませんでした', err);
      resolve(null);
    }
  });
}

/**
 * ある授業の手書きメモ・写真の数を数える。
 * （中身の画像は読み込まず、数だけ数えるので軽い）
 */
export async function countAttachments(id) {
  const conn = await db.openDB();
  const countIn = (store) => new Promise((resolve) => {
    try {
      const req = conn.transaction(store, 'readonly').objectStore(store).index('lessonId').count(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(0);
    } catch (err) {
      console.warn(`[view-utils] ${store} の数を数えられませんでした`, err);
      resolve(0);
    }
  });
  const [inks, photos] = await Promise.all([countIn('inks'), countIn('photos')]);
  return { inks, photos };
}

/**
 * 指で左右にスワイプしたときに呼ぶ（ペンやマウスでは反応しない）。
 * onSwipe(-1) … 右へなでた（前へ）／ onSwipe(1) … 左へなでた（次へ）
 */
export function onHorizontalSwipe(el, onSwipe) {
  let startX = 0, startY = 0, tracking = false;
  el.addEventListener('pointerdown', (e) => {
    tracking = e.pointerType === 'touch';
    startX = e.clientX; startY = e.clientY;
  });
  el.addEventListener('pointerup', (e) => {
    if (!tracking) return;
    tracking = false;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    // 横に 80px 以上、かつ縦より横に大きく動いたときだけ
    if (Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipe(dx < 0 ? 1 : -1);
  });
  el.addEventListener('pointercancel', () => { tracking = false; });
}
