// plan-core.js のテスト（パソコンで node tests/plan-core.test.mjs と打つと動きます）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as core from '../js/plan-core.js';

const units = JSON.parse(readFileSync(new URL('../data/units.json', import.meta.url)));
const items3 = units.units.filter((u) => u.grade === 3).sort((a, b) => a.order - b.order);
const cur = { grade: 3, items: items3 };
const occ = (n, startDay = 10) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(startDay + i).padStart(2, '0')}`, period: 1 }));

// 1) 最初の列：計画時数の合計と同じ数の枠
let q = core.buildInitialQueue('3-2', cur);
const total = items3.reduce((s, it) => s + it.plannedHours, 0);
assert.equal(q.entries.length, total);
console.log('ok 最初の列', total);

// 2) 当てはめ：順にコマへ
let r = core.assignQueue(q, [], occ(5));
assert.equal(r.assigned.size, 5);
assert.equal(r.assigned.get('2026-12-10_p1').entryId, q.entries[0].entryId);
console.log('ok 当てはめ');

// 3) 行事を入れる → 以降が1コマ下がる
const second = q.entries[1].entryId;
let q2 = core.insertEvent(q, q.entries[1].entryId, 'test-return');
r = core.assignQueue(q2, [], occ(5));
assert.equal(r.assigned.get('2026-12-11_p1').kind, 'event');
assert.equal(r.assigned.get('2026-12-12_p1').entryId, second);
console.log('ok 行事で繰り下げ');

// 4) 分ける・まとめる・飛ばす
const firstItem = q.entries[0].itemId;
const n0 = q.entries.filter((e) => e.itemId === firstItem).length;
let q3 = core.extendItem(q, q.entries[0].entryId);
assert.equal(q3.entries.filter((e) => e.itemId === firstItem).length, n0 + 1);
assert.equal(q3.entries[1].part, 2);
q3 = core.shortenItem(q3, firstItem);
assert.equal(q3.entries.filter((e) => e.itemId === firstItem).length, n0);
q3 = core.skipItem(q3, firstItem);
assert.equal(q3.entries.filter((e) => e.itemId === firstItem).length, 0);
assert.deepEqual(q3.skippedItemIds, [firstItem]);
q3 = core.restoreItem(q3, firstItem, items3);
assert.equal(q3.entries[0].itemId, firstItem);
assert.equal(q3.skippedItemIds.length, 0);
console.log('ok 分ける・まとめる・飛ばす・戻す');

// 5) 記録済みの枠は消さない／当てはめは記録の次から
const lessons = [{ id: '2026-12-10_p1', date: '2026-12-10', period: 1, status: 'done', queueEntryIds: [q.entries[0].entryId] }];
const start = core.startPoint(lessons, '2026-12-09');
assert.deepEqual(start, { date: '2026-12-10', period: 1 });
r = core.assignQueue(q, lessons, occ(5).filter((o) => core.isAfter(o, start)));
assert.equal(r.assigned.get('2026-12-11_p1').entryId, q.entries[1].entryId);
const twoHour = items3.find((it) => it.plannedHours >= 2);
let q4 = core.buildInitialQueue('3-2', cur);
const e1 = q4.entries.find((e) => e.itemId === twoHour.id);
const done = new Set([e1.entryId]);
q4 = core.finishItemAt(q4, e1.entryId, done);
assert.equal(q4.entries.filter((e) => e.itemId === twoHour.id).length, 1);
assert.throws(() => core.shortenItem(q4, twoHour.id, done));
console.log('ok 記録済みを守る');

// 6) しなかったコマは飛ばす
const cancelled = [{ id: '2026-12-10_p1', date: '2026-12-10', period: 1, status: 'cancelled' }];
r = core.assignQueue(q, cancelled, occ(3));
assert.equal(r.assigned.has('2026-12-10_p1'), false);
assert.equal(r.assigned.get('2026-12-11_p1').entryId, q.entries[0].entryId);
console.log('ok しなかったコマ');

// 7) 開始位置と単元ごとの時数
const ch2first = items3.find((it) => it.chapterNo === 2);
let q5 = core.setStartItem(q, ch2first.id, items3);
assert.equal(q5.entries[0].itemId, ch2first.id);
let sum = core.chapterSummary(q5, items3, []);
assert.equal(sum[0].actual, sum[0].planned);       // 1章は使う前に終わった扱い
assert.equal(sum[0].diff, 0);
assert.equal(sum[1].remaining, sum[1].planned);
q5 = core.extendItem(q5, q5.entries[0].entryId);
sum = core.chapterSummary(q5, items3, []);
assert.equal(sum[1].diff, 1);
// 開始位置を前に戻すと、項目が列に戻る
q5 = core.setStartItem(q5, items3[0].id, items3);
assert.equal(q5.entries[0].itemId, items3[0].id);
assert.equal(q5.priorItemIds.length, 0);
console.log('ok 開始位置・時数の差');

console.log('すべて成功');
