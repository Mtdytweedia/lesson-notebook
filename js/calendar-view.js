// =============================================================
// calendar-view.js  ―  カレンダー表示（1か月）
// -------------------------------------------------------------
// ・1日のマスに、その日の授業を「時限＋クラス＋予定」の小さな札で並べる
//     緑＝記録済み／赤＝過ぎたのに未記録／白＝これから
// ・行事や時間割変更のある日は、マスの上に名前を出す
// ・上に「この月の未記録の授業」をまとめて出し、押すとその日へ
// ・日を押すと 1日表示、指で左右になでると前後の月
// =============================================================

import * as db from './db.js';
import { getDaySchedule, loadTimetablePicker } from './timetable.js';
import { today, toDateStr, weekdayOf, lessonId } from './schema.js';
import { getPlanForRange } from './plan-bridge.js';
import { esc, formatDate, shortClassName, lessonStatus, onHorizontalSwipe, getTrackingStart } from './view-utils.js';

/**
 * カレンダーを描く。
 * @param {object} ctx    { view, classesById, go, selectedDate }
 * @param {string} month  "YYYY-MM"
 */
export async function renderCalendarView(ctx, month) {
  const { view, classesById, go, selectedDate } = ctx;
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m) throw new Error(`カレンダーの月の形がおかしいです: "${month}"（YYYY-MM）`);
  const year = Number(m[1]);
  const mon = Number(m[2]) - 1;
  const lastDay = new Date(year, mon + 1, 0).getDate();
  const from = `${month}-01`;
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  console.log(`[calendar-view] ${month} を表示します`);

  // ---- データを集める ----
  const [pickFor, overrides, records, plan, trackFrom] = await Promise.all([
    loadTimetablePicker(), // 月の途中で学期が変わることがあるので、日ごとに選ぶ
    db.getAllInRange('overrides', 'date', from, to),
    db.getAllInRange('lessons', 'date', from, to),
    getPlanForRange(from, to),
    getTrackingStart(),
  ]);
  const recordById = Object.fromEntries(records.map((r) => [r.id, r]));

  // ---- マス目を作る（月曜はじまり） ----
  const offset = (new Date(year, mon, 1).getDay() + 6) % 7; // 月曜=0
  const cells = [];
  const missing = []; // 未記録の授業 { date, period, classId }
  let monthLessons = 0, monthDone = 0;
  for (let i = 0; i < offset; i++) cells.push('<div class="cal-cell blank"></div>');

  for (let d = 1; d <= lastDay; d++) {
    const date = toDateStr(new Date(year, mon, d));
    const day = await getDaySchedule(date, { timetable: pickFor(date), overrides: overrides.filter((o) => o.date === date) });
    const hasChange = day.slots.some((s) => s.source === 'override');

    const chips = day.slots.filter((s) => s.kind === 'lesson').map((s) => {
      const id = lessonId(date, s.period);
      const st = lessonStatus(date, recordById[id], trackFrom);
      monthLessons++;
      if (st === 'done') monthDone++;
      if (st === 'missing') missing.push({ date, period: s.period, classId: s.classId });
      const cls = classesById[s.classId];
      const p = plan[id];
      const planText = p ? (p.detail || p.title || '') : '';
      return `
        <span class="chip st-${st}" style="--c:${cls?.color || '#999'}">
          <b>${s.period}</b> ${esc(shortClassName(cls, s.classId))}
          ${planText ? `<span class="chip-plan">${esc(planText)}</span>` : ''}
        </span>`;
    }).join('');

    const classes = [
      'cal-cell', `wd-${weekdayOf(date)}`,
      date === today() ? 'today' : '',
      date === selectedDate ? 'selected' : '',
    ].join(' ');
    cells.push(`
      <button type="button" class="${classes}" data-date="${date}" aria-label="${formatDate(date)}">
        <span class="cal-top">
          <span class="cal-day">${d}</span>
          ${day.dayNote ? `<span class="cal-note">${esc(day.dayNote)}</span>` : (hasChange ? '<span class="tag">変更</span>' : '')}
        </span>
        <span class="chips">${chips}</span>
      </button>`);
  }

  // ---- 未記録のまとめ ----
  const missingHtml = missing.length
    ? `<div class="missing-box">
         <b>まだ記録していない授業：${missing.length}コマ</b>
         <div class="missing-list">
           ${missing.slice(0, 12).map((x) => {
             const cls = classesById[x.classId];
             const dd = Number(x.date.slice(8));
             return `<button type="button" class="small" data-date="${x.date}" style="--c:${cls?.color || '#999'}">
                       ${Number(x.date.slice(5, 7))}/${dd} ${x.period}限 ${esc(shortClassName(cls, x.classId))}</button>`;
           }).join('')}
           ${missing.length > 12 ? `<span class="more">ほか ${missing.length - 12}コマ</span>` : ''}
         </div>
       </div>`
    : '';

  const prevMonth = toDateStr(new Date(year, mon - 1, 1)).slice(0, 7);
  const nextMonth = toDateStr(new Date(year, mon + 1, 1)).slice(0, 7);
  const isThisMonth = today().slice(0, 7) === month;

  view.innerHTML = `
    <section class="cal-view">
      <div class="date-nav">
        <button type="button" id="prev-month" aria-label="前の月">◀</button>
        <h1>${year}年${mon + 1}月</h1>
        <button type="button" id="next-month" aria-label="次の月">▶</button>
        ${isThisMonth ? '' : '<button type="button" id="this-month" class="small">今月へ</button>'}
      </div>
      <p class="day-summary">この月の授業 ${monthLessons}コマ　<b class="ok">記録済み ${monthDone}</b></p>
      ${missingHtml}
      <div class="cal-grid">
        ${['月', '火', '水', '木', '金', '土', '日'].map((w, i) => `<div class="cal-head wd-h${i}">${w}</div>`).join('')}
        ${cells.join('')}
      </div>
      <p class="legend">
        <span><i class="chip-sample st-done"></i>記録済み</span>
        <span><i class="chip-sample st-missing"></i>未記録</span>
        <span><i class="chip-sample st-planned"></i>これから</span>
        ${Object.values(classesById).sort((a, b) => a.sortOrder - b.sortOrder)
          .map((c) => `<span><i class="dot" style="--c:${c.color}"></i>${esc(c.name)}</span>`).join('')}
      </p>
      <p class="hint">日を押すと、その日の1日表示に移ります。指で左右になでると前後の月に移ります。</p>
    </section>`;

  // ---- ボタンの動き ----
  document.getElementById('prev-month').onclick = () => go(`#/calendar/${prevMonth}`);
  document.getElementById('next-month').onclick = () => go(`#/calendar/${nextMonth}`);
  document.getElementById('this-month')?.addEventListener('click', () => go(`#/calendar/${today().slice(0, 7)}`));
  view.querySelectorAll('[data-date]').forEach((el) => {
    el.onclick = () => go(`#/day/${el.dataset.date}`);
  });
  onHorizontalSwipe(view.querySelector('.cal-view'), (dir) => go(`#/calendar/${dir > 0 ? nextMonth : prevMonth}`));
}
