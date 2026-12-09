// =============================================================
// plan.js  ―  予定機能（データベースとつなぐ部分）
// -------------------------------------------------------------
// 計算そのものは plan-core.js にあります。ここでは
//   ・データベースから時間割・単元一覧・授業記録・予定の列を読む
//   ・これからの授業のコマに予定を当てはめる
//   ・まとめる／分ける／飛ばす／行事を入れる などの操作を保存する
// をします。画面（app.js / plan-view.js）からはこのファイルの関数を使います。
//
// 画面スレッドとの約束（変えるときは知らせる）
//   getPlanForRange(from, to)  … その期間の授業ごとの予定・記録
//   setLessonDone(date, period, done) … 「この授業をした」のチェック
// =============================================================

import * as db from './db.js';
import { getDaySchedule } from './timetable.js';
import { today, addDays, nowIso, lessonId, EVENT_PRESETS, splitUnitsByGrade } from './schema.js';
import * as core from './plan-core.js';

/** 行事の id → 名前 */
export const EVENT_LABELS = Object.fromEntries(EVENT_PRESETS.map((e) => [e.id, e.label]));

/** 予定を当てはめる最大の日数（学期の終わりが過ぎているときに使う） */
const MAX_DAYS_AHEAD = 200;

// -------------------------------------------------------------
// 単元一覧：まだ読み込んでいなければ、アプリに入っている data/units.json を読む
// -------------------------------------------------------------
export async function ensureCurricula() {
  const list = await db.getAll('curricula');
  if (list.length) return list;
  try {
    return await importBundledUnits();
  } catch (err) {
    // アプリに単元一覧が入っていないときは、設定画面で units.json を選んで読み込んでもらう
    console.warn('[plan] 単元一覧がまだありません', err);
    return [];
  }
}

/**
 * アプリに入っている単元一覧（data/units.json）を読み込んで保存する。
 * 一度読み込めば IndexedDB に入るので、オフライン用のキャッシュ（sw.js）には入れていない。
 */
export async function importBundledUnits() {
  let res;
  try {
    res = await fetch('./data/units.json');
  } catch (err) {
    throw new Error(`アプリの中の単元一覧（data/units.json）を開けませんでした（${err.message}）。一度ネットにつないでアプリを開き直してください。`);
  }
  if (!res.ok) throw new Error(`アプリの中の単元一覧（data/units.json）が見つかりません（${res.status}）。`);
  const records = splitUnitsByGrade(await res.json());
  await db.putMany('curricula', records);
  console.log('[plan] アプリの中の単元一覧を読み込みました', records.map((r) => `${r.grade}年 ${r.items.length}項目`));
  return records;
}

// -------------------------------------------------------------
// 全部読む
// -------------------------------------------------------------

/** 時間割を選ぶ（timetable.js の pickTimetable と同じきまり。データベースを何度も読まないための版） */
function pickTimetableFrom(timetables, settings, date) {
  const inRange = timetables.find((t) => t.validFrom && t.validTo && t.validFrom <= date && date <= t.validTo);
  if (inRange) return inRange;
  const active = timetables.find((t) => t.id === settings.activeTimetableId);
  if (!active) throw new Error(`時間割 "${settings.activeTimetableId}" が見つかりません。`);
  return active;
}

/**
 * 予定に必要なデータを全部読み、予定の列がないクラスには作る。
 */
async function loadAll() {
  const [settings, classes, timetables, overrides, lessons, queues] = await Promise.all([
    db.get('settings', 'app'),
    db.getAll('classes'),
    db.getAll('timetables'),
    db.getAll('overrides'),
    db.getAll('lessons'),
    db.getAll('planQueues'),
  ]);
  if (!settings) throw new Error('設定が見つかりません。アプリを読み込み直してください。');
  const curricula = await ensureCurricula();
  const curByGrade = Object.fromEntries(curricula.map((c) => [c.grade, c]));
  const queueByClass = Object.fromEntries(queues.map((q) => [q.classId, q]));

  // 進度を管理するクラスに予定の列がなければ、単元一覧から作る
  const tracked = classes.filter((c) => c.tracksProgress && c.grade && curByGrade[c.grade])
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (const c of tracked) {
    if (!queueByClass[c.id]) {
      const q = { ...core.buildInitialQueue(c.id, curByGrade[c.grade]), updatedAt: nowIso() };
      await db.put('planQueues', q);
      queueByClass[c.id] = q;
      console.log(`[plan] ${c.name} の予定の列を作りました（${q.entries.length}コマ）`);
    }
  }
  return { settings, classes, tracked, timetables, overrides, lessons, curByGrade, queueByClass };
}

/**
 * すべてのクラスの予定を当てはめる。
 * 戻り値：{ ctx, byClass: { [classId]: { queue, items, itemById, lessons, start, result } } }
 */
export async function computePlans() {
  const ctx = await loadAll();
  const todayStr = today();
  const byClass = {};
  let from = todayStr;
  for (const c of ctx.tracked) {
    const lessons = ctx.lessons.filter((r) => r.classId === c.id);
    const start = core.startPoint(lessons, todayStr);
    if (start.date < from) from = start.date;
    const items = ctx.curByGrade[c.grade].items;
    byClass[c.id] = {
      cls: c, queue: ctx.queueByClass[c.id], items,
      itemById: Object.fromEntries(items.map((it) => [it.id, it])),
      lessons, start, occurrences: [],
    };
  }

  // 学期の終わりまで（過ぎていれば MAX_DAYS_AHEAD 日先まで）、1日ずつ時間割を作ってコマを集める
  const termEnd = ctx.settings.termEnd;
  const to = termEnd && termEnd >= todayStr ? termEnd : addDays(todayStr, MAX_DAYS_AHEAD);
  const overridesByDate = {};
  for (const o of ctx.overrides) (overridesByDate[o.date] ||= []).push(o);
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = await getDaySchedule(d, {
      timetable: pickTimetableFrom(ctx.timetables, ctx.settings, d),
      overrides: overridesByDate[d] || [],
    });
    for (const s of day.slots) {
      if (s.kind !== 'lesson' || !byClass[s.classId]) continue;
      const p = byClass[s.classId];
      const occ = { date: d, period: s.period };
      if (core.isAfter(occ, p.start)) p.occurrences.push(occ);
    }
  }
  for (const p of Object.values(byClass)) {
    p.result = core.assignQueue(p.queue, p.lessons, p.occurrences);
  }
  return { ctx, byClass, to };
}

// -------------------------------------------------------------
// 画面スレッド向け：期間の予定・記録をまとめて返す
// -------------------------------------------------------------

/**
 * from～to（"YYYY-MM-DD"）の授業ごとの予定・記録。
 * 戻り値：{ [lessonId]: { title, detail, kind, classId, entryIds, status } }
 *   status: 'done'（記録済み）/ 'planned'（予定）/ 'cancelled'（しなかった）
 */
export async function getPlanForRange(from, to) {
  const { byClass } = await computePlans();
  const out = {};
  for (const [classId, p] of Object.entries(byClass)) {
    for (const r of p.lessons) {
      if (r.date < from || r.date > to) continue;
      if (r.status === 'cancelled') {
        out[r.id] = { title: 'しなかった', detail: '', kind: 'cancelled', classId, entryIds: [], status: 'cancelled' };
        continue;
      }
      if (r.status !== 'done') continue;
      const entry = (r.queueEntryIds || []).map((id) => p.queue.entries.find((e) => e.entryId === id)).find(Boolean);
      const d = core.describeEntry(entry, p.itemById, EVENT_LABELS)
        || (r.eventId ? { kind: 'event', title: EVENT_LABELS[r.eventId] || '行事', detail: '' } : { kind: 'item', title: '記録済み', detail: '' });
      out[r.id] = { title: d.title, detail: d.detail, kind: d.kind, classId, entryIds: r.queueEntryIds || [], status: 'done' };
    }
    for (const [id, entry] of p.result.assigned) {
      const date = id.slice(0, 10);
      if (date < from || date > to) continue;
      const d = core.describeEntry(entry, p.itemById, EVENT_LABELS);
      out[id] = { title: d.title, detail: d.detail, kind: d.kind, classId, entryIds: [entry.entryId], status: 'planned' };
    }
  }
  return out;
}

// -------------------------------------------------------------
// 授業ページ・1日表示のチェック
// -------------------------------------------------------------

/**
 * 1 コマの予定・記録をくわしく返す（授業ページで使う）。
 * 進度を管理しないクラス（支援学級など）は null。
 */
export async function getLessonPlan(date, period, classId) {
  const plans = await computePlans();
  const p = plans.byClass[classId];
  if (!p) return null;
  const id = lessonId(date, period);
  const record = p.lessons.find((r) => r.id === id) || null;
  let entries = [];
  if (record?.status === 'done') {
    entries = (record.queueEntryIds || []).map((eid) => p.queue.entries.find((e) => e.entryId === eid)).filter(Boolean);
  } else if (p.result.assigned.has(id)) {
    entries = [p.result.assigned.get(id)];
  }
  return {
    classId, record, entries,
    described: entries.map((e) => core.describeEntry(e, p.itemById, EVENT_LABELS)),
    isPlanned: !record || record.status !== 'done',
    nextEntry: p.result.remaining[0] || null,
    queue: p.queue, items: p.items, itemById: p.itemById, doneIds: p.result.doneIds,
  };
}

/**
 * 「この授業をした」のチェック。
 * done=true  … その時間に当てはまっている予定の枠を記録に入れて「実施」にする
 *              （当てはまる枠がないときは、次にやる予定の枠を入れる）
 * done=false … チェックを外す（記録を取り消して「まだ」に戻す）
 */
export async function setLessonDone(date, period, done) {
  if (!done) return clearLessonStatus(date, period);
  return saveLessonStatus(date, period, 'done');
}

/**
 * チェックしたコマより前に、予定が当てはまったまま記録していないコマがあるとき、
 * 先にそれを「した」か「しなかった」にする（予定の順番がずれないようにするため）。
 * 例）12/9 の記録を忘れて 12/10 にチェック → 12/9 を「した」にするか聞く
 */
async function recordEarlierSlots(p, date, period) {
  const target = { date, period };
  const earlier = [...p.result.assigned.entries()]
    .map(([id, entry]) => ({ id, entry, date: id.slice(0, 10), period: Number(id.split('_p')[1]) }))
    .filter((x) => core.isAfter(target, x))
    .sort((a, b) => (a.date === b.date ? a.period - b.period : (a.date < b.date ? -1 : 1)));
  if (!earlier.length) return;
  const list = earlier.slice(0, 5).map((x) => `${Number(x.date.slice(5, 7))}/${Number(x.date.slice(8))} ${x.period}限`).join('、');
  const ok = confirm(`この前の授業で、まだチェックしていないものが ${earlier.length} コマあります（${list}${earlier.length > 5 ? ' など' : ''}）。\n\n予定どおり「した」にしますか？\n［OK］した　［キャンセル］しなかった（予定は後ろへ下げる）`);
  const now = nowIso();
  const records = [];
  for (const x of earlier) {
    const old = (await db.get('lessons', x.id)) || {
      id: x.id, date: x.date, period: x.period, classId: p.cls.id,
      memo: '', inkIds: [], photoIds: [], createdAt: now,
    };
    records.push({
      ...old,
      status: ok ? 'done' : 'cancelled',
      queueEntryIds: ok ? [x.entry.entryId] : [],
      eventId: ok && x.entry.kind === 'event' ? x.entry.eventId : null,
      updatedAt: now,
    });
  }
  await db.putMany('lessons', records);
  // 前のコマを記録したので、当てはめをやり直す
  const fresh = await computePlans();
  p.result = fresh.byClass[p.cls.id].result;
}

/** 「この時間は授業をしなかった」にする。その時間の予定は次の授業へ自動で下がる */
export async function setLessonCancelled(date, period) {
  return saveLessonStatus(date, period, 'cancelled');
}

async function saveLessonStatus(date, period, status) {
  const done = status === 'done';
  const day = await getDaySchedule(date);
  const slot = day.slots.find((s) => s.period === period);
  if (!slot || slot.kind !== 'lesson') throw new Error(`${date} ${period}時間目は授業のコマではありません。`);
  const id = lessonId(date, period);
  const old = (await db.get('lessons', id)) || {
    id, date, period, classId: slot.classId,
    queueEntryIds: [], eventId: null, memo: '',
    inkIds: [], photoIds: [], createdAt: nowIso(),
  };
  const record = { ...old, classId: slot.classId, updatedAt: nowIso() };
  if (done) {
    record.status = 'done';
    const plans = await computePlans();
    const p = plans.byClass[slot.classId];
    if (p) await recordEarlierSlots(p, date, period);
    if (p && !(old.status === 'done' && old.queueEntryIds?.length)) {
      const entry = p.result.assigned.get(id) || p.result.remaining[0] || null;
      record.queueEntryIds = entry ? [entry.entryId] : [];
      record.eventId = entry?.kind === 'event' ? entry.eventId : null;
    }
  } else {
    record.status = 'cancelled';
    record.queueEntryIds = [];
    record.eventId = null;
  }
  await db.put('lessons', record);
  console.log('[plan] 授業記録を保存', record);
  return record;
}

/**
 * 「しなかった」「実施」の記録を取り消して、予定どおりの状態（まだ）に戻す。
 * 手書き・写真がつながっていることがあるので、記録そのものは消さずに status を null にする。
 */
export async function clearLessonStatus(date, period) {
  const id = lessonId(date, period);
  const old = await db.get('lessons', id);
  if (!old) return null;
  const record = { ...old, status: null, queueEntryIds: [], eventId: null, updatedAt: nowIso() };
  await db.put('lessons', record);
  return record;
}

// -------------------------------------------------------------
// 予定の列を変える操作（まとめる・分ける・飛ばす・行事を入れる など）
// -------------------------------------------------------------

/**
 * 予定の列に操作をして保存する共通の入り口。
 * @param {string} classId
 * @param {string} opName   操作の名前（エラー表示用）
 * @param {(queue, info) => queue} fn  plan-core.js の関数を使って新しい列を返す
 */
async function changeQueue(classId, opName, fn) {
  const plans = await computePlans();
  const p = plans.byClass[classId];
  if (!p) throw new Error(`${classId} は進度を管理するクラスではありません。`);
  const next = fn(p.queue, { doneIds: p.result.doneIds, items: p.items });
  next.updatedAt = nowIso();
  await db.put('planQueues', next);
  console.log(`[plan] ${classId}：${opName}`, next);
  return next;
}

export const ops = {
  /** この時間で項目を終える（残りの時間を消して、以降を繰り上げる） */
  finishItemAt: (classId, entryId) =>
    changeQueue(classId, 'この時間で終える', (q, i) => core.finishItemAt(q, entryId, i.doneIds)),
  /** まとめる：1 時間減らす */
  shortenItem: (classId, itemId) =>
    changeQueue(classId, 'まとめる', (q, i) => core.shortenItem(q, itemId, i.doneIds)),
  /** 分ける：1 時間増やす（続きにする） */
  extendItem: (classId, entryId) =>
    changeQueue(classId, '分ける', (q) => core.extendItem(q, entryId)),
  /** 飛ばす */
  skipItem: (classId, itemId) =>
    changeQueue(classId, '飛ばす', (q, i) => core.skipItem(q, itemId, i.doneIds)),
  /** 飛ばした項目を戻す */
  restoreItem: (classId, itemId) =>
    changeQueue(classId, '飛ばした項目を戻す', (q, i) => core.restoreItem(q, itemId, i.items)),
  /** 行事などを入れる（以降を 1 コマずつ繰り下げる） */
  insertEvent: (classId, beforeEntryId, eventId) =>
    changeQueue(classId, `行事を入れる（${EVENT_LABELS[eventId] || eventId}）`, (q) => core.insertEvent(q, beforeEntryId, eventId)),
  /** 行事の枠を取り消す（以降を繰り上げる） */
  removeEvent: (classId, entryId) =>
    changeQueue(classId, '行事を取り消す', (q, i) => core.removeEvent(q, entryId, i.doneIds)),
  /** 進度の開始位置を決める */
  setStartItem: (classId, itemId) =>
    changeQueue(classId, '開始位置', (q, i) => core.setStartItem(q, itemId, i.items, i.doneIds)),
};

/** 予定の列を最初の状態（単元一覧どおり）に作り直す。記録済みの授業がある場合は使えない */
export async function resetQueue(classId) {
  const plans = await computePlans();
  const p = plans.byClass[classId];
  if (!p) throw new Error(`${classId} は進度を管理するクラスではありません。`);
  if (p.result.doneIds.size) throw new Error('記録済みの授業があるので作り直せません。開始位置の変更を使ってください。');
  const cur = plans.ctx.curByGrade[p.cls.grade];
  await db.put('planQueues', { ...core.buildInitialQueue(classId, cur), updatedAt: nowIso() });
}

/** 単元ごとの計画・実施・差（進度画面で使う） */
export async function getProgress(classId) {
  const plans = await computePlans();
  const p = plans.byClass[classId];
  if (!p) return null;
  return {
    cls: p.cls, queue: p.queue, items: p.items, itemById: p.itemById,
    chapters: core.chapterSummary(p.queue, p.items, p.lessons),
    result: p.result, lessons: p.lessons, horizon: plans.to,
  };
}

/** 進度を管理するクラスの一覧 */
export async function trackedClasses() {
  const ctx = await loadAll();
  return ctx.tracked;
}
