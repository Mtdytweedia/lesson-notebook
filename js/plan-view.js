// =============================================================
// plan-view.js  ―  予定機能の画面
// -------------------------------------------------------------
//   renderLessonPlanCard … 授業ページの「この時間の内容」（チェック・まとめる・分ける など）
//   renderProgress       … 進度の画面（#/plan/クラスID）単元ごとの計画と実際の差、これからの予定
//   renderChanges        … 時間割の臨時変更の画面（#/changes/日付）
// 計算やデータの保存は plan.js にまかせ、ここでは画面を作るだけにしています。
// =============================================================

import * as db from './db.js';
import { guard } from './errors.js';
import { getDaySchedule } from './timetable.js';
import {
  EVENT_PRESETS, WEEKDAY_LABELS, fromDateStr, weekdayOf, addDays, today, nowIso, overrideId,
} from './schema.js';
import * as plan from './plan.js';
import { describeEntry } from './plan-core.js';

// -------------------------------------------------------------
// 小さな道具
// -------------------------------------------------------------

/** 文字を HTML に入れても安全な形にする */
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** "2026-12-09" → "12/9（水）" */
function shortDate(date) {
  const d = fromDateStr(date);
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAY_LABELS[weekdayOf(date)]}）`;
}

/** 画面を移る */
function go(hash) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

/** 行事の選択肢（<option> の並び） */
function eventOptions() {
  return EVENT_PRESETS.map((e) => `<option value="${e.id}">${esc(e.label)}</option>`).join('');
}

/** 差の表示（+2 / −1 / ±0）と色 */
function diffBadge(diff) {
  if (diff > 0) return `<span class="diff plus">+${diff}</span>`;
  if (diff < 0) return `<span class="diff minus">−${-diff}</span>`;
  return '<span class="diff zero">±0</span>';
}

// =============================================================
// 授業ページの「この時間の内容」
// =============================================================

/**
 * 授業ページのカードの中身を作る。
 * @param {HTMLElement} el   カードの要素（中身を書きかえる）
 * @param {string} date
 * @param {number} period
 * @param {object} cls       クラス情報（classes ストアの 1 件）
 * @param {Function} rerender 変更したあとに呼ぶ（このカードを描き直す）
 */
export async function renderLessonPlanCard(el, date, period, cls, rerender) {
  const info = cls.tracksProgress ? await plan.getLessonPlan(date, period, cls.id) : null;
  const rec = info ? info.record : await db.get('lessons', `${date}_p${period}`);
  const status = rec?.status || null;   // 'done' / 'cancelled' / null（まだ）

  // ---- 内容の表示 ----
  let contentHtml;
  if (!cls.tracksProgress) {
    contentHtml = '<p class="hint">このクラスは進度を管理しない設定です。</p>';
  } else if (!info) {
    contentHtml = '<p class="hint">単元一覧が読み込まれていません。設定画面で読み込んでください。</p>';
  } else if (status === 'cancelled') {
    contentHtml = '<p class="plan-cancelled">この時間は「授業をしなかった」にしています。予定は次の授業へ下げています。</p>';
  } else if (!info.described.length) {
    contentHtml = '<p class="hint">この時間に当てはまる予定はありません（予定がすべて終わっているか、これより後の授業が記録済みです）。</p>';
  } else {
    contentHtml = info.described.map((d) => `
      <div class="plan-content ${d.kind}">
        <div class="plan-chapter">${esc(d.title)}</div>
        <div class="plan-item">${esc(d.kind === 'event' ? d.title : d.section || d.detail)}
          ${d.kind === 'item' && info.entries[0]?.parts > 1 ? `<span class="tag">${info.entries[0].part}/${info.entries[0].parts}時間目</span>` : ''}</div>
        ${d.item?.contents?.length ? `<ul class="plan-contents">${d.item.contents.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
      </div>`).join('');
  }

  // ---- 予定を変えるボタン ----
  const entry = info?.entries[0] || null;
  const isDone = status === 'done';
  let opsHtml = '';
  if (info && entry && status !== 'cancelled') {
    const laterParts = entry.kind === 'item'
      && info.queue.entries.some((e) => e.itemId === entry.itemId && e.part > entry.part && !info.doneIds.has(e.entryId));
    const buttons = [];
    if (entry.kind === 'item') {
      buttons.push(`<button type="button" class="small" data-op="extend">もう1時間かける（分ける）</button>`);
      if (laterParts) buttons.push(`<button type="button" class="small" data-op="finish">この時間でこの項目を終える（まとめる）</button>`);
      if (!isDone) buttons.push(`<button type="button" class="small" data-op="skip">この項目を飛ばす</button>`);
    }
    if (entry.kind === 'event' && !isDone) {
      buttons.push(`<button type="button" class="small" data-op="remove-event">この行事を取り消す（以降を繰り上げ）</button>`);
    }
    if (!isDone) {
      buttons.push(`<span class="op-event">
        <select id="event-select" aria-label="入れる行事">${eventOptions()}</select>
        <button type="button" class="small" data-op="insert-event">をこの時間に入れる（以降を繰り下げ）</button></span>`);
    }
    opsHtml = `
      <details class="plan-ops">
        <summary>予定を変える</summary>
        <div class="op-buttons">${buttons.join('')}</div>
      </details>`;
  }

  el.innerHTML = `
    <h2>この時間の内容 ${isDone ? '<span class="tag done">記録済み</span>' : (status === 'cancelled' ? '<span class="tag">しなかった</span>' : '<span class="tag">予定</span>')}</h2>
    ${contentHtml}
    <label class="check-big">
      <input type="checkbox" id="done-check" ${isDone ? 'checked' : ''}>
      この授業をした
    </label>
    <div class="plan-status-buttons">
      ${status === 'cancelled'
        ? '<button type="button" class="small" id="clear-status">「しなかった」を取り消す</button>'
        : (!isDone ? '<button type="button" class="small" id="not-done">この時間は授業をしなかった（予定を次へ下げる）</button>' : '')}
      ${cls.tracksProgress ? `<a class="link-button small" href="#/plan/${esc(cls.id)}">${esc(cls.name)}の進度を見る</a>` : ''}
    </div>
    <p class="saved-note" id="saved-note">${rec?.updatedAt ? `保存：${new Date(rec.updatedAt).toLocaleString('ja-JP')}` : ''}</p>
    ${opsHtml}`;

  // ---- ボタンの動き ----
  el.querySelector('#done-check').onchange = guard('授業記録の保存', async (e) => {
    await plan.setLessonDone(date, period, e.target.checked);   // 外したら「まだ」に戻す
    await rerender();
  });
  const notDone = el.querySelector('#not-done');
  if (notDone) notDone.onclick = guard('「しなかった」の保存', async () => {
    await plan.setLessonCancelled(date, period);
    await rerender();
  });
  const clear = el.querySelector('#clear-status');
  if (clear) clear.onclick = guard('「しなかった」の取り消し', async () => {
    await plan.clearLessonStatus(date, period);
    await rerender();
  });
  el.querySelectorAll('[data-op]').forEach((btn) => {
    btn.onclick = guard('予定の変更', async () => {
      const op = btn.dataset.op;
      if (op === 'extend') await plan.ops.extendItem(cls.id, entry.entryId);
      if (op === 'finish') await plan.ops.finishItemAt(cls.id, entry.entryId);
      if (op === 'skip') {
        if (!confirm('この項目を飛ばしますか？（進度の画面で戻せます）')) return;
        await plan.ops.skipItem(cls.id, entry.itemId);
      }
      if (op === 'remove-event') await plan.ops.removeEvent(cls.id, entry.entryId);
      if (op === 'insert-event') await plan.ops.insertEvent(cls.id, entry.entryId, el.querySelector('#event-select').value);
      await rerender();
    });
  });
}

// =============================================================
// 進度の画面
// =============================================================

/**
 * @param {HTMLElement} view
 * @param {string|null} classId  null なら最初のクラス
 */
export async function renderProgress(view, classId) {
  const classes = await plan.trackedClasses();
  if (!classes.length) {
    view.innerHTML = '<p class="empty">進度を管理するクラスがありません。設定画面で単元一覧を読み込んでください。</p>';
    return;
  }
  const cls = classes.find((c) => c.id === classId) || classes[0];
  const pg = await plan.getProgress(cls.id);
  const { chapters, result, itemById, queue, items } = pg;

  // ---- クラスの切り替え ----
  const tabs = classes.map((c) => `
    <button type="button" class="class-tab ${c.id === cls.id ? 'active' : ''}" style="--class-color:${c.color}" data-class="${c.id}">${esc(c.name)}</button>`).join('');

  // ---- 単元ごとの計画と実際 ----
  const totals = chapters.reduce((t, c) => ({
    planned: t.planned + c.planned, actual: t.actual + c.actual, remaining: t.remaining + c.remaining, diff: t.diff + c.diff,
  }), { planned: 0, actual: 0, remaining: 0, diff: 0 });
  const chapterRows = chapters.map((c) => `
    <tr class="${c.remaining === 0 && c.actual > 0 ? 'chapter-done' : ''}">
      <td class="ch-title">${c.chapterNo}章 ${esc(c.chapterTitle)}${c.skippedItems ? `<small>（飛ばした項目 ${c.skippedItems}）</small>` : ''}${c.prior ? '<small>（使う前の分は計画どおりで計算）</small>' : ''}</td>
      <td>${c.planned}</td><td>${c.actual}</td><td>${c.remaining}</td><td>${c.expected}</td><td>${diffBadge(c.diff)}</td>
    </tr>`).join('');

  // ---- これからの予定（当てはめた日付つき） ----
  const assignedByEntry = new Map([...result.assigned].map(([lid, e]) => [e.entryId, lid]));
  const upcoming = result.remaining.map((e, idx) => {
    const lid = assignedByEntry.get(e.entryId);
    const d = describeEntry(e, itemById, plan.EVENT_LABELS);
    const when = lid ? `${shortDate(lid.slice(0, 10))} ${lid.split('_p')[1]}限` : '<span class="overflow">学期内に入らない</span>';
    const btns = e.kind === 'item'
      ? `<button type="button" class="mini" data-op="extend" data-entry="${e.entryId}" title="1時間ふやす">＋1</button>
         <button type="button" class="mini" data-op="shorten" data-item="${e.itemId}" title="1時間へらす">−1</button>
         <button type="button" class="mini" data-op="skip" data-item="${e.itemId}">飛ばす</button>
         <button type="button" class="mini" data-op="event-before" data-entry="${e.entryId}">前に行事</button>`
      : `<button type="button" class="mini" data-op="remove-event" data-entry="${e.entryId}">取り消す</button>`;
    return `
      <li class="up-row ${e.kind} ${idx >= 40 ? 'more' : ''}" ${idx >= 40 ? 'hidden' : ''}>
        <span class="up-when">${lid ? `<a href="#/lesson/${lid.slice(0, 10)}/${lid.split('_p')[1]}">${when}</a>` : when}</span>
        <span class="up-what"><b>${esc(d.kind === 'event' ? d.title : d.detail)}</b><small>${esc(d.kind === 'event' ? '行事など' : d.title)}</small></span>
        <span class="up-ops">${btns}</span>
      </li>`;
  }).join('');

  // ---- 飛ばした項目 ----
  const skipped = (queue.skippedItemIds || []).map((id) => itemById[id]).filter(Boolean);
  const skippedHtml = skipped.length
    ? `<ul class="skipped">${skipped.map((it) => `<li>${it.chapterNo}章 ${esc(it.itemTitle)}
        <button type="button" class="mini" data-op="restore" data-item="${it.id}">戻す</button></li>`).join('')}</ul>`
    : '<p class="hint">飛ばした項目はありません。</p>';

  // ---- 開始位置の選択肢（章ごとにまとめる） ----
  const firstRemainingItem = result.remaining.find((e) => e.kind === 'item')?.itemId;
  const byChapter = new Map();
  for (const it of items) {
    if (!byChapter.has(it.chapterNo)) byChapter.set(it.chapterNo, { title: it.chapterTitle, list: [] });
    byChapter.get(it.chapterNo).list.push(it);
  }
  const startOptions = [...byChapter.entries()].map(([no, ch]) => `
    <optgroup label="${no}章 ${esc(ch.title)}">
      ${ch.list.map((it) => `<option value="${it.id}" ${it.id === firstRemainingItem ? 'selected' : ''}>${it.sectionNo ? `${it.sectionNo}節 ` : '章末 '}${esc(it.itemTitle)}</option>`).join('')}
    </optgroup>`).join('');

  view.innerHTML = `
    <section class="progress-view">
      <div class="class-tabs">${tabs}</div>

      <div class="card">
        <h2>単元ごとの時数（計画と実際）</h2>
        <table class="progress-table">
          <thead><tr><th>単元</th><th>計画</th><th>実施</th><th>残り</th><th>見込み</th><th>差</th></tr></thead>
          <tbody>${chapterRows}</tbody>
          <tfoot><tr><td>合計</td><td>${totals.planned}</td><td>${totals.actual}</td><td>${totals.remaining}</td><td>${totals.actual + totals.remaining}</td><td>${diffBadge(totals.diff)}</td></tr></tfoot>
        </table>
        <p class="hint">実施＝「この授業をした」にチェックした数。見込み＝実施＋残りの予定。差＝見込み−計画（＋は計画より多い）。</p>
      </div>

      <div class="card">
        <h2>これからの予定（${result.remaining.length}コマ）</h2>
        ${result.overflow.length ? `<p class="warn">最後の授業日（${esc(shortDate(pg.horizon))}）までに、あと ${result.overflow.length} コマ入りきりません。</p>` : ''}
        <p class="hint">予定は時間割に合わせて自動で並びます。「＋1」で続きの時間を足すと、以降が1コマずつ下がります。</p>
        <ul class="upcoming">${upcoming || '<li class="hint">予定はすべて終わりました。</li>'}</ul>
        ${result.remaining.length > 40 ? '<button type="button" id="show-more" class="small">続きを表示</button>' : ''}
        <div id="event-picker" class="event-picker" hidden>
          <span>入れる行事：</span><select id="progress-event">${eventOptions()}</select>
          <button type="button" class="small" id="event-ok">入れる</button>
          <button type="button" class="small" id="event-cancel">やめる</button>
        </div>
      </div>

      <div class="card">
        <h2>飛ばした項目</h2>
        ${skippedHtml}
      </div>

      <div class="card">
        <h2>どこから始めるか（開始位置）</h2>
        <p class="hint">アプリを使い始める前に終わっている項目は、ここで「次にやる項目」を選ぶと、それより前を「終わった」として扱います（計画どおりの時数で数えます）。</p>
        <select id="start-item" class="wide-select">${startOptions}</select>
        <button type="button" id="set-start">この項目から始める</button>
      </div>

      <div class="card">
        <details>
          <summary>予定を最初の状態に戻す</summary>
          <p class="hint">単元一覧どおりに並べ直します。記録済みの授業があるときは使えません。</p>
          <button type="button" id="reset-queue" class="danger-button small">最初の状態に戻す</button>
        </details>
      </div>
    </section>`;

  // ---- ボタンの動き ----
  const rerender = () => renderProgress(view, cls.id);
  view.querySelectorAll('[data-class]').forEach((b) => { b.onclick = () => go(`#/plan/${b.dataset.class}`); });
  const more = view.querySelector('#show-more');
  if (more) more.onclick = () => { view.querySelectorAll('.up-row.more').forEach((r) => { r.hidden = false; }); more.remove(); };

  let eventTarget = null;
  const picker = view.querySelector('#event-picker');
  view.querySelector('#event-cancel').onclick = () => { picker.hidden = true; };
  view.querySelector('#event-ok').onclick = guard('行事を入れる', async () => {
    await plan.ops.insertEvent(cls.id, eventTarget, view.querySelector('#progress-event').value);
    await rerender();
  });

  view.querySelectorAll('[data-op]').forEach((btn) => {
    btn.onclick = guard('予定の変更', async () => {
      const { op, entry, item } = btn.dataset;
      if (op === 'event-before') {
        // 行事の選択欄をその行の下に出す
        eventTarget = entry;
        btn.closest('li').after(picker);
        picker.hidden = false;
        return;
      }
      if (op === 'extend') await plan.ops.extendItem(cls.id, entry);
      if (op === 'shorten') await plan.ops.shortenItem(cls.id, item);
      if (op === 'skip') {
        if (!confirm('この項目を飛ばしますか？（下の「飛ばした項目」から戻せます）')) return;
        await plan.ops.skipItem(cls.id, item);
      }
      if (op === 'remove-event') await plan.ops.removeEvent(cls.id, entry);
      if (op === 'restore') await plan.ops.restoreItem(cls.id, item);
      await rerender();
    });
  });

  view.querySelector('#set-start').onclick = guard('開始位置の変更', async () => {
    const sel = view.querySelector('#start-item');
    const label = sel.options[sel.selectedIndex].textContent;
    if (!confirm(`「${label}」から始めます。それより前の項目は終わったものとして扱います。よろしいですか？`)) return;
    await plan.ops.setStartItem(cls.id, sel.value);
    await rerender();
  });
  view.querySelector('#reset-queue').onclick = guard('予定を最初の状態に戻す', async () => {
    if (!confirm('予定を単元一覧どおりに並べ直します。よろしいですか？')) return;
    await plan.resetQueue(cls.id);
    await rerender();
  });
}

// =============================================================
// 時間割の臨時変更の画面
// =============================================================

/** その日だけの変更で選べる「授業以外」の名前（手で書かずに選ぶ） */
const OTHER_LABELS = ['行事', '学年集会', '全校集会', 'テスト', '会議', '出張', 'その他'];
/** その日全体を「授業なし」にするときの理由 */
const DAY_OFF_LABELS = ['学校行事', '休校', '振替休日', '長期休み', 'テスト', 'その他'];

/**
 * @param {HTMLElement} view
 * @param {string} date
 * @param {object} classesById  クラス情報
 */
export async function renderChanges(view, date, classesById) {
  const day = await getDaySchedule(date);
  const overrides = await db.getAllByIndex('overrides', 'date', date);
  const dayOff = overrides.find((o) => o.period === 0);
  const classes = Object.values(classesById).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  // コマの今の値 → <select> の値（'lesson:3-2' / 'free' / 'none' / 'other:行事'）
  const valueOf = (s) => (s.kind === 'lesson' ? `lesson:${s.classId}` : s.kind === 'other' ? `other:${s.label}` : s.kind);
  const optionsFor = (s) => {
    const cur = valueOf(s);
    const opts = [
      ...classes.map((c) => [`lesson:${c.id}`, c.name]),
      ['free', '空き'],
      ['none', '授業なし'],
      ...OTHER_LABELS.map((l) => [`other:${l}`, l]),
    ];
    if (!opts.some(([v]) => v === cur)) opts.push([cur, s.label || cur]);  // 基本の時間割にある「学年会」など
    return opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  };

  const maxPeriod = Math.max(6, ...day.slots.map((s) => s.period));
  const rows = day.slots.map((s) => {
    const ov = overrides.find((o) => o.period === s.period);
    return `
      <li class="change-row ${ov ? 'changed' : ''}">
        <span class="period">${s.period}</span>
        <select data-period="${s.period}" aria-label="${s.period}時間目">${optionsFor(s)}</select>
        ${ov ? `<button type="button" class="small" data-undo="${s.period}">元に戻す</button>` : '<span></span>'}
      </li>`;
  }).join('');

  view.innerHTML = `
    <section class="changes-view">
      <div class="date-nav">
        <button type="button" id="ch-prev" aria-label="前の日">◀</button>
        <h1>${shortDate(date)}の時間割の変更</h1>
        <button type="button" id="ch-next" aria-label="次の日">▶</button>
      </div>
      <p class="hint">ここで変えると、その日だけ時間割が変わり、各クラスの予定は自動で並び直します。</p>

      <div class="card">
        <h2>その日全体</h2>
        ${dayOff
          ? `<p>この日は「${esc(dayOff.slot?.label || dayOff.reason || '授業なし')}」で授業なしにしています。</p>
             <button type="button" id="day-off-undo">授業なしを取り消す</button>`
          : `<select id="day-off-label">${DAY_OFF_LABELS.map((l) => `<option>${l}</option>`).join('')}</select>
             <button type="button" id="day-off">この日を授業なしにする</button>`}
        ${day.dayNote && !dayOff ? `<p class="hint">この日は「${esc(day.dayNote)}」です。授業をするときは下のコマを変えてください。</p>` : ''}
      </div>

      <div class="card">
        <h2>コマごとの変更</h2>
        <ul class="change-list">${rows}</ul>
        <button type="button" class="small" id="add-period">${maxPeriod + 1 > day.slots.length ? `${day.slots.length + 1}時間目を足す` : ''}</button>
      </div>

      <div class="card">
        <h2>期間でまとめて授業なしにする（長期休みなど）</h2>
        <p class="hint">はじめの日と終わりの日を選びます。土日はとばします。</p>
        <div class="range-row">
          <input type="date" id="range-from" value="${date}"> ～ <input type="date" id="range-to" value="${date}">
          <select id="range-label">${DAY_OFF_LABELS.map((l) => `<option ${l === '長期休み' ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button type="button" id="range-apply">授業なしにする</button>
        </div>
      </div>

      <button type="button" id="back-day">◀ ${shortDate(date)}の1日表示へ</button>
    </section>`;

  const rerender = () => renderChanges(view, date, classesById);
  view.querySelector('#ch-prev').onclick = () => go(`#/changes/${addDays(date, -1)}`);
  view.querySelector('#ch-next').onclick = () => go(`#/changes/${addDays(date, 1)}`);
  view.querySelector('#back-day').onclick = () => go(`#/day/${date}`);

  // <select> の値 → slot
  const slotFromValue = (v) => {
    if (v.startsWith('lesson:')) return { kind: 'lesson', classId: v.slice(7) };
    if (v.startsWith('other:')) return { kind: 'other', label: v.slice(6) };
    return v === 'none' ? { kind: 'none', label: '授業なし' } : { kind: v };
  };
  const saveSlot = async (period, slot) => {
    await db.put('overrides', { id: overrideId(date, period), date, period, slot, reason: '時間割変更', updatedAt: nowIso() });
  };

  view.querySelectorAll('select[data-period]').forEach((sel) => {
    sel.onchange = guard('時間割の変更の保存', async () => {
      await saveSlot(Number(sel.dataset.period), slotFromValue(sel.value));
      await rerender();
    });
  });
  view.querySelectorAll('[data-undo]').forEach((b) => {
    b.onclick = guard('時間割の変更の取り消し', async () => {
      await db.remove('overrides', overrideId(date, Number(b.dataset.undo)));
      await rerender();
    });
  });
  const addBtn = view.querySelector('#add-period');
  if (!addBtn.textContent) addBtn.remove();
  else addBtn.onclick = guard('コマを足す', async () => {
    await saveSlot(day.slots.length + 1, { kind: 'free' });
    await rerender();
  });

  const offBtn = view.querySelector('#day-off');
  if (offBtn) offBtn.onclick = guard('授業なしの保存', async () => {
    const label = view.querySelector('#day-off-label').value;
    await db.put('overrides', { id: overrideId(date, 0), date, period: 0, slot: { kind: 'none', label }, reason: label, updatedAt: nowIso() });
    await rerender();
  });
  const offUndo = view.querySelector('#day-off-undo');
  if (offUndo) offUndo.onclick = guard('授業なしの取り消し', async () => {
    await db.remove('overrides', overrideId(date, 0));
    await rerender();
  });

  view.querySelector('#range-apply').onclick = guard('期間で授業なし', async () => {
    const from = view.querySelector('#range-from').value;
    const to = view.querySelector('#range-to').value;
    const label = view.querySelector('#range-label').value;
    if (!from || !to) throw new Error('はじめの日と終わりの日を選んでください。');
    if (from > to) throw new Error('終わりの日が、はじめの日より前になっています。');
    const list = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const wd = weekdayOf(d);
      if (wd === 'sat' || wd === 'sun') continue;
      list.push({ id: overrideId(d, 0), date: d, period: 0, slot: { kind: 'none', label }, reason: label, updatedAt: nowIso() });
    }
    if (list.length > 120) throw new Error('期間が長すぎます（120日まで）。');
    if (!confirm(`${from} ～ ${to} の平日 ${list.length} 日を「${label}」で授業なしにします。よろしいですか？`)) return;
    await db.putMany('overrides', list);
    alert(`${list.length} 日を授業なしにしました。`);
    await rerender();
  });
}

/** 今日の日付（app.js から使う用に再輸出） */
export { today };
