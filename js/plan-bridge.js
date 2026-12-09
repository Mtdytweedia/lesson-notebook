// =============================================================
// plan-bridge.js  ―  画面と「予定機能」をつなぐ窓口
// -------------------------------------------------------------
// 1日表示・カレンダーに「その授業で何をやるか（単元・項の名前）」を
// 出すために、予定機能（js/plan.js）の関数を呼びます。
//
// 予定機能がまだ入っていないときや、途中でエラーが出たときは
// 「予定なし（空）」として扱い、画面はそのまま動くようにしています。
//
// 予定機能に用意してもらう関数（なくても動く）：
//   getPlanForRange(from, to)
//     → { '2026-12-09_p3': { title, detail, kind, classId, entryIds }, ... }
//   setLessonDone(date, period, done)
//     → 「この授業をした」の記録（予定の枠も合わせて記録してもらう）
// =============================================================

import * as db from './db.js';
import { lessonId, nowIso } from './schema.js';

let planModulePromise = null;

/** 予定機能（js/plan.js）を読み込む。なければ null */
function loadPlanModule() {
  if (!planModulePromise) {
    planModulePromise = import('./plan.js')
      .then((mod) => {
        console.log('[plan-bridge] 予定機能を読み込みました');
        return mod;
      })
      .catch((err) => {
        // まだ予定機能のファイルがないときはここに来る（エラーではない）
        console.info('[plan-bridge] 予定機能はまだありません。予定は空で表示します。', err?.message);
        return null;
      });
  }
  return planModulePromise;
}

/**
 * from～to の授業ごとの予定を返す。
 * 戻り値：{ lessonId: { title, detail, kind, classId } }。予定がなければ {}。
 */
export async function getPlanForRange(from, to) {
  const mod = await loadPlanModule();
  if (!mod || typeof mod.getPlanForRange !== 'function') return {};
  try {
    return (await mod.getPlanForRange(from, to)) || {};
  } catch (err) {
    // 予定の計算でエラーが出ても、画面は止めない（コンソールに残す）
    console.warn('[plan-bridge] 予定の読み込みでエラーが出ました。予定は空で表示します。', err);
    return {};
  }
}

/**
 * 「この授業をした／していない」を記録する。
 * 予定機能に setLessonDone があればそれを使い（予定の枠も記録される）、
 * なければ授業記録だけを保存する（授業ページのチェックと同じ動き）。
 */
export async function setLessonDone(date, period, classId, done) {
  const mod = await loadPlanModule();
  if (mod && typeof mod.setLessonDone === 'function') {
    return mod.setLessonDone(date, period, done);
  }
  const id = lessonId(date, period);
  const old = (await db.get('lessons', id)) || {
    id, date, period, classId,
    queueEntryIds: [], eventId: null, memo: '',
    inkIds: [], photoIds: [], createdAt: nowIso(),
  };
  // チェックを外したときは「まだ」に戻す（status: null）。予定機能の setLessonDone と同じ動き
  const record = { ...old, status: done ? 'done' : null, updatedAt: nowIso() };
  await db.put('lessons', record);
  console.log('[plan-bridge] 授業記録を保存', record);
  return record;
}
