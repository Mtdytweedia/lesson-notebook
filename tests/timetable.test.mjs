// =============================================================
// 時間割の切り替え（学期ごと）のテスト
// 動かし方：node --test tests/timetable.test.mjs
// =============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseTimetable, currentAndUpcoming, lastTermEnd } from '../js/timetable.js';
import { DEFAULT_TIMETABLES, DEFAULT_CLASSES } from '../js/default-data.js';
import { validateTimetable, addDays } from '../js/schema.js';
import { timetableToRows, SHEET } from '../js/sync/sheets-format.js';

const term3 = DEFAULT_TIMETABLES.find((t) => t.id === '2026-3');

test('日付で 2期・学期の間・3期が切り替わる', () => {
  const pick = (d) => chooseTimetable(DEFAULT_TIMETABLES, {}, d);
  assert.equal(pick('2026-12-24').id, '2026-2');
  assert.equal(pick('2026-12-24').isBreak, undefined);
  assert.equal(pick('2026-12-25').isBreak, true);
  assert.equal(pick(addDays(term3.validFrom, -1)).isBreak, true);
  assert.equal(pick(term3.validFrom).id, '2026-3');
  assert.equal(pick(term3.validFrom).isBreak, undefined);
  assert.equal(pick(term3.validTo).isBreak, undefined);
  assert.equal(pick(addDays(term3.validTo, 1)).isBreak, true);
});

test('期間のある時間割がなければ、設定の時間割を使う', () => {
  const list = [{ id: 'a', validFrom: null, validTo: null, days: {} }];
  assert.equal(chooseTimetable(list, { activeTimetableId: 'a' }, '2026-12-01').id, 'a');
  assert.throws(() => chooseTimetable(list, { activeTimetableId: 'x' }, '2026-12-01'), /見つかりません/);
});

test('学期の一覧', () => {
  assert.deepEqual(currentAndUpcoming(DEFAULT_TIMETABLES, '2026-12-23').map((t) => t.id), ['2026-2', '2026-3']);
  assert.deepEqual(currentAndUpcoming(DEFAULT_TIMETABLES, '2026-12-25').map((t) => t.id), ['2026-3']);
  assert.equal(lastTermEnd(DEFAULT_TIMETABLES), term3.validTo);
  assert.equal(SHEET.timetable(term3), '時間割_2026年3期');
});

test('3期の中身が、もらった時間割どおり', () => {
  validateTimetable(term3);
  assert.deepEqual(timetableToRows(term3, DEFAULT_CLASSES), [
    ['時限', '月', '火', '水', '木', '金', '土'],
    ['1', '1年4組', '3年4組', '学年会', '1年4組', '支援学級', ''],
    ['2', '3年4組', '3年2組', '1年4組', '生徒指導部員会', '3年4組', ''],
    ['3', '3年3組', '3年3組', '3年4組', '3年2組', '3年3組', ''],
    ['4', '空き', '1年4組', '空き', '空き', '3年2組', ''],
    ['5', '支援学級', '空き', '3年3組', '1年道徳', '1-4学活', ''],
    ['6', '', '空き', '3年2組', '', '1-4総合', ''],
  ]);
  // コマの数と授業時間の数が合っている
  for (const wd of ['mon', 'tue', 'wed', 'thu', 'fri']) assert.equal(term3.days[wd].length, term3.periodTimes[wd].length);
});
