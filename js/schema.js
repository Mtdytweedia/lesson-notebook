// =============================================================
// schema.js  ―  データの形（全スレッド共通のきまり）
// -------------------------------------------------------------
// このアプリで保存するデータの「形」をここにまとめています。
// くわしい説明は docs/DATA_MODEL.md にあります。
// 形を変えるときは SCHEMA_VERSION を 1 つ増やし、
// db.js の upgrade（移行）処理も合わせて直してください。
// =============================================================

/** データの形の版。形を変えたら増やす。 */
export const SCHEMA_VERSION = 1;

/** 曜日のキー（Date.getDay() の 0=日 ～ 6=土 に対応） */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const WEEKDAY_LABELS = { sun: '日', mon: '月', tue: '火', wed: '水', thu: '木', fri: '金', sat: '土' };

/**
 * 時間割の 1 コマの種類
 *  lesson : 授業（classId が入る）
 *  other  : 会議・道徳・総合など、授業以外の予定（label が入る）
 *  free   : 空き時間
 *  none   : その日はこの時限がない（短縮日など）
 */
export const SLOT_KINDS = ['lesson', 'other', 'free', 'none'];

/**
 * 予定の列（planQueue）に入る「行事など」の選択肢。
 * 手で書かずに選ぶだけにするため、ここに一覧で持っておく。
 */
export const EVENT_PRESETS = [
  { id: 'test-return', label: 'テスト返し' },
  { id: 'quiz', label: '小テスト' },
  { id: 'review', label: '復習・演習' },
  { id: 'exam-prep', label: 'テスト前学習' },
  { id: 'self-study', label: '自習' },
  { id: 'other-event', label: 'その他' },
];

/** 授業記録の状態 */
export const LESSON_STATUS = ['done', 'cancelled'];

// -------------------------------------------------------------
// 日付のあつかい
// 日付はすべて "2026-12-09" のような文字列（ローカル時刻）で保存する。
// new Date("2026-12-09") は UTC として読まれて日付がずれることがあるので、
// 必ずこの関数を使うこと。
// -------------------------------------------------------------

/** Date → "YYYY-MM-DD" */
export function toDateStr(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** "YYYY-MM-DD" → Date（ローカル時刻の 0 時） */
export function fromDateStr(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || '');
  if (!m) throw new Error(`日付の形がおかしいです: "${str}"（YYYY-MM-DD で書いてください）`);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** 日付文字列に n 日足す */
export function addDays(str, n) {
  const d = fromDateStr(str);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}

/** 日付文字列 → 曜日キー（'mon' など） */
export function weekdayOf(str) {
  return WEEKDAYS[fromDateStr(str).getDay()];
}

/** 今日の日付文字列 */
export function today() {
  return toDateStr(new Date());
}

/** 今の時刻（ISO 形式）。updatedAt などに使う */
export function nowIso() {
  return new Date().toISOString();
}

// -------------------------------------------------------------
// ID のつくり方
// -------------------------------------------------------------

/** 授業記録の ID：日付と時限で決まる（1 コマに授業は 1 つだけなので重ならない） */
export function lessonId(date, period) {
  return `${date}_p${period}`;
}

/** 臨時変更の ID：日付と時限で決まる（その日全体の変更は period を 0 にする） */
export function overrideId(date, period) {
  return `${date}_p${period}`;
}

/** 手書き・写真などに使う、重ならない ID */
export function randomId(prefix) {
  const rand = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/-/g, '').slice(0, 12);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

// -------------------------------------------------------------
// 形のチェック（まちがったデータを保存しないための見張り）
// エラーの文は、どこが悪いか分かるように日本語で書く。
// -------------------------------------------------------------

/** 時間割の 1 コマが正しい形か調べる。おかしければ Error を投げる */
export function validateSlot(slot, where = '時間割') {
  if (!slot || typeof slot !== 'object') throw new Error(`${where}: コマのデータがありません`);
  if (!SLOT_KINDS.includes(slot.kind)) throw new Error(`${where}: kind が "${slot.kind}" になっています（${SLOT_KINDS.join(' / ')} のどれか）`);
  if (slot.kind === 'lesson' && !slot.classId) throw new Error(`${where}: 授業のコマに classId がありません`);
  if (slot.kind === 'other' && !slot.label) throw new Error(`${where}: 授業以外のコマに label（名前）がありません`);
  return true;
}

/** 基本の時間割が正しい形か調べる */
export function validateTimetable(tt) {
  if (!tt.id) throw new Error('時間割: id がありません');
  if (!tt.days || typeof tt.days !== 'object') throw new Error(`時間割 ${tt.id}: days がありません`);
  for (const [wd, slots] of Object.entries(tt.days)) {
    if (!WEEKDAYS.includes(wd)) throw new Error(`時間割 ${tt.id}: 曜日 "${wd}" はありません`);
    if (!Array.isArray(slots)) throw new Error(`時間割 ${tt.id}: ${wd} が配列ではありません`);
    slots.forEach((s, i) => validateSlot(s, `時間割 ${tt.id} ${WEEKDAY_LABELS[wd]}曜 ${i + 1}時間目`));
  }
  return true;
}

/**
 * 単元一覧の 1 項目（＝教科書の「項」1つ）が正しい形か調べる。
 * 形は単元一覧スレッドが作った units.json と同じ：
 *  id, order, grade, chapterNo, chapterTitle, sectionNo, sectionTitle,
 *  itemNo, itemTitle, plannedHours, contents[], period3term, note
 */
export function validateCurriculumItem(item, where = '単元一覧') {
  if (!item || typeof item !== 'object') throw new Error(`${where}: 項目のデータがありません`);
  if (!item.id) throw new Error(`${where}: id がありません`);
  const at = `${where} ${item.id}`;
  if (typeof item.order !== 'number') throw new Error(`${at}: order（並び順）が数ではありません`);
  if (![1, 2, 3].includes(item.grade)) throw new Error(`${at}: grade（学年）が 1～3 ではありません`);
  if (!item.chapterTitle) throw new Error(`${at}: chapterTitle（章の名前）がありません`);
  if (!item.itemTitle) throw new Error(`${at}: itemTitle（項の名前）がありません`);
  if (!(typeof item.plannedHours === 'number' && item.plannedHours >= 0)) throw new Error(`${at}: plannedHours（計画時数）が 0 以上の数ではありません`);
  if (item.contents && !Array.isArray(item.contents)) throw new Error(`${at}: contents（学習内容）が配列ではありません`);
  return true;
}

/**
 * units.json（全学年入り）を、学年ごとの curricula レコードに分ける。
 * 戻り値：[ { grade: 1, source, version, items: [...] }, { grade: 3, ... } ]
 */
export function splitUnitsByGrade(unitsJson) {
  if (!unitsJson || !Array.isArray(unitsJson.units)) throw new Error('単元一覧: "units" の配列が見つかりません。units.json を選んでください。');
  const byGrade = new Map();
  unitsJson.units.forEach((u, i) => {
    validateCurriculumItem(u, `単元一覧 ${i + 1}件目`);
    if (!byGrade.has(u.grade)) byGrade.set(u.grade, []);
    byGrade.get(u.grade).push(u);
  });
  return [...byGrade.entries()].map(([grade, items]) => ({
    grade,
    source: unitsJson.source || '',
    version: unitsJson.version ?? 1,
    items: items.sort((a, b) => a.order - b.order),
    importedAt: new Date().toISOString(),
  }));
}
