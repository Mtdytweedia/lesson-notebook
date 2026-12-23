// =============================================================
// app.js  ―  アプリの入り口と画面の切り替え
// -------------------------------------------------------------
// 画面は URL の「#」より後ろで切り替えます。
//   #/day/2026-12-09        … 1日表示
//   #/calendar/2026-12      … カレンダー（月）
//   #/lesson/2026-12-09/3   … 授業ページ（12/9 の 3 時間目）
//   #/settings              … 設定
//   #/plan/3-2              … 進度（予定機能。3-2 はクラスID）
//   #/changes/2026-12-09    … その日の時間割の変更（予定機能）
// こうしておくと、タブレットの「戻る」でも前の画面に戻れます。
// =============================================================

import * as db from './db.js';
import { showError, guard, installGlobalHandlers, getErrorHistory } from './errors.js';
import { getDaySchedule, currentAndUpcoming, ensureTimetables } from './timetable.js';
import {
  today, addDays, fromDateStr, toDateStr, weekdayOf, WEEKDAY_LABELS,
  lessonId, nowIso, SCHEMA_VERSION, splitUnitsByGrade,
} from './schema.js';
import { renderDayView } from './day-view.js';
import { renderCalendarView } from './calendar-view.js';
import { DEFAULT_SETTINGS, DEFAULT_CLASSES, DEFAULT_TIMETABLES } from './default-data.js';
import { renderLessonPlanCard, renderProgress, renderChanges } from './plan-view.js';
import { importBundledUnits } from './plan.js';
import { mountInkEditor } from './ink.js';
import { mountPhotos } from './photos.js';
import { initSyncOnStart, renderSync } from './sync/sync-view.js';
import { SHEET } from './sync/sheets-format.js';

// アプリの版。sw.js の CACHE_VERSION と同じ数字にそろえる。
export const APP_VERSION = '0.6.1';
window.APP_VERSION = APP_VERSION;

const view = document.getElementById('view');
let classesById = {}; // クラス情報（id → クラス）をすぐ引けるようにしておく
let lastDate = today(); // 最後に見た日。「1日」「カレンダー」を切り替えても同じ日を見られるように覚えておく

// -------------------------------------------------------------
// 起動
// -------------------------------------------------------------
async function start() {
  installGlobalHandlers();
  initSyncOnStart(); // Google のログインから戻ってきたところなら、ここで受け取る（同期）
  console.log(`[app] 起動します（版 ${APP_VERSION}）`);

  try {
    await db.openDB();
  } catch (err) {
    showError('データベースを開くところ', err);
    view.innerHTML = '<p class="empty">データを読み込めませんでした。上の赤い帯の内容を確認してください。</p>';
    return;
  }

  await guard('初期データの準備', seedIfEmpty)();
  await guard('時間割の準備', () => ensureTimetables(DEFAULT_TIMETABLES))();
  await guard('クラス情報の読み込み', loadClasses)();
  guard('保存領域の確保', requestPersistentStorage)();
  registerServiceWorker();
  setupNetStatus();

  // 上のバーのボタン
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const current = parseRoute();
      if (btn.dataset.nav === 'day') go(`#/day/${dayForSwitch(current)}`);
      if (btn.dataset.nav === 'calendar') go(`#/calendar/${lastDate.slice(0, 7)}`);
      if (btn.dataset.nav === 'settings') go('#/settings');
      if (btn.dataset.nav === 'plan') go('#/plan');
      if (btn.dataset.nav === 'sync') go('#/sync');
    });
  });

  window.addEventListener('hashchange', render);
  render();
}

/** はじめて開いたときだけ、初期データ（設定・クラス）を入れる。時間割は ensureTimetables が入れる */
async function seedIfEmpty() {
  const settings = await db.get('settings', 'app');
  if (settings) return;
  console.log('[app] はじめての起動なので初期データを入れます');
  await db.put('settings', { ...DEFAULT_SETTINGS, createdAt: nowIso() });
  await db.putMany('classes', DEFAULT_CLASSES.map((c) => ({ ...c, updatedAt: nowIso() })));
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
/**
 * カレンダーから「1日」に切り替えるとき、どの日を出すか。
 * 見ている月に「最後に見た日」があればその日、今日があれば今日、なければ 1 日。
 */
function dayForSwitch(current) {
  if (current.name !== 'calendar') return lastDate;
  if (lastDate.startsWith(current.month)) return lastDate;
  if (today().startsWith(current.month)) return today();
  return `${current.month}-01`;
}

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
  if (name === 'plan') return { name, classId: parts[1] || null };
  if (name === 'changes') return { name, date: parts[1] || today() };
  if (name === 'sync') return { name };
  return { name: 'day', date: today() };
}

async function render() {
  const route = parseRoute();
  // 1日表示・授業ページで見た日を覚えておく（カレンダーとの切り替えで使う）
  if ((route.name === 'day' || route.name === 'lesson') && /^\d{4}-\d{2}-\d{2}$/.test(route.date || '')) {
    lastDate = route.date;
  }
  // 上のバーのどのボタンを光らせるか
  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === route.name || (route.name === 'lesson' && b.dataset.nav === 'day'));
  });
  try {
    if (route.name === 'day') await renderDay(route.date);
    else if (route.name === 'calendar') await renderCalendar(route.month);
    else if (route.name === 'lesson') await renderLesson(route.date, route.period);
    else if (route.name === 'settings') await renderSettings();
    else if (route.name === 'plan') await renderProgress(view, route.classId);
    else if (route.name === 'changes') await renderChanges(view, route.date, classesById);
    else if (route.name === 'sync') await renderSync(view);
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
// 1日表示・カレンダー表示
// 中身は js/day-view.js と js/calendar-view.js にあります。
// -------------------------------------------------------------
async function renderDay(date) {
  await renderDayView({ view, classesById, go }, date);
}

async function renderCalendar(month) {
  await renderCalendarView({ view, classesById, go, selectedDate: lastDate }, month);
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
  view.innerHTML = `
    <section class="lesson-view" style="--class-color:${cls?.color || '#999'}">
      <div class="date-nav">
        <button type="button" id="back" aria-label="1日表示へ戻る">◀ ${formatDate(date)}</button>
      </div>
      <h1 class="lesson-title"><span class="class-badge">${esc(cls?.name || slot.classId)}</span> ${period}時間目</h1>

      <!-- この時間の内容（予定・チェック・まとめる/分ける など）は plan-view.js が作る -->
      <div class="card" id="plan-card"><p class="loading">予定を読み込み中…</p></div>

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

  // 「この時間の内容」カード（予定機能）。チェックや予定の変更をしたら、このカードだけ描き直す
  const planCard = document.getElementById('plan-card');
  const drawPlanCard = guard('この時間の予定の表示', () =>
    renderLessonPlanCard(planCard, date, period, cls || { id: slot.classId, name: slot.classId, tracksProgress: false }, () => drawPlanCard()));

  // 手書きメモと写真（js/ink.js と js/photos.js）
  const lessonInfo = { date, period, classId: slot.classId };
  guard('手書きメモの準備', mountInkEditor)(document.getElementById('ink-area'), lessonInfo);
  guard('写真の欄の準備', mountPhotos)(document.getElementById('photo-area'), lessonInfo);

  await drawPlanCard();
}

// -------------------------------------------------------------
// 設定画面
// -------------------------------------------------------------

/** 時間割 1 つ分のカード（曜日が横、時限が縦の表） */
function timetableCard(tt) {
  const wds = ['mon', 'tue', 'wed', 'thu', 'fri'];
  const maxP = Math.max(...wds.map((w) => (tt.days[w] || []).length));
  let rows = '';
  for (let p = 1; p <= maxP; p++) {
    rows += `<tr><th>${p}</th>${wds.map((w) => {
      const s = (tt.days[w] || [])[p - 1];
      if (!s) return '<td class="tt-none">―</td>';
      const color = s.kind === 'lesson' ? classesById[s.classId]?.color : 'transparent';
      return `<td class="tt-${s.kind}" style="--class-color:${color}">${esc(slotTitle(s))}</td>`;
    }).join('')}</tr>`;
  }
  const from = tt.validFrom ? formatDate(tt.validFrom) : '';
  const to = tt.validTo ? formatDate(tt.validTo) : '';
  // 学期の途中で授業が終わるクラス（3年生など）
  const ends = Object.entries(tt.classLastDay || {})
    .map(([id, d]) => `${esc(classesById[id]?.name || id)}は${formatDate(d)}まで`).join('、');
  return `
      <div class="card">
        <h2>基本の時間割（${esc(tt.name)}）</h2>
        ${from || to ? `<p>使う期間：${from}～${to}（日付で自動的に切り替わります）</p>` : ''}
        ${ends ? `<p>${ends}（そのあとのコマは空きになります）</p>` : ''}
        <table class="tt-table">
          <thead><tr><th></th>${wds.map((w) => `<th>${WEEKDAY_LABELS[w]}</th>`).join('')}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <p class="hint">この時間割は、家で同期用のスプレッドシートの「${esc(SHEET.timetable(tt))}」シートを直し、上の「⇅ 同期」で取り込めます。</p>
      </div>`;
}

async function renderSettings() {
  const settings = await db.get('settings', 'app');
  const timetables = currentAndUpcoming(await db.getAll('timetables'), today()); // 今の学期と、これからの学期
  const counts = {};
  for (const name of Object.keys(db.STORES)) counts[name] = await db.count(name);
  const curricula = await db.getAll('curricula');
  let storageText = '（わかりません）';
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    storageText = `${(est.usage / 1024 / 1024).toFixed(1)} MB 使用中／${persisted ? '消されない設定になっています' : 'まだ「消されない設定」ではありません'}`;
  }

  view.innerHTML = `
    <section class="settings-view">
      <h1>設定</h1>

      ${timetables.map(timetableCard).join('')}

      <div class="card">
        <h2>単元一覧</h2>
        <p>${curricula.length
          ? curricula.map((c) => `${c.grade}年：${c.items.length}項目`).join('　')
          : 'まだ読み込んでいません。'}</p>
        <button type="button" id="units-bundled">アプリに入っている単元一覧を読み込む</button>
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

  // アプリに入っている単元一覧（data/units.json）を読み込む
  document.getElementById('units-bundled').onclick = guard('単元一覧の読み込み', async () => {
    const records = await importBundledUnits();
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
    await ensureTimetables(DEFAULT_TIMETABLES);
    await loadClasses();
    alert('消しました。最初の状態に戻りました。');
    go(`#/day/${today()}`);
  });
}

start();
