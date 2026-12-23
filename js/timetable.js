// =============================================================
// timetable.js  ―  「その日の時間割」を作る
// -------------------------------------------------------------
// 基本の時間割（曜日ごと）に、その日だけの変更（overrides）を
// 重ねて、実際の 1 日の時間割を作ります。
// 予定機能・画面・同期のどのスレッドもこの関数を使います。
// =============================================================

import * as db from './db.js';
import { weekdayOf, addDays, nowIso, validateSlot, validateTimetable } from './schema.js';
import { holidayName } from './holidays.js';

/** 学期と学期の間の日に、画面に出す名前 */
const BREAK_LABEL = '学期の間';

/** その時間割に、使う期間が書いてあるか */
const hasPeriod = (t) => !!(t.validFrom || t.validTo);

/**
 * 時間割の一覧から、その日に使うものを選ぶ（データベースは読まない）。
 *  1) validFrom～validTo にその日が入っている時間割（null は「期限なし」）
 *  2) 期間のある時間割はあるが、どれにも入らない日 → 学期の間。
 *     次の学期（なければ最後の学期）の時間割に isBreak の印を付けて返す
 *     （getDaySchedule が全部のコマを「なし」にする）
 *  3) 期間のある時間割が 1 つもない → 設定の activeTimetableId の時間割
 */
export function chooseTimetable(timetables, settings, date) {
  const dated = timetables.filter(hasPeriod)
    .sort((a, b) => (a.validFrom || '').localeCompare(b.validFrom || ''));
  const hit = dated.find((t) => (!t.validFrom || t.validFrom <= date) && (!t.validTo || date <= t.validTo));
  if (hit) return hit;
  if (dated.length) {
    const next = dated.find((t) => t.validFrom && date < t.validFrom) || dated[dated.length - 1];
    return { ...next, isBreak: true };
  }
  const active = timetables.find((t) => t.id === settings?.activeTimetableId);
  if (!active) throw new Error(`時間割 "${settings?.activeTimetableId}" が見つかりません。`);
  return active;
}

/**
 * 「日付 → その日の時間割」の関数を作る。
 * 週や月をまとめて表示するとき、データベースを読むのが 1 回ですむ。
 * 例）const pick = await loadTimetablePicker();  pick('2027-01-08')
 */
export async function loadTimetablePicker() {
  const [all, settings] = await Promise.all([db.getAll('timetables'), db.get('settings', 'app')]);
  return (date) => chooseTimetable(all, settings, date);
}

/** その日に使う「基本の時間割」を 1 つ選ぶ */
export async function pickTimetable(date) {
  return (await loadTimetablePicker())(date);
}

/** 今日よりあとまで使う時間割（今の学期と、これからの学期）を、始まる順に返す */
export function currentAndUpcoming(timetables, date) {
  return timetables.filter((t) => !t.validTo || date <= t.validTo)
    .sort((a, b) => (a.validFrom || '').localeCompare(b.validFrom || ''));
}

/** いちばん後ろの学期の終わりの日。期間のある時間割がなければ null */
export function lastTermEnd(timetables) {
  return timetables.map((t) => t.validTo).filter(Boolean).sort().pop() || null;
}

/** あるクラスの、いちばん後ろの学期での最後の授業日。期間のある時間割がなければ null */
export function classEnd(timetables, classId) {
  const end = lastTermEnd(timetables);
  const last = timetables.find((t) => t.validTo && t.validTo === end);
  return last?.classLastDay?.[classId] || end;
}

/**
 * アプリに入っている時間割（default-data.js）を、タブレットにそろえる。起動のたびに呼ぶ。
 *  ・まだない学期の時間割 → 足す
 *  ・すでにある時間割     → 名前・期間・授業時間・クラスごとの最後の授業日だけそろえる
 *    （コマの中身 days は、同期で直した内容があるかもしれないので書きかえない）
 */
export async function ensureTimetables(defaults) {
  for (const def of defaults) {
    validateTimetable(def);
    const old = await db.get('timetables', def.id);
    if (!old) {
      await db.put('timetables', { ...def, updatedAt: nowIso() });
      console.log(`[timetable] 時間割「${def.name}」を入れました`);
      continue;
    }
    const next = { ...old, name: def.name, validFrom: def.validFrom, validTo: def.validTo };
    if (def.periodTimes) next.periodTimes = def.periodTimes;
    if (def.classLastDay) next.classLastDay = def.classLastDay;
    if (JSON.stringify(next) !== JSON.stringify(old)) {
      await db.put('timetables', next);
      console.log(`[timetable] 時間割「${def.name}」の期間をそろえました`);
    }
  }
}

/**
 * 1日の時間割を作る。
 * 戻り値の例：
 * {
 *   date: '2026-12-09', weekday: 'wed', dayNote: null,
 *   slots: [ { period: 1, kind: 'other', label: '学年会', source: 'base' }, ... ]
 * }
 * source は 'base'（基本の時間割）、'override'（その日だけの変更）、
 *           'holiday'（祝日）、'break'（学期の間）、'ended'（そのクラスの授業が終わった）のどれか。
 * 授業時間が分かっているコマには time: ['8:40', '9:30'] も付く。
 */
export async function getDaySchedule(date, opts = {}) {
  const timetable = opts.timetable || await pickTimetable(date);
  const overrides = opts.overrides || await db.getAllByIndex('overrides', 'date', date);
  const weekday = weekdayOf(date);

  // 1) 基本の時間割をコピー
  let slots = (timetable.days[weekday] || []).map((s, i) => ({ ...s, period: i + 1, source: 'base' }));
  let dayNote = null;

  // 1') もう授業が終わったクラス（入試前日で終わる3年生など）のコマは「空き」にする
  slots = slots.map((s) => {
    const last = s.kind === 'lesson' ? timetable.classLastDay?.[s.classId] : null;
    return last && date > last ? { period: s.period, kind: 'free', source: 'ended' } : s;
  });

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
  } else if (timetable.isBreak) {
    // 2'') 学期の間（冬休みなど）も授業なし。補習などは、コマごとの変更で入れられる
    if (slots.length) dayNote = BREAK_LABEL; // 土日には出さない
    slots = slots.map((s) => ({ period: s.period, kind: 'none', label: BREAK_LABEL, source: 'break' }));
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

  // 4) 授業時間（はじまり・おわり）を付ける
  const times = timetable.periodTimes?.[weekday];
  if (times) slots = slots.map((s) => (times[s.period - 1] ? { ...s, time: times[s.period - 1] } : s));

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
  const pick = await loadTimetablePicker();
  const result = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = await getDaySchedule(d, { timetable: pick(d), overrides: allOverrides.filter((o) => o.date === d) });
    for (const s of day.slots) {
      if (s.kind === 'lesson' && s.classId === classId) result.push({ date: d, period: s.period });
    }
  }
  return result;
}
