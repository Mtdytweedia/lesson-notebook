// =============================================================
// sheets-format.js  ―  タブレットのデータ ⇔ スプレッドシートの表
// -------------------------------------------------------------
// タブレットに保存しているデータを、スプレッドシートの「行と列」に
// 直したり、その逆をしたりする関数を集めています。
//
// 家で直せるシート（同期のときにタブレットへ取り込む）
//   時間割 / 臨時変更 / 予定_クラス
// 見るだけのシート（タブレットから送るだけ。直しても取り込まない）
//   単元一覧_1年 / 単元一覧_3年 / 授業記録 / 進度 / 使い方
//
// このファイルはブラウザの機能を使わないので、node でテストできます。
// =============================================================

import { EVENT_PRESETS, lessonId, randomId } from '../schema.js';

// シートの名前（スプレッドシートの下のタブ）
export const SHEET = {
  howto: '使い方',
  // 時間割は学期ごとに 1 枚。2期は最初の版からある「時間割」のまま使う（すでに同期した人のシートを変えないため）
  timetable: (tt) => (tt.id === '2026-2' ? '時間割' : `時間割_${tt.name}`),
  overrides: '臨時変更',
  lessons: '授業記録',
  progress: '進度',
  curriculum: (grade) => `単元一覧_${grade}年`,
  plan: (classId) => `予定_${classId}`,
};

/** 時間割のシートの列（左から） */
export const TT_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const TT_DAY_LABELS = ['月', '火', '水', '木', '金', '土'];

export const FREE_WORD = '空き';
export const NONE_WORD = 'なし';

// -------------------------------------------------------------
// 小さな道具
// -------------------------------------------------------------

/** セルの文字をそろえる（全角数字→半角、前後の空白を取る） */
export function cellText(v) {
  return String(v ?? '').normalize('NFKC').trim();
}

/**
 * いろいろな書き方の日付を "YYYY-MM-DD" にする。読めなければ null。
 * 例）2026-12-9 / 2026/12/09 / 2026年12月9日 / 2026/12/09(水)
 */
export function normDate(v) {
  const m = /^(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/.exec(cellText(v));
  if (!m) return null;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 「固定するコマ」の書き方を lessonId（"2026-12-15_p2"）にする。読めなければ null。
 * 例）2026-12-15_p2 / 2026/12/15 2 / 2026/12/15 2時間目
 */
export function normLessonRef(v) {
  const t = cellText(v);
  if (!t) return null;
  const date = normDate(t);
  const m = /(?:_p|\s|日)\s*(\d{1,2})\s*(?:時間目|限)?\s*$/.exec(t);
  if (!date || !m) return null;
  return lessonId(date, Number(m[1]));
}

/** クラスを名前か id で探すための表を作る */
export function makeClassFinder(classes) {
  const map = new Map();
  for (const c of classes) {
    map.set(cellText(c.id), c.id);
    map.set(cellText(c.name), c.id);
  }
  return (text) => map.get(cellText(text)) || null;
}

// -------------------------------------------------------------
// 時間割の 1 コマ ⇔ セルの文字
// -------------------------------------------------------------

/** コマを、比べるための決まった形にする（余分な項目を落とす） */
export function canonSlot(slot) {
  if (!slot) return { kind: 'none' };
  if (slot.kind === 'lesson') return { kind: 'lesson', classId: slot.classId };
  if (slot.kind === 'other') return { kind: 'other', label: slot.label };
  if (slot.kind === 'free') return { kind: 'free' };
  return { kind: 'none' };
}

/** コマ → セルの文字 */
export function slotToCell(slot, classes) {
  if (!slot) return '';
  if (slot.kind === 'lesson') return classes.find((c) => c.id === slot.classId)?.name || slot.classId;
  if (slot.kind === 'other') return slot.label || '';
  if (slot.kind === 'free') return FREE_WORD;
  return NONE_WORD;
}

/** セルの文字 → コマ。空のセルは「なし」 */
export function cellToSlot(text, findClass) {
  const t = cellText(text);
  if (!t || t === NONE_WORD || t === 'ー' || t === '-') return { kind: 'none' };
  if (t === FREE_WORD || t === '空') return { kind: 'free' };
  const classId = findClass(t);
  if (classId) return { kind: 'lesson', classId };
  return { kind: 'other', label: t };
}

// -------------------------------------------------------------
// 基本の時間割
// -------------------------------------------------------------

/** 時間割（timetable レコード）→ 比べる形 { days: { mon: [...], ... } } */
export function canonTimetable(tt) {
  const days = {};
  for (const wd of TT_DAYS) {
    const slots = (tt?.days?.[wd] || []).map(canonSlot);
    while (slots.length && slots[slots.length - 1].kind === 'none') slots.pop(); // 後ろの「なし」は省く
    days[wd] = slots;
  }
  return { days };
}

/** 時間割 → シートの行 */
export function timetableToRows(tt, classes) {
  const c = canonTimetable(tt);
  const maxP = Math.max(6, ...TT_DAYS.map((wd) => c.days[wd].length));
  const rows = [['時限', ...TT_DAY_LABELS]];
  for (let p = 1; p <= maxP; p++) {
    rows.push([String(p), ...TT_DAYS.map((wd) => {
      const s = c.days[wd][p - 1];
      return s ? slotToCell(s, classes) : '';
    })]);
  }
  return rows;
}

/** シートの行 → 比べる形の時間割。読めないところがあれば errors に入れる */
export function rowsToTimetable(rows, classes, title = '時間割') {
  const findClass = makeClassFinder(classes);
  const errors = [];
  const header = (rows[0] || []).map(cellText);
  // 曜日の列がどこにあるかを見出しで探す（列を入れかえられても読めるように）
  const colOf = {};
  TT_DAYS.forEach((wd, i) => {
    const col = header.findIndex((h) => h === TT_DAY_LABELS[i] || h === `${TT_DAY_LABELS[i]}曜` || h === `${TT_DAY_LABELS[i]}曜日`);
    if (col >= 0) colOf[wd] = col;
  });
  if (colOf.mon === undefined || colOf.fri === undefined) {
    errors.push(`「${title}」シートの 1 行目に「月」～「金」の見出しが見つかりません。1 行目は「時限, 月, 火, 水, 木, 金, 土」にしてください。`);
    return { value: null, errors };
  }
  const days = {};
  for (const wd of TT_DAYS) {
    const col = colOf[wd];
    const slots = col === undefined ? [] : rows.slice(1).map((r) => cellToSlot(r[col], findClass));
    while (slots.length && slots[slots.length - 1].kind === 'none') slots.pop();
    days[wd] = slots;
  }
  return { value: { days }, errors };
}

/** 比べる形の時間割を、もとの timetable レコードに書き戻す（日曜などシートにない部分は残す） */
export function applyTimetable(record, canonTt) {
  const days = { ...record.days };
  for (const wd of TT_DAYS) days[wd] = canonTt.days[wd].map((s) => ({ ...s }));
  return { ...record, days };
}

// -------------------------------------------------------------
// 臨時変更（その日だけの時間割変更）
// -------------------------------------------------------------

const OV_HEADER = ['日付', '時限（0＝1日全部）', '内容（クラス名・空き・なし・行事名など）', '理由'];

/** 臨時変更 1 件 → 比べる形 */
export function canonOverride(o) {
  const slot = o.period === 0
    ? { kind: 'none', label: o.slot?.label || o.reason || '時間割変更' }
    : canonSlot(o.slot);
  return { date: o.date, period: o.period, slot, reason: o.reason || '' };
}

export function overridesToRows(list, classes) {
  const rows = [OV_HEADER];
  [...list].sort((a, b) => (a.date + String(a.period).padStart(2, '0')).localeCompare(b.date + String(b.period).padStart(2, '0')))
    .forEach((o) => {
      const c = canonOverride(o);
      rows.push([c.date, String(c.period), c.period === 0 ? c.slot.label : slotToCell(c.slot, classes), c.reason]);
    });
  return rows;
}

/** シートの行 → Map(id → 比べる形の臨時変更) */
export function rowsToOverrides(rows, classes) {
  const findClass = makeClassFinder(classes);
  const errors = [];
  const value = new Map();
  rows.slice(1).forEach((r, i) => {
    const rowNo = i + 2; // シートの行番号（1 行目は見出し）
    if (!r.some((v) => cellText(v))) return; // 空の行は飛ばす
    const date = normDate(r[0]);
    const periodText = cellText(r[1]);
    const period = periodText === '' ? NaN : Number(periodText.replace(/(時間目|限)$/, ''));
    if (!date) { errors.push(`「臨時変更」シート ${rowNo} 行目：日付「${cellText(r[0])}」が読めません（例：2026/12/10）`); return; }
    if (!Number.isInteger(period) || period < 0 || period > 12) { errors.push(`「臨時変更」シート ${rowNo} 行目：時限「${periodText}」が読めません（0～12 の数）`); return; }
    const content = cellText(r[2]);
    const slot = period === 0
      ? { kind: 'none', label: content || cellText(r[3]) || '時間割変更' }
      : cellToSlot(content, findClass);
    const id = lessonId(date, period); // overrideId と同じ形
    if (value.has(id)) { errors.push(`「臨時変更」シート ${rowNo} 行目：${date} の ${period} 時限が 2 回書かれています`); return; }
    value.set(id, { date, period, slot, reason: cellText(r[3]) });
  });
  return { value, errors };
}

/** 比べる形 → overrides のレコード */
export function overrideRecord(id, c, updatedAt) {
  return { id, date: c.date, period: c.period, slot: { ...c.slot }, reason: c.reason || '', updatedAt };
}

// -------------------------------------------------------------
// 単元一覧（見るだけ）
// -------------------------------------------------------------

/** 項目の短い呼び名。例）「1-2-3 加法と減法」（章末は「1-末-1」） */
export function itemLabel(item) {
  if (!item) return '';
  return `${item.chapterNo}-${item.sectionNo ?? '末'}-${item.itemNo} ${item.itemTitle}`;
}
export function chapterLabel(item) {
  return item ? `${item.chapterNo}章 ${item.chapterTitle}` : '';
}

export function curriculumToRows(curriculum) {
  const rows = [['項目ID（予定シートで使う）', '章', '節', '項', '計画時数', '学習内容', '指導時期（3学期制）']];
  for (const it of curriculum.items) {
    rows.push([
      it.id, chapterLabel(it),
      it.sectionNo == null ? '章末' : `${it.sectionNo}節 ${it.sectionTitle || ''}`,
      itemLabel(it), String(it.plannedHours), (it.contents || []).join(' / '), it.period3term || '',
    ]);
  }
  return rows;
}

// -------------------------------------------------------------
// 予定の列（planQueue）
// -------------------------------------------------------------

const PLAN_HEADER = ['順番', '種類（項目・行事・飛ばした）', '項目ID', '章', '項', '何時間目', '行事', '固定するコマ（例 2026/12/15 2）', '実施した授業', '枠ID（さわらない）'];
export const PLAN_KIND_WORDS = ['項目', '行事', '飛ばした'];

/** 予定の列 → 比べる形（part/parts は並びから決まるので入れない） */
export function canonPlan(q) {
  const entries = (q?.entries || []).map((e) => (e.kind === 'event'
    ? { entryId: e.entryId, kind: 'event', eventId: e.eventId }
    : { entryId: e.entryId, kind: 'item', itemId: e.itemId }));
  const skippedItemIds = [...(q?.skippedItemIds || [])].sort();
  const pins = {};
  for (const k of Object.keys(q?.pins || {}).sort()) pins[k] = q.pins[k];
  return { entries, skippedItemIds, pins };
}

/**
 * 予定の列 → シートの行
 * @param {object} q          planQueue
 * @param {Map} itemsById     項目 id → 単元一覧の項目
 * @param {Map} doneByEntry   枠 id → 実施した授業（lessonId）
 */
export function planToRows(q, itemsById, doneByEntry = new Map()) {
  const rows = [PLAN_HEADER];
  const withParts = assignParts(canonPlan(q).entries);
  const pins = q.pins || {};
  withParts.forEach((e, i) => {
    if (e.kind === 'event') {
      const ev = EVENT_PRESETS.find((p) => p.id === e.eventId);
      rows.push([String(i + 1), '行事', '', '', '', '', ev?.label || e.eventId, pins[e.entryId] || '', doneByEntry.get(e.entryId) || '', e.entryId]);
    } else {
      const it = itemsById.get(e.itemId);
      rows.push([String(i + 1), '項目', e.itemId, chapterLabel(it), itemLabel(it) || '（単元一覧にない項目）', `${e.part}/${e.parts}`, '', pins[e.entryId] || '', doneByEntry.get(e.entryId) || '', e.entryId]);
    }
  });
  for (const itemId of q.skippedItemIds || []) {
    const it = itemsById.get(itemId);
    rows.push(['', '飛ばした', itemId, chapterLabel(it), itemLabel(it), '', '', '', '', '']);
  }
  return rows;
}

/** 同じ項目の枠に「何時間目／全部で何時間」をふり直す */
export function assignParts(entries) {
  const total = new Map();
  for (const e of entries) if (e.kind === 'item') total.set(e.itemId, (total.get(e.itemId) || 0) + 1);
  const seen = new Map();
  return entries.map((e) => {
    if (e.kind !== 'item') return { ...e };
    const n = (seen.get(e.itemId) || 0) + 1;
    seen.set(e.itemId, n);
    return { ...e, part: n, parts: total.get(e.itemId) };
  });
}

/** 行事の名前（または id）→ EVENT_PRESETS の id */
function findEventId(text) {
  const t = cellText(text);
  return EVENT_PRESETS.find((p) => p.label === t || p.id === t)?.id || null;
}

/**
 * シートの行 → 比べる形の予定の列
 * ・「順番」の数の小さい順に並べる（3.5 のように書けば 3 と 4 の間に入る）
 * ・「順番」が空の行は、すぐ上の行のあとに置く
 * ・行をコピーして枠 ID が重なったら、新しい枠 ID をつける
 */
export function rowsToPlan(rows, sheetTitle, itemsById) {
  const errors = [];
  const list = [];
  const skipped = new Set();
  const pins = {};
  const usedIds = new Set();
  let lastKey = 0;

  rows.slice(1).forEach((r, i) => {
    const rowNo = i + 2;
    if (!r.some((v) => cellText(v))) return;
    const at = `「${sheetTitle}」シート ${rowNo} 行目`;
    const orderText = cellText(r[0]);
    const key = orderText !== '' && Number.isFinite(Number(orderText)) ? Number(orderText) : lastKey;
    lastKey = key;
    let kindWord = cellText(r[1]);
    const itemId = cellText(r[2]);
    if (!kindWord) kindWord = itemId ? '項目' : (cellText(r[6]) ? '行事' : '');

    if (kindWord === '飛ばした' || kindWord === '飛ばす') {
      if (!itemsById.has(itemId)) { errors.push(`${at}：項目ID「${itemId}」が単元一覧にありません`); return; }
      skipped.add(itemId);
      return;
    }

    let entryId = cellText(r[9]);
    if (!entryId || usedIds.has(entryId)) entryId = randomId('e');
    usedIds.add(entryId);

    let entry;
    if (kindWord === '項目') {
      if (!itemsById.has(itemId)) { errors.push(`${at}：項目ID「${itemId}」が単元一覧にありません（「単元一覧」シートの A 列からコピーしてください）`); return; }
      entry = { entryId, kind: 'item', itemId };
    } else if (kindWord === '行事') {
      const eventId = findEventId(r[6]);
      if (!eventId) { errors.push(`${at}：行事「${cellText(r[6])}」は選べる行事にありません（${EVENT_PRESETS.map((p) => p.label).join('・')}）`); return; }
      entry = { entryId, kind: 'event', eventId };
    } else {
      errors.push(`${at}：種類「${kindWord}」が読めません（項目・行事・飛ばした のどれか）`);
      return;
    }

    const pinText = cellText(r[7]);
    if (pinText) {
      const ref = normLessonRef(pinText);
      if (!ref) { errors.push(`${at}：固定するコマ「${pinText}」が読めません（例：2026/12/15 2）`); return; }
      pins[entryId] = ref;
    }
    list.push({ key, entry });
  });

  list.sort((a, b) => a.key - b.key); // 同じ数どうしは元の順のまま（安定ソート）
  const entries = list.map((x) => x.entry);
  // 飛ばしたのに枠が残っている項目は、飛ばしたことにしない（枠があるほうを優先）
  for (const e of entries) if (e.kind === 'item') skipped.delete(e.itemId);
  const sortedPins = {};
  for (const k of Object.keys(pins).sort()) sortedPins[k] = pins[k];
  return { value: { entries, skippedItemIds: [...skipped].sort(), pins: sortedPins }, errors };
}

/**
 * 比べる形の予定の列を planQueue レコードに書き戻す。
 * 予定機能が枠に足したほかの項目（メモなど）は、枠 ID が同じなら残す。
 */
export function applyPlan(record, canonQ, updatedAt) {
  const oldById = new Map((record?.entries || []).map((e) => [e.entryId, e]));
  const entries = assignParts(canonQ.entries).map((e) => {
    const old = oldById.get(e.entryId);
    const merged = { ...(old || {}), ...e };
    if (e.kind === 'event') { delete merged.itemId; delete merged.part; delete merged.parts; }
    else delete merged.eventId;
    return merged;
  });
  return { ...(record || {}), entries, skippedItemIds: [...canonQ.skippedItemIds], pins: { ...canonQ.pins }, updatedAt };
}

// -------------------------------------------------------------
// 授業記録・進度（見るだけ）
// -------------------------------------------------------------

/** セルに入れる文字が数式として読まれないようにする（= + - @ で始まる文字の前に ' を付ける） */
export function safeText(v) {
  const s = String(v ?? '');
  return /^[=+\-@]/.test(s) ? `'${s}` : s;
}

/**
 * 授業記録の表
 * @param {Array} lessons
 * @param {object} ctx { classes, entryInfo: Map(entryId → {itemId}), itemsById, folderLinks: Map(lessonId → url) }
 */
export function lessonsToRows(lessons, ctx) {
  const rows = [['日付', '時限', 'クラス', '実施', 'この時間の内容', '行事', 'メモ', '手書き', '写真', 'ドライブ']];
  const sorted = [...lessons].sort((a, b) => (a.date === b.date ? a.period - b.period : a.date.localeCompare(b.date)));
  for (const l of sorted) {
    const cls = ctx.classes.find((c) => c.id === l.classId);
    const content = (l.queueEntryIds || []).map((eid) => {
      const info = ctx.entryInfo.get(eid);
      if (!info) return '';
      if (info.kind === 'event') return EVENT_PRESETS.find((p) => p.id === info.eventId)?.label || '';
      return itemLabel(ctx.itemsById.get(info.itemId)) || info.itemId;
    }).filter(Boolean).join(' / ');
    const ev = l.eventId ? (EVENT_PRESETS.find((p) => p.id === l.eventId)?.label || l.eventId) : '';
    const link = ctx.folderLinks.get(l.id) || '';
    rows.push([
      l.date, l.period, safeText(cls?.name || l.classId),
      l.status === 'done' ? '✓' : (l.status === 'cancelled' ? 'しなかった' : 'まだ'),
      safeText(content), safeText(ev), safeText(l.memo || ''),
      (l.inkIds || []).length, (l.photoIds || []).length,
      link ? `=HYPERLINK("${link}","開く")` : '',
    ]);
  }
  return rows;
}

/**
 * 進度の表（クラス × 章）：計画時数・実際の時数・差・残りの枠
 * 実際の時数＝その章の項目の枠を含む「実施した」授業の数
 */
export function progressToRows({ classes, queues, curricula, lessons }) {
  const rows = [['クラス', '章', '計画時数', '実際の時数', '差（実際－計画）', 'まだの予定（コマ）', '飛ばした項目']];
  for (const cls of classes) {
    if (!cls.tracksProgress || !cls.grade) continue;
    const cur = curricula.find((c) => c.grade === cls.grade);
    if (!cur) continue;
    const q = queues.find((x) => x.classId === cls.id) || { entries: [], skippedItemIds: [] };
    const itemsById = new Map(cur.items.map((it) => [it.id, it]));
    const entryChapter = new Map();
    for (const e of q.entries || []) if (e.kind === 'item' && itemsById.has(e.itemId)) entryChapter.set(e.entryId, itemsById.get(e.itemId).chapterNo);

    const done = lessons.filter((l) => l.classId === cls.id && l.status === 'done');
    const doneEntryIds = new Set(done.flatMap((l) => l.queueEntryIds || []));
    const chapters = [...new Map(cur.items.map((it) => [it.chapterNo, it])).values()];
    for (const ch of chapters) {
      const planned = ch.chapterHours ?? cur.items.filter((it) => it.chapterNo === ch.chapterNo).reduce((s, it) => s + (it.plannedHours || 0), 0);
      // 使い始める前に終わっていた項目（priorItemIds）は、計画どおりの時数で数える
      const prior = (q.priorItemIds || []).map((id) => itemsById.get(id)).filter((it) => it?.chapterNo === ch.chapterNo)
        .reduce((sum, it) => sum + (it.plannedHours || 0), 0);
      const actual = prior + done.filter((l) => (l.queueEntryIds || []).some((eid) => entryChapter.get(eid) === ch.chapterNo)).length;
      const remaining = (q.entries || []).filter((e) => entryChapter.get(e.entryId) === ch.chapterNo && !doneEntryIds.has(e.entryId)).length;
      const skippedCount = (q.skippedItemIds || []).filter((id) => itemsById.get(id)?.chapterNo === ch.chapterNo).length;
      rows.push([cls.name, chapterLabel(ch), planned, actual, actual - planned, remaining, skippedCount || '']);
    }
  }
  return rows;
}

/** 「使い方」シートの文 */
export function howtoRows(appUrl) {
  return [
    ['授業ノート　同期用スプレッドシート'],
    ['このファイルは、タブレットの「授業ノート」アプリが作りました。'],
    [''],
    ['■ 家で直して、タブレットに取り込めるシート'],
    ['時間割', '基本の時間割。学期ごとに 1 枚あります（「時間割」は 2026年2期、「時間割_2026年3期」は 3期）。セルを押すと出る ▼ からクラス・空き・なし を選べます。会議などはそのまま文字で書きます。'],
    ['臨時変更', 'その日だけの変更。1 行に 1 コマ。「時限」を 0 にすると、その日全体（行事・休みなど）になり、内容に行事名を書きます。行を消すと変更も消えます。'],
    ['予定_クラス', '授業の予定の順番。行を並べかえるか、「順番」の数を変えて（例 3.5）順番を変えられます。行を消すと、その 1 コマ分の予定が消えます。'],
    ['', '1 コマ増やすときは、行をコピーして貼り付けます（枠ID はそのままで大丈夫です）。テスト返しなどは、種類を「行事」にして、行事の列で選びます。'],
    ['', '項目を飛ばすときは、種類を「飛ばした」にします。'],
    [''],
    ['■ 見るだけのシート（ここを直しても、タブレットには入りません）'],
    ['授業記録', '実施した授業の一覧。「ドライブ」の列から、その授業の手書きと写真のフォルダを開けます。'],
    ['進度', 'クラスごと・章ごとの、計画時数と実際の時数の差。'],
    ['単元一覧', '項目ID の一覧。予定シートに項目を足すときは、ここの項目ID をコピーします。'],
    [''],
    ['■ 取り込むタイミング'],
    ['タブレットで「同期する」を押すと、ここで直した内容がタブレットに入ります。'],
    ['タブレットと家の両方で同じところを直していたら、あとから直したほうが使われます。'],
    ['シートの名前や 1 行目の見出しは変えないでください。'],
    [''],
    ['アプリ', appUrl || ''],
  ];
}
