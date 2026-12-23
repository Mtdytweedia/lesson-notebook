// =============================================================
// day-view.js  ―  1日表示
// -------------------------------------------------------------
// ・上に「その週の 7 日」の帯（押すとその日へ）
// ・その日のコマを 1 行ずつ。授業の行には
//     クラス／予定（単元・項）／記録の状態／手書き・写真の数／チェックボタン
// ・行を押すと授業ページ、右の丸いボタンを押すと「この授業をした」を記録
// ・指で左右になでると前の日・次の日
// =============================================================

import * as db from './db.js';
import { guard } from './errors.js';
import { getDaySchedule, loadTimetablePicker } from './timetable.js';
import { today, addDays, weekdayOf, fromDateStr, WEEKDAY_LABELS, lessonId } from './schema.js';
import { getPlanForRange, setLessonDone } from './plan-bridge.js';
import {
  esc, formatDate, shortClassName, lessonStatus, STATUS_LABELS,
  countAttachments, onHorizontalSwipe, getTrackingStart,
} from './view-utils.js';

/** その日を含む週の月曜日 */
function mondayOf(date) {
  const wd = (fromDateStr(date).getDay() + 6) % 7; // 月=0 … 日=6
  return addDays(date, -wd);
}

/**
 * 1日表示を描く。
 * @param {object} ctx  { view: 描く場所, classesById: クラス一覧, go: 画面を移る関数 }
 * @param {string} date "YYYY-MM-DD"
 */
export async function renderDayView(ctx, date) {
  const { view, classesById, go } = ctx;
  const monday = mondayOf(date);
  const sunday = addDays(monday, 6);

  // ---- データを集める ----
  console.log(`[day-view] ${date} を表示します`);
  const [pickFor, weekOverrides, weekRecords, plan, trackFrom] = await Promise.all([
    loadTimetablePicker(), // 週の途中で学期が変わることがあるので、日ごとに選ぶ
    db.getAllInRange('overrides', 'date', monday, sunday),
    db.getAllInRange('lessons', 'date', monday, sunday),
    getPlanForRange(date, date),
    getTrackingStart(),
  ]);

  // 週の 7 日分の時間割
  const week = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const sched = await getDaySchedule(d, { timetable: pickFor(d), overrides: weekOverrides.filter((o) => o.date === d) });
    week.push(sched);
  }
  const day = week.find((w) => w.date === date);
  const recordById = Object.fromEntries(weekRecords.map((r) => [r.id, r]));

  // 授業ごとの手書き・写真の数
  const lessonSlots = day.slots.filter((s) => s.kind === 'lesson');
  const attachments = {};
  await Promise.all(lessonSlots.map(async (s) => {
    attachments[s.period] = await countAttachments(lessonId(date, s.period));
  }));

  // ---- 週の帯 ----
  const weekStrip = week.map((w) => {
    const d = fromDateStr(w.date);
    const dots = w.slots.filter((s) => s.kind === 'lesson').map((s) => {
      const st = lessonStatus(w.date, recordById[lessonId(w.date, s.period)], trackFrom);
      return `<i class="dot st-${st}" style="--c:${classesById[s.classId]?.color || '#999'}"></i>`;
    }).join('');
    const cls = [
      'week-day', `wd-${w.weekday}`,
      w.date === date ? 'selected' : '',
      w.date === today() ? 'today' : '',
    ].join(' ');
    return `
      <button type="button" class="${cls}" data-jump="${w.date}" aria-label="${formatDate(w.date)}">
        <span class="wk-label">${WEEKDAY_LABELS[w.weekday]}</span>
        <span class="wk-num">${d.getDate()}</span>
        <span class="wk-dots">${dots}</span>
      </button>`;
  }).join('');

  // ---- 1コマずつの行 ----
  let doneCount = 0, missingCount = 0;
  const rows = day.slots.map((slot) => {
    // 授業時間（分かっているときだけ、時限の下に小さく出す）
    const time = slot.time ? `<small class="period-time">${slot.time.map(esc).join('<br>')}</small>` : '';
    const changed = slot.source === 'override' ? '<span class="tag">変更</span>' : '';
    if (slot.kind !== 'lesson') {
      // 授業以外（会議・空き・なし）は薄く 1 行で
      const label = slot.kind === 'free' ? '空き' : (slot.label || '（なし）');
      return `
        <li class="slot slot-${slot.kind}">
          <span class="period">${slot.period}${time}</span>
          <span class="slot-main"><span class="slot-title">${esc(label)} ${changed}</span></span>
        </li>`;
    }

    const id = lessonId(date, slot.period);
    const rec = recordById[id];
    const st = lessonStatus(date, rec, trackFrom);
    if (st === 'done') doneCount++;
    if (st === 'missing') missingCount++;
    const cls = classesById[slot.classId];
    const p = plan[id];
    const att = attachments[slot.period] || { inks: 0, photos: 0 };

    // 予定の表示（予定機能がまだなら案内だけ）
    let planHtml;
    if (p) {
      planHtml = `
        <span class="plan-title ${p.kind === 'event' ? 'is-event' : ''}">${esc(p.detail || p.title)}</span>
        ${p.detail && p.title ? `<span class="plan-sub">${esc(p.title)}</span>` : ''}`;
    } else if (cls && cls.tracksProgress === false) {
      planHtml = '<span class="plan-none">（進度は管理しないクラス）</span>';
    } else {
      planHtml = '<span class="plan-none">予定はまだありません</span>';
    }

    const icons = [
      att.inks ? `<span class="att" title="手書きメモ">✎ ${att.inks}</span>` : '',
      att.photos ? `<span class="att" title="板書の写真">📷 ${att.photos}</span>` : '',
    ].join('');

    return `
      <li class="slot slot-lesson st-${st}" style="--class-color:${cls?.color || '#9ca3af'}"
          data-period="${slot.period}" role="button" tabindex="0">
        <span class="period">${slot.period}${time}</span>
        <span class="slot-main">
          <span class="slot-head">
            <span class="class-badge">${esc(cls?.name || slot.classId)}</span>
            <span class="status-tag st-${st}">${STATUS_LABELS[st]}</span>
            ${changed}${icons}
          </span>
          ${planHtml}
        </span>
        <button type="button" class="done-button ${st === 'done' ? 'on' : ''}"
                data-done="${slot.period}" data-class="${esc(slot.classId)}"
                aria-pressed="${st === 'done'}" aria-label="${slot.period}時間目をした">✓</button>
        <span class="chev">›</span>
      </li>`;
  }).join('');

  const summary = lessonSlots.length
    ? `授業 ${lessonSlots.length}コマ　<b class="ok">記録済み ${doneCount}</b>${missingCount ? `　<b class="ng">未記録 ${missingCount}</b>` : ''}`
    : '';

  view.innerHTML = `
    <section class="day-view">
      <div class="date-nav">
        <button type="button" id="prev-day" aria-label="前の日">◀</button>
        <h1>${formatDate(date)}</h1>
        <button type="button" id="next-day" aria-label="次の日">▶</button>
        ${date !== today() ? '<button type="button" id="to-today" class="small">今日へ</button>' : ''}
      </div>
      <div class="week-strip">${weekStrip}</div>
      ${day.dayNote ? `<p class="day-note">${esc(day.dayNote)}</p>` : ''}
      <div class="day-tools">
        ${summary ? `<p class="day-summary">${summary}</p>` : '<p class="day-summary"></p>'}
        <button type="button" id="edit-changes" class="small">時間割を変更</button>
      </div>
      ${day.slots.length ? `<ul class="slots">${rows}</ul>` : '<p class="empty">この日は授業がありません。</p>'}
      <p class="hint">行を押すと授業ページ、右の ✓ を押すと「この授業をした」を記録します。指で左右になでると前後の日に移ります。</p>
    </section>`;

  // ---- ボタンの動き ----
  const toDay = (d) => go(`#/day/${d}`);
  document.getElementById('prev-day').onclick = () => toDay(addDays(date, -1));
  document.getElementById('next-day').onclick = () => toDay(addDays(date, 1));
  document.getElementById('to-today')?.addEventListener('click', () => toDay(today()));
  // 「時間割を変更」→ その日だけの時間割変更の画面（予定機能の画面）
  document.getElementById('edit-changes').onclick = () => go(`#/changes/${date}`);
  view.querySelectorAll('[data-jump]').forEach((el) => { el.onclick = () => toDay(el.dataset.jump); });

  // 行を押す → 授業ページ
  view.querySelectorAll('li[data-period]').forEach((el) => {
    const open = () => go(`#/lesson/${date}/${el.dataset.period}`);
    el.onclick = open;
    el.onkeydown = (e) => { if (e.key === 'Enter') open(); };
  });

  // ✓ ボタン → その場で記録して、描き直す
  view.querySelectorAll('[data-done]').forEach((btn) => {
    btn.onclick = guard('1日表示のチェック', async (e) => {
      e.stopPropagation(); // 行の「授業ページへ」を動かさない
      const period = Number(btn.dataset.done);
      const willBeDone = !btn.classList.contains('on');
      btn.disabled = true;
      await setLessonDone(date, period, btn.dataset.class, willBeDone);
      await renderDayView(ctx, date);
    });
  });

  // 指で左右になでる → 前後の日
  onHorizontalSwipe(view.querySelector('.day-view'), (dir) => toDay(addDays(date, dir)));
}
