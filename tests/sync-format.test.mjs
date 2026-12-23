// =============================================================
// 同期の「表への変換」と「見くらべて合わせる」のテスト
// 動かし方（パソコンで）：node --test tests/
// =============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threeWayMerge, makeBase, canon } from '../js/sync/merge.js';
import {
  timetableToRows, rowsToTimetable, canonTimetable, overridesToRows, rowsToOverrides, canonOverride,
  planToRows, rowsToPlan, canonPlan, applyPlan, normDate, normLessonRef, progressToRows, lessonsToRows,
} from '../js/sync/sheets-format.js';
import { DEFAULT_CLASSES, DEFAULT_TIMETABLES } from '../js/default-data.js';
const DEFAULT_TIMETABLE = DEFAULT_TIMETABLES[0]; // 2期の時間割で確かめる

const classes = DEFAULT_CLASSES;

test('日付の読み取り', () => {
  assert.equal(normDate('2026/12/9'), '2026-12-09');
  assert.equal(normDate('2026年12月9日'), '2026-12-09');
  assert.equal(normDate('２０２６-１２-０９'), '2026-12-09');
  assert.equal(normDate('12/9'), null);
  assert.equal(normLessonRef('2026/12/15 2'), '2026-12-15_p2');
  assert.equal(normLessonRef('2026-12-15_p3'), '2026-12-15_p3');
  assert.equal(normLessonRef('2026/12/15 2時間目'), '2026-12-15_p2');
});

test('時間割：表にして読み戻すと同じになる', () => {
  const rows = timetableToRows(DEFAULT_TIMETABLE, classes);
  assert.deepEqual(rows[0], ['時限', '月', '火', '水', '木', '金', '土']);
  assert.equal(rows[1][1], '1年4組');
  const { value, errors } = rowsToTimetable(rows, classes);
  assert.deepEqual(errors, []);
  assert.equal(canon(value), canon(canonTimetable(DEFAULT_TIMETABLE)));
});

test('時間割：家で 1 コマ直すと取り込まれる', () => {
  const rows = timetableToRows(DEFAULT_TIMETABLE, classes);
  rows[4][1] = '3年2組'; // 月曜 4 時間目 空き → 3年2組
  const { value } = rowsToTimetable(rows, classes);
  const local = new Map([['2026-2', canonTimetable(DEFAULT_TIMETABLE)]]);
  const base = makeBase(local);
  const r = threeWayMerge({ base, local, remote: new Map([['2026-2', value]]) });
  assert.deepEqual(r.toLocal, ['2026-2']);
  assert.deepEqual(r.merged.get('2026-2').days.mon[3], { kind: 'lesson', classId: '3-2' });
});

test('臨時変更：追加・削除・両方で変更', () => {
  const ov = (id, date, period, slot, updatedAt) => ({ id, date, period, slot, reason: '', updatedAt });
  const a = ov('2026-12-10_p3', '2026-12-10', 3, { kind: 'lesson', classId: '3-3' }, '2026-12-09T10:00:00Z');
  const b = ov('2026-12-11_p0', '2026-12-11', 0, { kind: 'none', label: '体育祭' }, '2026-12-09T10:00:00Z');
  const local = new Map([a, b].map((o) => [o.id, canonOverride(o)]));
  const base = makeBase(local);
  // 家で：a の中身を変え、b を消し、c を足す
  const rows = overridesToRows([a, b], classes);
  rows[1][2] = '空き';
  rows.splice(2, 1);
  rows.push(['2026/12/14', '2', '3年4組', '入れ替え']);
  const { value, errors } = rowsToOverrides(rows, classes);
  assert.deepEqual(errors, []);
  const r = threeWayMerge({ base, local, remote: value });
  assert.deepEqual(r.merged.get('2026-12-10_p3').slot, { kind: 'free' });
  assert.equal(r.merged.get('2026-12-11_p0'), null);
  assert.deepEqual(r.merged.get('2026-12-14_p2').slot, { kind: 'lesson', classId: '3-4' });
  assert.equal(r.conflicts.length, 0);

  // 両方で同じ行を別々に変えたら、新しいほうが勝つ
  const local2 = new Map(local); local2.set(a.id, { ...canonOverride(a), reason: 'タブレット' });
  const r2 = threeWayMerge({ base, local: local2, remote: value, localTime: () => '2026-12-09T12:00:00Z', remoteTime: '2026-12-09T11:00:00Z' });
  assert.equal(r2.conflicts[0].winner, 'local');
});

test('臨時変更：読めない行はエラーとして知らせる', () => {
  const { errors } = rowsToOverrides([['日付'], ['あした', '2', '1年4組']], classes);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /2 行目/);
});

test('予定：並べかえ・コピー・行事・飛ばした', () => {
  const items = new Map([
    ['g3-c1-s1-k1', { id: 'g3-c1-s1-k1', chapterNo: 1, chapterTitle: '式の展開', sectionNo: 1, itemNo: 1, itemTitle: '多項式の乗法', plannedHours: 2 }],
    ['g3-c1-s1-k2', { id: 'g3-c1-s1-k2', chapterNo: 1, chapterTitle: '式の展開', sectionNo: 1, itemNo: 2, itemTitle: '乗法公式', plannedHours: 1 }],
  ]);
  const q = { classId: '3-2', grade: 3, entries: [
    { entryId: 'e1', kind: 'item', itemId: 'g3-c1-s1-k1', part: 1, parts: 2, note: 'のこす' },
    { entryId: 'e2', kind: 'item', itemId: 'g3-c1-s1-k1', part: 2, parts: 2 },
    { entryId: 'e3', kind: 'item', itemId: 'g3-c1-s1-k2', part: 1, parts: 1 },
  ], skippedItemIds: [], pins: {} };
  const rows = planToRows(q, items);
  assert.equal(rows[1][5], '1/2');
  // 読み戻すと同じ
  assert.equal(canon(rowsToPlan(rows, '予定_3-2', items).value), canon(canonPlan(q)));

  // 家で：e3 の行をコピー（枠IDも同じ）、テスト返しを 1.5 番目に入れる、e2 を消す
  const home = rows.filter((r) => r[9] !== 'e2');
  home.push([...home[2]]);
  home.push(['1.5', '行事', '', '', '', '', 'テスト返し', '2026/12/15 2', '', '']);
  const { value, errors } = rowsToPlan(home, '予定_3-2', items);
  assert.deepEqual(errors, []);
  assert.deepEqual(value.entries.map((e) => e.kind === 'item' ? e.itemId : e.eventId), ['g3-c1-s1-k1', 'test-return', 'g3-c1-s1-k2', 'g3-c1-s1-k2']);
  assert.notEqual(value.entries[2].entryId, value.entries[3].entryId); // コピーには新しい枠ID
  assert.equal(value.pins[value.entries[1].entryId], '2026-12-15_p2');

  const rec = applyPlan(q, value, 'now');
  assert.equal(rec.entries[0].note, 'のこす');                 // 予定機能が入れた項目は残る
  assert.deepEqual([rec.entries[0].part, rec.entries[0].parts], [1, 1]); // まとめた → 1/1
  assert.deepEqual([rec.entries[3].part, rec.entries[3].parts], [2, 2]); // 分けた → 2/2

  // 飛ばした
  const sk = rowsToPlan([rows[0], ['', '飛ばした', 'g3-c1-s1-k2']], '予定_3-2', items).value;
  assert.deepEqual(sk.skippedItemIds, ['g3-c1-s1-k2']);
  // 知らない項目ID はエラー
  assert.equal(rowsToPlan([rows[0], ['1', '項目', 'g9-x']], '予定_3-2', items).errors.length, 1);
});

test('進度と授業記録の表', () => {
  const curricula = [{ grade: 3, items: [
    { id: 'a', chapterNo: 1, chapterTitle: '式の展開', chapterHours: 3, plannedHours: 2 },
    { id: 'b', chapterNo: 1, chapterTitle: '式の展開', chapterHours: 3, plannedHours: 1 },
  ] }];
  const queues = [{ classId: '3-2', entries: [{ entryId: 'e1', kind: 'item', itemId: 'a' }, { entryId: 'e2', kind: 'item', itemId: 'b' }], skippedItemIds: [] }];
  const lessons = [{ id: '2026-12-08_p1', date: '2026-12-08', period: 1, classId: '3-2', status: 'done', queueEntryIds: ['e1'], memo: '=1+1' }];
  const rows = progressToRows({ classes, queues, curricula, lessons });
  assert.deepEqual(rows[1], ['3年2組', '1章 式の展開', 3, 1, -2, 1, '']);
  const lr = lessonsToRows(lessons, { classes, entryInfo: new Map([['e1', { kind: 'item', itemId: 'a' }]]), itemsById: new Map(curricula[0].items.map((i) => [i.id, i])), folderLinks: new Map() });
  assert.equal(lr[1][6], "'=1+1"); // 数式として動かない
});
