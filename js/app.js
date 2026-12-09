// =============================================================
// app.js  ―  アプリの入り口と画面の切り替え
// -------------------------------------------------------------
// 画面は URL の「#」より後ろで切り替えます。
//   #/day/2026-12-09        … 1日表示
//   #/calendar/2026-12      … カレンダー（月）
//   #/lesson/2026-12-09/3   … 授業ページ（12/9 の 3 時間目）
//   #/settings              … 設定
// こうしておくと、タブレットの「戻る」でも前の画面に戻れます。
// =============================================================

import * as db from './db.js';
import { showError, guard, installGlobalHandlers, getErrorHistory } from './errors.js';
import { getDaySchedule, pickTimetable } from './timetable.js';
import {
  today, addDays, fromDateStr, toDateStr, weekdayOf, WEEKDAY_LABELS,
  lessonId, nowIso, SCHEMA_VERSION, splitUnitsByGrade, validateTimetable,
} from './schema.js';
import { DEFAULT_SETTINGS, DEFAULT_CLASSES, DEFAULT_TIMETABLE } from './default-data.js';
import { mountInkEditor } from './ink.js';
import { mountPhotos } from './photos.js';

// アプリの版。sw.js の CACHE_VERSION と同じ数字にそろえる。
export const APP_VERSION = '0.1.1';
window.APP_VERSION = APP_VERSION;

const view = document.getElementById('view');
let classesById = {}; // クラス情報（id → クラス）をすぐ引けるようにしておく

// -------------------------------------------------------------
// 起動
// -------------------------------------------------------------
async function start() {
  installGlobalHandlers();
  console.log(`[app] 起動します（版 ${APP_VERSION}）`);

  try {
    await db.openDB();
  } catch (err) {
    showError('データベースを開くところ', err);
    view.innerHTML = '<p class="empty">データを読み込めませんでした。上の赤い帯の内容を確認してください。</p>';
    return;
  }

  await guard('初期データの準備', seedIfEmpty)();
  await guard('クラス情報の読み込み', loadClasses)();
  guard('保存領域の確保', requestPersistentStorage)();
  registerServiceWorker();
  setupNetStatus();

  // 上のバーのボタン
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = parseRoute();
      const date = current.date || today();
      if (btn.dataset.nav === 'day') go(`#/day/${date}`);
      if (btn.dataset.nav === 'calendar') go(`#/calendar/${date.slice(0, 7)}`);
      if (btn.dataset.nav === 'settings') go('#/settings');
    });
  });

  window.addEventListener('hashchange', render);
  render();
}

/** はじめて開いたときだけ、初期データ（設定・クラス・時間割）を入れる */
async function seedIfEmpty() {
  const settings = await db.get('settings', 'app');
  if (settings) return;
  console.log('[app] はじめての起動なので初期データを入れます');
  validateTimetable(DEFAULT_TIMETABLE);
  await db.put('settings', { ...DEFAULT_SETTINGS, createdAt: nowIso() });
  await db.putMany('classes', DEFAULT_CLASSES.map((c) => ({ ...c, updatedAt: nowIso() })));
  await db.put('timetables', { ...DEFAULT_TIMETABLE, updatedAt: nowIso() });
}

async function loadClasses() {
  const list = await db.getAll('classes');
  classesById = Object.fromEntries(list.map((c) => [c.id, c]));
}

/**
 * 「保存したデータを勝手に消さないで」とブラウザにお願いする。
 * ホーム画面に追加したアプリなら、たいてい認められる。
 */
async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return;
  const already = await navigator.storage.persisted();
  if (!already) {
    const ok = await navigator.storage.persist();
    console.log(`[app] 保存領域の確保: ${ok ? 'できました' : 'まだです（ホーム画面に追加すると確保されやすくなります）'}`);
  }
}

// -------------------------------------------------------------
// オフライン対応（Service Worker）の登録と、更新のお知らせ
// -------------------------------------------------------------
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    showError('オフライン対応の準備', new Error('このブラウザはオフライン対応（Service Worker）に対応していません。Chrome で開いてください。'));
    return;
  }
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    console.log('[app] オフライン対応を登録しました');
    // 新しい版が届いて待っているとき、お知らせを出す
    const showUpdate = (worker) => {
      const bar = document.getElementById('update-bar');
      bar.hidden = false;
      document.getElementById('update-button').onclick = () => worker.postMessage('skipWaiting');
    };
    if (reg.waiting) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) showUpdate(nw);
      });
    });
  }).catch((err) => showError('オフライン対応の登録', err));

  // 新しい版に切り替わったら読み込み直す
  // （はじめてのインストールのときは読み込み直さない。入力中の画面が消えないように）
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    location.reload();
  });
}

/** 右上に「オンライン／オフライン」を表示する */
function setupNetStatus() {
  const el = document.getElementById('net-status');
  const update = () => {
    el.textContent = navigator.onLine ? '● オンライン' : '○ オフライン';
    el.className = `net-status ${navigator.onLine ? 'online' : 'offline'}`;
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

// -------------------------------------------------------------
// 画面の切り替え
// -------------------------------------------------------------
function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

/** URL の # の後ろを読み取る */
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  const name = parts[0] || 'day';
  if (name === 'day') return { name, date: parts[1] || today() };
  if (name === 'calendar') return { name, month: parts[1] || today().slice(0, 7), date: `${parts[1] || today().slice(0, 7)}-01` };
  if (name === 'lesson') return { name, date: parts[1], period: Number(parts[2]) };
  if (name === 'settings') return { name };
  return { name: 'day', date: today() };
}

async function render() {
  const route = parseRoute();
  // 上のバーのどのボタンを光らせるか
  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === route.name || (route.name === 'lesson' && b.dataset.nav === 'day'));
  });
  try {
    if (route.name === 'day') await renderDay(route.date);
    else if (route.name === 'calendar') await renderCalendar(route.month);
    else if (route.name === 'lesson') await renderLesson(route.date, route.period);
    else if (route.name === 'settings') await renderSettings();
  } catch (err) {
    showError(`画面の表示（${route.name}）`, err);
    view.innerHTML = '<p class="empty">この画面を表示できませんでした。</p>';
  }
}

// -------------------------------------------------------------
// 小さな道具
// -------------------------------------------------------------

/** 文字を HTML に入れても安全な形にする（< などをそのまま表示する） */
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** "2026-12-09" → "12月9日（水）" */
function formatDate(date) {
  const d = fromDateStr(date);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAY_LABELS[weekdayOf(date)]}）`;
}

/** コマの表示名 */
function slotTitle(slot) {
  if (slot.kind === 'lesson') return classesById[slot.classId]?.name || slot.classId;
  if (slot.kind === 'other') return slot.label;
  if (slot.kind === 'free') return '空き';
  return slot.label || '（なし）';
}

// -------------------------------------------------------------
// 1日表示
// -------------------------------------------------------------
async function renderDay(date) {
  const [day, records] = await Promise.all([
    getDaySchedule(date),
    db.getAllByIndex('lessons', 'date', date),
  ]);
  const recordByPeriod = Object.fromEntries(records.map((r) => [r.period, r]));

  const rows = day.slots.map((slot) => {
    const rec = recordByPeriod[slot.period];
    const cls = slot.kind === 'lesson' ? classesById[slot.classId] : null;
    const color = cls?.color || '#9ca3af';
    const done = rec?.status === 'done';
    const changed = slot.source === 'override' ? '<span class="tag">変更</span>' : '';
    const clickable = slot.kind === 'lesson';
    return `
      <li class="slot slot-${slot.kind} ${done ? 'is-done' : ''}" style="--class-color:${color}"
          ${clickable ? `data-period="${slot.period}" role="button" tabindex="0"` : ''}>
        <span class="period">${slot.period}</span>
        <span class="slot-title">${esc(slotTitle(slot))} ${changed}</span>
        <span class="slot-sub">${clickable ? (done ? '✓ 記録済み' : '予定：（予定機能で表示）') : ''}</span>
        ${clickable ? '<span class="chev">›</span>' : ''}
      </li>`;
  }).join('');

  view.innerHTML = `
    <section class="day-view">
      <div class="date-nav">
        <button type="button" id="prev-day" aria-label="前の日">◀</button>
        <h1>${formatDate(date)}</h1>
        <button type="button" id="next-day" aria-label="次の日">▶</button>
        <button type="button" id="to-today" class="small">今日</button>
      </div>
      ${day.dayNote ? `<p class="day-note">${esc(day.dayNote)}</p>` : ''}
      ${day.slots.length ? `<ul class="slots">${rows}</ul>` : '<p class="empty">この日は授業がありません。</p>'}
    </section>`;

  document.getElementById('prev-day').onclick = () => go(`#/day/${addDays(date, -1)}`);
  document.getElementById('next-day').onclick = () => go(`#/day/${addDays(date, 1)}`);
  document.getElementById('to-today').onclick = () => go(`#/day/${today()}`);
  view.querySelectorAll('[data-period]').forEach((el) => {
    el.onclick = () => go(`#/lesson/${date}/${el.dataset.period}`);
  });
}

// -------------------------------------------------------------
// カレンダー表示（月）
// -------------------------------------------------------------
async function renderCalendar(month) {
  const first = fromDateStr(`${month}-01`);
  const year = first.getFullYear();
  const mon = first.getMonth();
  const lastDay = new Date(year, mon + 1, 0).getDate();
  const from = `${month}-01`;
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;

  const [timetable, overrides, records] = await Promise.all([
    pickTimetable(from),
    db.getAllInRange('overrides', 'date', from, to),
    db.getAllInRange('lessons', 'date', from, to),
  ]);

  // 月曜はじまりのマス目を作る
  const offset = (first.getDay() + 6) % 7; // 月曜=0
  const cells = [];
  for (let i = 0; i < offset; i++) cells.push('<div class="cal-cell blank"></div>');
  for (let d = 1; d <= lastDay; d++) {
    const date = toDateStr(new Date(year, mon, d));
    const day = await getDaySchedule(date, { timetable, overrides: overrides.filter((o) => o.date === date) });
    const lessons = day.slots.filter((s) => s.kind === 'lesson');
    const doneCount = records.filter((r) => r.date === date && r.status === 'done').length;
    const dots = lessons.map((s) => `<i style="background:${classesById[s.classId]?.color || '#999'}"></i>`).join('');
    cells.push(`
      <button type="button" class="cal-cell ${date === today() ? 'today' : ''} wd-${weekdayOf(date)}" data-date="${date}">
        <span class="cal-day">${d}</span>
        <span class="cal-dots">${dots}</span>
        ${doneCount ? `<span class="cal-done">✓${doneCount}</span>` : ''}
      </button>`);
  }

  const prevMonth = toDateStr(new Date(year, mon - 1, 1)).slice(0, 7);
  const nextMonth = toDateStr(new Date(year, mon + 1, 1)).slice(0, 7);
  view.innerHTML = `
    <section class="cal-view">
      <div class="date-nav">
        <button type="button" id="prev-month" aria-label="前の月">◀</button>
        <h1>${year}年${mon + 1}月</h1>
        <button type="button" id="next-month" aria-label="次の月">▶</button>
        <button type="button" id="this-month" class="small">今月</button>
      </div>
      <div class="cal-grid">
        ${['月', '火', '水', '木', '金', '土', '日'].map((w) => `<div class="cal-head">${w}</div>`).join('')}
        ${cells.join('')}
      </div>
      <p class="legend">${Object.values(classesById).sort((a, b) => a.sortOrder - b.sortOrder)
        .map((c) => `<span><i style="background:${c.color}"></i>${esc(c.name)}</span>`).join('')}</p>
    </section>`;

  document.getElementById('prev-month').onclick = () => go(`#/calendar/${prevMonth}`);
  document.getElementById('next-month').onclick = () => go(`#/calendar/${nextMonth}`);
  document.getElementById('this-month').onclick = () => go(`#/calendar/${today().slice(0, 7)}`);
  view.querySelectorAll('[data-date]').forEach((el) => {
    el.onclick = () => go(`#/day/${el.dataset.date}`);
  });
}

// -------------------------------------------------------------
// 授業ページ（1コマ分）
// 手書き・写真・予定の中身は、このあとのスレッドで足します。
// -------------------------------------------------------------
async function renderLesson(date, period) {
  if (!date || !(period > 0)) throw new Error('授業ページの日付か時限がありません');
  const day = await getDaySchedule(date);
  const slot = day.slots.find((s) => s.period === period);
  if (!slot || slot.kind !== 'lesson') {
    view.innerHTML = '<p class="empty">このコマには授業がありません。</p>';
    return;
  }
  const cls = classesById[slot.classId];
  const id = lessonId(date, period);
  const rec = await db.get('lessons', id);
  const done = rec?.status === 'done';

  view.innerHTML = `
    <section class="lesson-view" style="--class-color:${cls?.color || '#999'}">
      <div class="date-nav">
        <button type="button" id="back" aria-label="1日表示へ戻る">◀ ${formatDate(date)}</button>
      </div>
      <h1 class="lesson-title"><span class="class-badge">${esc(cls?.name || slot.classId)}</span> ${period}時間目</h1>

      <div class="card">
        <h2>この時間の内容</h2>
        <p class="placeholder">単元一覧から選んだ予定がここに出ます（予定機能で追加）。</p>
        <label class="check-big">
          <input type="checkbox" id="done-check" ${done ? 'checked' : ''}>
          この授業をした
        </label>
        <p class="saved-note" id="saved-note">${rec?.updatedAt ? `保存：${new Date(rec.updatedAt).toLocaleString('ja-JP')}` : ''}</p>
      </div>

      <div class="card">
        <h2>板書の写真</h2>
        <div id="photo-area"></div>
      </div>

      <div class="card">
        <h2>手書きメモ</h2>
        <div id="ink-area"></div>
      </div>
    </section>`;

  document.getElementById('back').onclick = () => go(`#/day/${date}`);

  // 手書きメモと写真（js/ink.js と js/photos.js）
  const lessonInfo = { date, period, classId: slot.classId };
  guard('手書きメモの準備', mountInkEditor)(document.getElementById('ink-area'), lessonInfo);
  guard('写真の欄の準備', mountPhotos)(document.getElementById('photo-area'), lessonInfo);

  // 「この授業をした」のチェック → すぐタブレットに保存する
  document.getElementById('done-check').onchange = guard('授業記録の保存', async (e) => {
    const old = (await db.get('lessons', id)) || {
      id, date, period, classId: slot.classId,
      queueEntryIds: [], eventId: null, memo: '',
      inkIds: [], photoIds: [], createdAt: nowIso(),
    };
    const record = { ...old, status: e.target.checked ? 'done' : 'cancelled', updatedAt: nowIso() };
    await db.put('lessons', record);
    document.getElementById('saved-note').textContent = `保存しました：${new Date(record.updatedAt).toLocaleString('ja-JP')}`;
    console.log('[app] 授業記録を保存', record);
  });
}

// -------------------------------------------------------------
// 設定画面
// -------------------------------------------------------------
async function renderSettings() {
  const settings = await db.get('settings', 'app');
  const timetable = await pickTimetable(today());
  const counts = {};
  for (const name of Object.keys(db.STORES)) counts[name] = await db.count(name);
  const curricula = await db.getAll('curricula');
  let storageText = '（わかりません）';
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    storageText = `${(est.usage / 1024 / 1024).toFixed(1)} MB 使用中／${persisted ? '消されない設定になっています' : 'まだ「消されない設定」ではありません'}`;
  }

  // 時間割の表（曜日が横、時限が縦）
  const wds = ['mon', 'tue', 'wed', 'thu', 'fri'];
  const maxP = Math.max(...wds.map((w) => (timetable.days[w] || []).length));
  let ttRows = '';
  for (let p = 1; p <= maxP; p++) {
    ttRows += `<tr><th>${p}</th>${wds.map((w) => {
      const s = (timetable.days[w] || [])[p - 1];
      if (!s) return '<td class="tt-none">―</td>';
      const color = s.kind === 'lesson' ? classesById[s.classId]?.color : 'transparent';
      return `<td class="tt-${s.kind}" style="--class-color:${color}">${esc(slotTitle(s))}</td>`;
    }).join('')}</tr>`;
  }

  view.innerHTML = `
    <section class="settings-view">
      <h1>設定</h1>

      <div class="card">
        <h2>基本の時間割（${esc(timetable.name)}）</h2>
        <table class="tt-table">
          <thead><tr><th></th>${wds.map((w) => `<th>${WEEKDAY_LABELS[w]}</th>`).join('')}</tr></thead>
          <tbody>${ttRows}</tbody>
        </table>
        <p class="hint">時間割の変更は、のちほど「同期」でスプレッドシートから取り込めるようになります。</p>
      </div>

      <div class="card">
        <h2>単元一覧</h2>
        <p>${curricula.length
          ? curricula.map((c) => `${c.grade}年：${c.items.length}項目`).join('　')
          : 'まだ読み込んでいません。'}</p>
        <label class="file-button">単元一覧（units.json）を読み込む
          <input type="file" id="units-file" accept=".json,application/json" hidden>
        </label>
      </div>

      <div class="card">
        <h2>保存しているデータ</h2>
        <ul class="counts">
          <li>授業記録：${counts.lessons} 件</li>
          <li>手書きメモ：${counts.inks} 件</li>
          <li>写真：${counts.photos} 件</li>
          <li>時間割の臨時変更：${counts.overrides} 件</li>
        </ul>
        <p>保存領域：${storageText}</p>
        <button type="button" id="export">バックアップを保存（JSONファイル）</button>
      </div>

      <div class="card">
        <h2>このアプリについて</h2>
        <p>版：${APP_VERSION}（データの形：${settings?.schemaVersion ?? SCHEMA_VERSION}）</p>
        <p>学期：${esc(settings?.termName || '')}　${settings?.termStart ? `${settings.termStart}～${settings.termEnd || ''}` : '（学期の期間は未設定）'}</p>
        <details>
          <summary>最近のエラー（${getErrorHistory().length}件）</summary>
          <pre class="error-history">${esc(getErrorHistory().join('\n\n') || 'ありません')}</pre>
        </details>
      </div>

      <div class="card danger">
        <h2>全部消す</h2>
        <p>タブレットに保存した記録・手書き・写真をすべて消し、最初の状態に戻します。元に戻せません。</p>
        <button type="button" id="clear-all" class="danger-button">全部消す</button>
      </div>
    </section>`;

  // 単元一覧の読み込み
  document.getElementById('units-file').onchange = guard('単元一覧の読み込み', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    let json;
    try { json = JSON.parse(await file.text()); } catch (err) {
      throw new Error(`JSON として読めませんでした（${err.message}）。units.json を選んでください。`);
    }
    const records = splitUnitsByGrade(json);
    await db.putMany('curricula', records);
    alert(`読み込みました：${records.map((r) => `${r.grade}年 ${r.items.length}項目`).join('、')}`);
    render();
  });

  // バックアップ
  document.getElementById('export').onclick = guard('バックアップの保存', async () => {
    const data = await db.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lesson-notebook-backup-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });

  // 全部消す
  document.getElementById('clear-all').onclick = guard('全データの削除', async () => {
    if (!confirm('本当に全部消しますか？元に戻せません。')) return;
    await db.clearAll();
    await seedIfEmpty();
    await loadClasses();
    alert('消しました。最初の状態に戻りました。');
    go(`#/day/${today()}`);
  });
}

start();
