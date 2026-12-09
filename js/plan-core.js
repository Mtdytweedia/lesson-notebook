// =============================================================
// plan-core.js  ―  予定の列（planQueue）を動かす「計算だけ」の部分
// -------------------------------------------------------------
// ここにはデータベースも画面も出てきません。
// 「列をこう変える」「この列をこのコマに当てはめる」という計算だけです。
// そのため、パソコンの node でもテストできます（tests/plan-core.test.mjs）。
//
// ことばの意味
//   item  … 単元一覧の 1 項目（教科書の「項」）。plannedHours 時間扱い
//   entry … 予定の列の「1 コマ分の枠」。2 時間扱いの項目なら枠が 2 つ並ぶ
//   queue … クラスごとの枠の並び（planQueues ストアの 1 件）
//   occurrence … そのクラスの授業がある 1 コマ（{ date, period }）
//
// 大事な考え方
//   予定には日付を保存しません。「まだ終わっていない枠」を、
//   これからの授業のコマに前から順に当てはめて日付を決めます。
//   だから枠を 1 つ足すと、それ以降が自動で 1 コマずつ下がります。
// =============================================================

/** 枠の ID を作る（重ならないように時刻と乱数を混ぜる） */
export function newEntryId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `e_${Date.now().toString(36)}_${rand}`;
}

/**
 * 単元一覧から、最初の予定の列を作る。
 * 各項目を plannedHours の数だけ並べる（0 時間の項目は並べない）。
 * @param {string} classId  例 '3-2'
 * @param {object} curriculum  curricula ストアの 1 件（items が order 順）
 */
export function buildInitialQueue(classId, curriculum) {
  if (!curriculum || !Array.isArray(curriculum.items)) {
    throw new Error(`${classId}: 単元一覧がありません。設定画面で単元一覧を読み込んでください。`);
  }
  const entries = [];
  for (const item of curriculum.items) {
    const n = Math.round(item.plannedHours);
    for (let k = 1; k <= n; k++) {
      entries.push({ entryId: newEntryId(), kind: 'item', itemId: item.id, part: k, parts: n });
    }
  }
  return {
    classId,
    grade: curriculum.grade,
    entries,
    skippedItemIds: [],
    priorItemIds: [],   // アプリを使い始める前に終わっていた項目（進度の開始位置）
    pins: {},
    updatedAt: null,
  };
}

/** 列をコピーする（元の列を直接書きかえないため） */
function cloneQueue(queue) {
  return {
    ...queue,
    entries: queue.entries.map((e) => ({ ...e })),
    skippedItemIds: [...(queue.skippedItemIds || [])],
    priorItemIds: [...(queue.priorItemIds || [])],
    pins: { ...(queue.pins || {}) },
  };
}

/** ある項目の枠に、1/3・2/3・3/3 のような番号を付け直す */
function renumberParts(entries, itemId) {
  const mine = entries.filter((e) => e.kind === 'item' && e.itemId === itemId);
  mine.forEach((e, i) => { e.part = i + 1; e.parts = mine.length; });
}

/** entryId から列の中の位置を探す。なければエラー */
function indexOfEntry(queue, entryId) {
  const i = queue.entries.findIndex((e) => e.entryId === entryId);
  if (i < 0) throw new Error(`予定の枠 ${entryId} が見つかりません。画面を読み込み直してください。`);
  return i;
}

/**
 * まとめる：その項目の「まだ終わっていない枠」を 1 つ減らす。
 * 例）3 時間扱いを 2 時間で終える。以降の予定は 1 コマずつ上がる。
 * @param {Set<string>} doneIds  記録済みの枠の ID（消さないように守る）
 */
export function shortenItem(queue, itemId, doneIds = new Set()) {
  const q = cloneQueue(queue);
  // 後ろから探して、終わっていない枠を 1 つ消す
  for (let i = q.entries.length - 1; i >= 0; i--) {
    const e = q.entries[i];
    if (e.kind === 'item' && e.itemId === itemId && !doneIds.has(e.entryId)) {
      q.entries.splice(i, 1);
      renumberParts(q.entries, itemId);
      return q;
    }
  }
  throw new Error('この項目には、まだやっていない時間が残っていないので、まとめられません。');
}

/**
 * この時間で項目を終える：その項目の、指定した枠より後ろの枠を全部消す。
 * （「3 時間扱いだけど、この 1 時間で終わった」）
 */
export function finishItemAt(queue, entryId, doneIds = new Set()) {
  const q = cloneQueue(queue);
  const idx = indexOfEntry(q, entryId);
  const target = q.entries[idx];
  if (target.kind !== 'item') throw new Error('行事の枠には使えません。');
  q.entries = q.entries.filter((e, i) =>
    !(i > idx && e.kind === 'item' && e.itemId === target.itemId && !doneIds.has(e.entryId)));
  renumberParts(q.entries, target.itemId);
  return q;
}

/**
 * 分ける（続きにする）：その項目の枠を 1 つ足す。
 * 指定した枠のすぐ後ろに入れるので、以降の予定は 1 コマずつ下がる。
 */
export function extendItem(queue, entryId) {
  const q = cloneQueue(queue);
  const idx = indexOfEntry(q, entryId);
  const target = q.entries[idx];
  if (target.kind !== 'item') throw new Error('行事の枠は分けられません。');
  q.entries.splice(idx + 1, 0, { entryId: newEntryId(), kind: 'item', itemId: target.itemId, part: 0, parts: 0 });
  renumberParts(q.entries, target.itemId);
  return q;
}

/**
 * 飛ばす：その項目の「まだ終わっていない枠」を全部消し、skippedItemIds に入れる。
 * 以降の予定はその分だけ上がる。
 */
export function skipItem(queue, itemId, doneIds = new Set()) {
  const q = cloneQueue(queue);
  q.entries = q.entries.filter((e) => !(e.kind === 'item' && e.itemId === itemId && !doneIds.has(e.entryId)));
  renumberParts(q.entries, itemId);
  if (!q.skippedItemIds.includes(itemId)) q.skippedItemIds.push(itemId);
  return q;
}

/**
 * 飛ばした項目を戻す：単元一覧の順番で正しい位置に、計画時数分の枠を入れ直す。
 * @param {object[]} items  単元一覧の items（order 順）
 */
export function restoreItem(queue, itemId, items) {
  const q = cloneQueue(queue);
  const item = items.find((it) => it.id === itemId);
  if (!item) throw new Error(`単元一覧に ${itemId} がありません。`);
  q.skippedItemIds = q.skippedItemIds.filter((id) => id !== itemId);
  const already = q.entries.filter((e) => e.kind === 'item' && e.itemId === itemId).length;
  const n = Math.max(0, Math.round(item.plannedHours) - already);
  if (n === 0) return q;
  // この項目より order が大きい項目の最初の枠の前に入れる
  const orderOf = Object.fromEntries(items.map((it) => [it.id, it.order]));
  let pos = q.entries.findIndex((e) => e.kind === 'item' && orderOf[e.itemId] > item.order);
  // すでにこの項目の枠が残っていれば、その後ろに足す
  const lastSame = q.entries.map((e) => e.kind === 'item' && e.itemId === itemId).lastIndexOf(true);
  if (lastSame >= 0) pos = lastSame + 1;
  if (pos < 0) pos = q.entries.length;
  const add = [];
  for (let k = 0; k < n; k++) add.push({ entryId: newEntryId(), kind: 'item', itemId, part: 0, parts: 0 });
  q.entries.splice(pos, 0, ...add);
  renumberParts(q.entries, itemId);
  return q;
}

/**
 * 行事などを入れる（繰り下げ）：指定した枠の前に行事の枠を入れる。
 * beforeEntryId が null なら列の最後に入れる。
 * 以降の予定は自動で 1 コマずつ下がる。
 */
export function insertEvent(queue, beforeEntryId, eventId) {
  const q = cloneQueue(queue);
  const entry = { entryId: newEntryId(), kind: 'event', eventId };
  if (beforeEntryId) q.entries.splice(indexOfEntry(q, beforeEntryId), 0, entry);
  else q.entries.push(entry);
  return q;
}

/** 行事の枠を取り消す（以降の予定は 1 コマずつ上がる） */
export function removeEvent(queue, entryId, doneIds = new Set()) {
  const q = cloneQueue(queue);
  const idx = indexOfEntry(q, entryId);
  if (q.entries[idx].kind !== 'event') throw new Error('この枠は行事ではありません。');
  if (doneIds.has(entryId)) throw new Error('記録済みの行事は取り消せません。先に記録のチェックを外してください。');
  q.entries.splice(idx, 1);
  return q;
}

/**
 * 進度の開始位置を決める：この項目より前の項目は「アプリを使う前に終わった」ことにする。
 * 記録済みの枠がある項目は消さない。
 */
export function setStartItem(queue, itemId, items, doneIds = new Set()) {
  const q = cloneQueue(queue);
  const start = items.find((it) => it.id === itemId);
  if (!start) throw new Error(`単元一覧に ${itemId} がありません。`);
  const before = new Set(items.filter((it) => it.order < start.order).map((it) => it.id));
  const hasDone = new Set(q.entries.filter((e) => doneIds.has(e.entryId) && e.kind === 'item').map((e) => e.itemId));
  q.entries = q.entries.filter((e) => !(e.kind === 'item' && before.has(e.itemId) && !hasDone.has(e.itemId)));
  q.priorItemIds = [...before].filter((id) => !hasDone.has(id) && !q.skippedItemIds.includes(id));
  // 開始位置より後ろの項目で、前に「使う前に終わった」にしていたものは列に戻す
  const prior = new Set(q.priorItemIds);
  const missing = items.filter((it) => !before.has(it.id) && !prior.has(it.id)
    && !q.skippedItemIds.includes(it.id)
    && !q.entries.some((e) => e.kind === 'item' && e.itemId === it.id));
  let result = q;
  for (const it of missing) result = restoreItem(result, it.id, items);
  return result;
}

/**
 * 予定の列を、授業のコマに当てはめる。
 * @param {object}   queue        予定の列
 * @param {object[]} lessons      このクラスの授業記録（lessons ストア）
 * @param {object[]} occurrences  このクラスの授業のコマ（日付・時限の順）。開始点より後のものだけ渡す
 * @returns {{ assigned: Map<string, object>, doneIds: Set<string>, remaining: object[], overflow: object[] }}
 *   assigned … lessonId → 枠（予定）
 *   remaining … まだ終わっていない枠
 *   overflow … コマが足りずに当てはまらなかった枠（学期内に入りきらない分）
 */
export function assignQueue(queue, lessons, occurrences) {
  const doneIds = doneEntryIds(lessons);
  const remaining = queue.entries.filter((e) => !doneIds.has(e.entryId));
  const recordById = Object.fromEntries(lessons.map((r) => [r.id, r]));
  const assigned = new Map();
  let i = 0;
  for (const occ of occurrences) {
    if (i >= remaining.length) break;
    const id = `${occ.date}_p${occ.period}`;
    const rec = recordById[id];
    if (rec && (rec.status === 'cancelled' || rec.status === 'done')) continue; // しなかった・記録済みのコマは飛ばす
    assigned.set(id, remaining[i]);
    i++;
  }
  return { assigned, doneIds, remaining, overflow: remaining.slice(i) };
}

/** 記録済み（done）の授業に入っている枠の ID をまとめる */
export function doneEntryIds(lessons) {
  const ids = new Set();
  for (const r of lessons) {
    if (r.status === 'done') (r.queueEntryIds || []).forEach((id) => ids.add(id));
  }
  return ids;
}

/**
 * 予定を当てはめ始める位置（これより後のコマに当てはめる）。
 * いちばん新しい「記録済み」の授業の次から。記録がなければ今日から。
 * @returns {{ date: string, period: number }}  このコマ「より後」が対象（period 0 ならその日の全部）
 */
export function startPoint(lessons, todayStr) {
  const done = lessons.filter((r) => r.status === 'done');
  if (!done.length) return { date: todayStr, period: 0 };
  done.sort((a, b) => (a.date === b.date ? a.period - b.period : (a.date < b.date ? -1 : 1)));
  const last = done[done.length - 1];
  return { date: last.date, period: last.period };
}

/** コマが開始位置より後ろか */
export function isAfter(occ, start) {
  return occ.date > start.date || (occ.date === start.date && occ.period > start.period);
}

/**
 * 単元（章）ごとの時数をまとめる。
 * 計画 … 単元一覧の計画時数の合計
 * 実施 … 記録済みの授業の数（アプリを使う前に終わった項目は計画どおりとして数える）
 * 残り … まだ終わっていない枠の数
 * 見込み … 実施＋残り。差 ＝ 見込み − 計画（＋なら計画より多い）
 */
export function chapterSummary(queue, items, lessons) {
  const itemById = Object.fromEntries(items.map((it) => [it.id, it]));
  const entryById = Object.fromEntries(queue.entries.map((e) => [e.entryId, e]));
  const doneIds = doneEntryIds(lessons);
  const chapters = new Map();
  const chap = (it) => {
    if (!chapters.has(it.chapterNo)) {
      chapters.set(it.chapterNo, {
        chapterNo: it.chapterNo, chapterTitle: it.chapterTitle,
        planned: 0, actual: 0, prior: 0, remaining: 0, skippedItems: 0, totalItems: 0,
      });
    }
    return chapters.get(it.chapterNo);
  };
  for (const it of items) {
    const c = chap(it);
    c.planned += it.plannedHours;
    c.totalItems++;
    if ((queue.skippedItemIds || []).includes(it.id)) c.skippedItems++;
    if ((queue.priorItemIds || []).includes(it.id)) { c.prior += it.plannedHours; c.actual += it.plannedHours; }
  }
  // 記録済みの授業：1 コマ＝1 時間として、その授業の最初の枠の章に数える
  for (const r of lessons) {
    if (r.status !== 'done') continue;
    const e = (r.queueEntryIds || []).map((id) => entryById[id]).find((x) => x && x.kind === 'item');
    const it = e && itemById[e.itemId];
    if (it) chap(it).actual++;
  }
  for (const e of queue.entries) {
    if (doneIds.has(e.entryId) || e.kind !== 'item') continue;
    const it = itemById[e.itemId];
    if (it) chap(it).remaining++;
  }
  return [...chapters.values()]
    .sort((a, b) => a.chapterNo - b.chapterNo)
    .map((c) => ({ ...c, expected: c.actual + c.remaining, diff: c.actual + c.remaining - c.planned }));
}

/** 枠の表示用の文字（例：title '1章 正の数・負の数'、detail '0より小さい数（1/2）'） */
export function describeEntry(entry, itemById, eventLabels = {}) {
  if (!entry) return null;
  if (entry.kind === 'event') {
    return { kind: 'event', title: eventLabels[entry.eventId] || '行事', detail: '', item: null };
  }
  const it = itemById[entry.itemId];
  if (!it) return { kind: 'item', title: '（単元一覧にない項目）', detail: entry.itemId, item: null };
  const sec = it.sectionNo ? `${it.sectionNo}節 ${it.sectionTitle} › ` : '章末 › ';
  return {
    kind: 'item',
    title: `${it.chapterNo}章 ${it.chapterTitle}`,
    detail: `${it.itemTitle}${entry.parts > 1 ? `（${entry.part}/${entry.parts}）` : ''}`,
    section: `${sec}${it.itemNo ? `${it.itemNo} ` : ''}${it.itemTitle}`,
    item: it,
  };
}
