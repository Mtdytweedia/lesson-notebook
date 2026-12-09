// =============================================================
// timetable.js  ―  「その日の時間割」を作る
// -------------------------------------------------------------
// 基本の時間割（曜日ごと）に、その日だけの変更（overrides）を
// 重ねて、実際の 1 日の時間割を作ります。
// 予定機能・画面・同期のどのスレッドもこの関数を使います。
// =============================================================

import * as db from './db.js';
import { weekdayOf, addDays, validateSlot } from './schema.js';
import { holidayName } from './holidays.js';

/** 設定を読む（なければエラー） */
async function loadSettings() {
  const settings = await db.get('settings', 'app');
  if (!settings) throw new Error('設定が見つかりません。アプリを読み込み直してください。');
  return settings;
}

/**
 * その日に使う「基本の時間割」を選ぶ。
 * validFrom～validTo にその日が入っている時間割があればそれを、
 * なければ設定の activeTimetableId の時間割を使う。
 */
export async function pickTimetable(date) {
  const all = await db.getAll('timetables');
  const inRange = all.find((t) =>
    (t.validFrom && t.validTo) && t.validFrom <= date && date <= t.validTo);
  if (inRange) return inRange;
  const settings = await loadSettings();
  const active = all.find((t) => t.id === settings.activeTimetableId);
  if (!active) throw new Error(`時間割 "${settings.activeTimetableId}" が見つかりません。`);
  return active;
}

/**
 * 1日の時間割を作る。
 * 戻り値の例：
 * {
 *   date: '2026-12-09', weekday: 'wed', dayNote: null,
 *   slots: [ { period: 1, kind: 'other', label: '学年会', source: 'base' }, ... ]
 * }
 * source は 'base'（基本の時間割）か 'override'（その日だけの変更）。
 */
export async function getDaySchedule(date, opts = {}) {
  const timetable = opts.timetable || await pickTimetable(date);
  const overrides = opts.overrides || await db.getAllByIndex('overrides', 'date', date);
  const weekday = weekdayOf(date);

  // 1) 基本の時間割をコピー
  let slots = (timetable.days[weekday] || []).map((s, i) => ({ ...s, period: i + 1, source: 'base' }));
  let dayNote = null;

  // 2) その日全体の変更（period: 0）があれば、全部のコマを「なし」にする
  //    例：行事で授業がない日、休日
  const dayOverride = overrides.find((o) => o.period === 0);
  if (dayOverride) {
    dayNote = dayOverride.slot?.label || dayOverride.reason || '時間割変更';
    slots = slots.map((s) => ({ period: s.period, kind: 'none', label: dayNote, source: 'override' }));
  } else if (holidayName(date)) {
    // 2') 祝日は授業なし（holidays.js の一覧）。授業をする日は、コマごとの変更で入れ直せる
    dayNote = holidayName(date);
    slots = slots.map((s) => ({ period: s.period, kind: 'none', label: dayNote, source: 'holiday' }));
  }

  // 3) コマごとの変更で上書きする（基本より多い時限＝7時間目なども追加できる）
  for (const o of overrides.filter((o) => o.period > 0)) {
    try {
      validateSlot(o.slot, `臨時変更 ${o.id}`);
    } catch (err) {
      console.warn('[timetable] おかしな臨時変更を飛ばしました', err);
      continue;
    }
    const newSlot = { ...o.slot, period: o.period, source: 'override', reason: o.reason || null };
    const idx = slots.findIndex((s) => s.period === o.period);
    if (idx >= 0) slots[idx] = newSlot;
    else slots.push(newSlot);
  }
  slots.sort((a, b) => a.period - b.period);
  return { date, weekday, dayNote, timetableId: timetable.id, slots };
}

/**
 * あるクラスの授業がある日・時限を、from から to まで順に並べる。
 * 予定機能（単元を順に並べる）で使う。
 * 戻り値の例：[ { date: '2026-12-10', period: 1 }, { date: '2026-12-11', period: 5 }, ... ]
 */
export async function listClassOccurrences(classId, from, to) {
  if (from > to) return [];
  const allOverrides = await db.getAllInRange('overrides', 'date', from, to);
  const result = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = await getDaySchedule(d, { overrides: allOverrides.filter((o) => o.date === d) });
    for (const s of day.slots) {
      if (s.kind === 'lesson' && s.classId === classId) result.push({ date: d, period: s.period });
    }
  }
  return result;
}
