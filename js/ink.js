// =============================================================
// ink.js  ―  ペンの筆圧に対応した手書きメモ
// -------------------------------------------------------------
// ・Pointer Events（ペン・指・マウスを同じように扱えるしくみ）で線を書きます。
// ・ペンの筆圧（e.pressure：0～1）で線の太さが変わります。
// ・線は「点の並び」として保存します（画像ではない）。
//   座標はいつも 横 1600 × 縦 2263（A4 のたて長）の紙の上の位置で持つので、
//   画面の大きさが変わっても同じように表示できます。
// ・書き終わって少したつと、自動でタブレットの中（IndexedDB の inks）に保存します。
//
// 使い方（app.js から）：
//   mountInkEditor(入れる場所の要素, { date, period, classId });
//
// うまく書けないときは、Chrome の開発者ツールの Console に
// [ink] で始まる記録が出ます。
// =============================================================

import * as db from './db.js';
import { guard, showError } from './errors.js';
import { randomId, nowIso, lessonId } from './schema.js';
import { linkToLesson, unlinkFromLesson } from './lesson-record.js';

// 紙の大きさ（保存する座標の基準）。変えると今までのメモの位置がずれるので変えない。
export const PAGE_WIDTH = 1600;
export const PAGE_HEIGHT = 2263;

// 道具の選びかた（ボタンに出る名前と色）
const PEN_COLORS = [
  { color: '#111827', label: '黒' },
  { color: '#dc2626', label: '赤' },
  { color: '#2563eb', label: '青' },
];
const MARKER_COLOR = '#facc15';         // 黄色の蛍光ペン
const MARKER_ALPHA = 0.35;              // 蛍光ペンの透け具合
const SIZES = [                         // 太さ（紙の座標での太さ）
  { size: 3, label: '細' },
  { size: 6, label: '中' },
  { size: 11, label: '太' },
];
const ERASER_RADIUS = 24;               // 消しゴムが届く範囲（紙の座標）
const SAVE_DELAY_MS = 800;              // 書き終わってから保存するまでの待ち時間
const BACKGROUNDS = [
  { id: 'grid', label: '方眼' },
  { id: 'lines', label: '罫線' },
  { id: 'blank', label: '無地' },
];

// 「指でも書く」の設定はタブレットに覚えておく（データではなく好みなので localStorage）
const FINGER_KEY = 'ink.fingerDraws';

// -------------------------------------------------------------
// 描く道具（保存した線を絵にする）。同期で PNG にするときにも使う。
// -------------------------------------------------------------

/** 筆圧から線の太さを決める。pressure 0 → 細め、1 → 太め */
export function widthFor(size, pressure) {
  const p = Number.isFinite(pressure) ? pressure : 0.5;
  return size * (0.35 + 1.3 * p);
}

/** 背景（方眼・罫線・無地）を描く */
export function drawBackground(ctx, background) {
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  if (background === 'grid' || background === 'lines') {
    const step = 80;
    ctx.strokeStyle = background === 'grid' ? '#dbeafe' : '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let y = step; y < PAGE_HEIGHT; y += step) { ctx.moveTo(0, y); ctx.lineTo(PAGE_WIDTH, y); }
    if (background === 'grid') {
      for (let x = step; x < PAGE_WIDTH; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, PAGE_HEIGHT); }
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** 2 点のまん中 */
function mid(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** 線 1 本を描く */
export function drawStroke(ctx, stroke) {
  const pts = stroke.points;
  if (!pts || pts.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  if (stroke.tool === 'marker') {
    // 蛍光ペン：太さは一定。1 本の線としてまとめて描く（重なりが濃くならない）
    ctx.globalAlpha = MARKER_ALPHA;
    ctx.lineWidth = stroke.size * 4;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.1, pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // ペン：点ごとに筆圧で太さを変える。角が出ないよう、まん中の点を通る曲線でつなぐ
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], widthFor(stroke.size, pts[0][2]) / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  let from = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const isLast = i === pts.length - 1;
    const ctrl = pts[i - 1];
    const to = isLast ? pts[i] : mid(pts[i - 1], pts[i]);
    ctx.beginPath();
    ctx.lineWidth = widthFor(stroke.size, (ctrl[2] + pts[i][2]) / 2);
    ctx.moveTo(from[0], from[1]);
    if (i === 1) ctx.lineTo(to[0], to[1]);
    else ctx.quadraticCurveTo(ctrl[0], ctrl[1], to[0], to[1]);
    ctx.stroke();
    from = to;
  }
  ctx.restore();
}

/** 1 ページ全部（背景＋線）を描く。ctx は紙の座標に合わせて拡大してあること */
export function drawPage(ctx, page) {
  drawBackground(ctx, page.background);
  for (const s of page.strokes) drawStroke(ctx, s);
}

/**
 * 手書き 1 ページを PNG 画像（Blob）にする。同期でドライブへ送るときに使う。
 * @param ink  inks ストアの 1 件
 * @param outWidth 画像の横幅（px）
 */
export async function inkToPngBlob(ink, outWidth = 1200) {
  const scale = outWidth / PAGE_WIDTH;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PAGE_WIDTH * scale);
  canvas.height = Math.round(PAGE_HEIGHT * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  drawPage(ctx, ink);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('手書きを画像にできませんでした'))), 'image/png');
  });
}

// -------------------------------------------------------------
// 消しゴムの当たり判定：点 p と線分 a-b の距離
// -------------------------------------------------------------
function distToSegment(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function strokeHit(stroke, p) {
  const pts = stroke.points;
  const reach = ERASER_RADIUS + (stroke.tool === 'marker' ? stroke.size * 2 : stroke.size);
  if (pts.length === 1) return Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) <= reach;
  for (let i = 1; i < pts.length; i++) {
    if (distToSegment(p, pts[i - 1], pts[i]) <= reach) return true;
  }
  return false;
}

// -------------------------------------------------------------
// 画面に手書きの道具を組み立てる
// -------------------------------------------------------------

/**
 * @param {HTMLElement} host  手書きを入れる場所
 * @param {{date:string, period:number, classId:string}} lesson どの授業のメモか
 */
export async function mountInkEditor(host, lesson) {
  const lid = lessonId(lesson.date, lesson.period);

  // ---- 保存してあるページを読み出す ----
  const saved = await db.getAllByIndex('inks', 'lessonId', lid);
  saved.sort((a, b) => a.pageNo - b.pageNo);
  // pages[i] = { record: inks の 1 件, dirty: 保存がまだか, isNew: まだ一度も保存していないか }
  const pages = saved.map((rec) => ({ record: rec, dirty: false, isNew: false }));
  if (pages.length === 0) pages.push(newPage(1));
  console.log(`[ink] ${lid} の手書きを ${saved.length} ページ読み出しました`);

  function newPage(pageNo) {
    return {
      record: {
        id: randomId('ink'), lessonId: lid, pageNo,
        width: PAGE_WIDTH, height: PAGE_HEIGHT,
        background: 'grid', strokes: [], updatedAt: nowIso(), driveFileId: null,
      },
      dirty: false,
      isNew: true,
    };
  }

  // ---- 今の状態 ----
  const state = {
    pageIndex: 0,
    tool: 'pen',               // 'pen' | 'marker' | 'eraser'
    color: PEN_COLORS[0].color,
    size: SIZES[0].size,
    fingerDraws: localStorage.getItem(FINGER_KEY) === '1',
    undo: [],                  // 元に戻すための記録（ページを変えると空になる）
    redo: [],
  };
  const page = () => pages[state.pageIndex];

  // ---- 画面の部品 ----
  host.innerHTML = `
    <div class="ink-editor">
      <div class="ink-toolbar">
        <div class="ink-group" data-group="tool">
          ${PEN_COLORS.map((c) => `<button type="button" class="ink-btn" data-tool="pen" data-color="${c.color}" title="ペン（${c.label}）"><i class="swatch" style="background:${c.color}"></i>${c.label}</button>`).join('')}
          <button type="button" class="ink-btn" data-tool="marker" title="蛍光ペン"><i class="swatch marker"></i>蛍光</button>
          <button type="button" class="ink-btn" data-tool="eraser" title="消しゴム（さわった線を消す）">消す</button>
        </div>
        <div class="ink-group" data-group="size">
          ${SIZES.map((s) => `<button type="button" class="ink-btn" data-size="${s.size}">${s.label}</button>`).join('')}
        </div>
        <div class="ink-group">
          <button type="button" class="ink-btn" data-act="undo" title="元に戻す">↶ 戻す</button>
          <button type="button" class="ink-btn" data-act="redo" title="やり直す">↷</button>
        </div>
        <div class="ink-group">
          <button type="button" class="ink-btn" data-act="finger" title="指でも書くかどうか">✋ 指で書く</button>
          <button type="button" class="ink-btn" data-act="full" title="画面いっぱいにする">⤢ 大きく</button>
        </div>
      </div>
      <div class="ink-scroll">
        <div class="ink-stage">
          <canvas class="ink-base"></canvas>
          <canvas class="ink-live"></canvas>
        </div>
      </div>
      <div class="ink-pagebar">
        <button type="button" class="ink-btn" data-act="prev" aria-label="前のページ">◀</button>
        <span class="ink-pageno"></span>
        <button type="button" class="ink-btn" data-act="next" aria-label="次のページ">▶</button>
        <button type="button" class="ink-btn" data-act="add">＋ページ</button>
        <select class="ink-bg" aria-label="紙の種類">
          ${BACKGROUNDS.map((b) => `<option value="${b.id}">${b.label}</option>`).join('')}
        </select>
        <button type="button" class="ink-btn" data-act="clear">このページを消す</button>
        <span class="ink-status"></span>
      </div>
    </div>`;

  const editor = host.querySelector('.ink-editor');
  const scroller = host.querySelector('.ink-scroll');
  const stage = host.querySelector('.ink-stage');
  const baseCanvas = host.querySelector('.ink-base');
  const liveCanvas = host.querySelector('.ink-live');
  const baseCtx = baseCanvas.getContext('2d');
  const liveCtx = liveCanvas.getContext('2d');
  const statusEl = host.querySelector('.ink-status');
  const bgSelect = host.querySelector('.ink-bg');

  // ---- キャンバスの大きさを画面に合わせる ----
  let scale = 1; // 紙の座標 → キャンバスの画素
  function resize() {
    const cssWidth = stage.clientWidth;
    if (!cssWidth) return; // まだ画面に出ていない
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssWidth * (PAGE_HEIGHT / PAGE_WIDTH) * dpr);
    stage.style.height = `${cssWidth * (PAGE_HEIGHT / PAGE_WIDTH)}px`;
    for (const c of [baseCanvas, liveCanvas]) { c.width = w; c.height = h; }
    scale = w / PAGE_WIDTH;
    redrawBase();
  }
  function setTransform(ctx) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }
  function redrawBase() {
    setTransform(baseCtx);
    drawPage(baseCtx, page().record);
  }
  function clearLive() {
    liveCtx.setTransform(1, 0, 0, 1, 0, 0);
    liveCtx.clearRect(0, 0, liveCanvas.width, liveCanvas.height);
  }
  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);

  // ---- ボタンの見た目を今の状態に合わせる ----
  function refreshUi() {
    host.querySelectorAll('[data-tool]').forEach((b) => {
      const on = b.dataset.tool === state.tool && (state.tool !== 'pen' || b.dataset.color === state.color);
      b.classList.toggle('on', on);
    });
    host.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('on', Number(b.dataset.size) === state.size));
    host.querySelector('[data-act="finger"]').classList.toggle('on', state.fingerDraws);
    host.querySelector('[data-act="undo"]').disabled = state.undo.length === 0;
    host.querySelector('[data-act="redo"]').disabled = state.redo.length === 0;
    host.querySelector('[data-act="prev"]').disabled = state.pageIndex === 0;
    host.querySelector('[data-act="next"]').disabled = state.pageIndex === pages.length - 1;
    host.querySelector('.ink-pageno').textContent = `${state.pageIndex + 1} / ${pages.length} ページ`;
    host.querySelector('[data-act="full"]').textContent = editor.classList.contains('ink-full') ? '✕ 小さく' : '⤢ 大きく';
    bgSelect.value = page().record.background;
    liveCanvas.style.cursor = state.tool === 'eraser' ? 'cell' : 'crosshair';
  }

  // ---- 保存 ----
  let saveTimer = null;
  function markDirty() {
    page().dirty = true;
    page().record.updatedAt = nowIso();
    statusEl.textContent = '保存待ち…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveAll(), SAVE_DELAY_MS);
  }
  const saveAll = guard('手書きメモの保存', async () => {
    clearTimeout(saveTimer);
    for (const p of pages) {
      if (!p.dirty) continue;
      p.dirty = false; // 先に下げる（保存中に書いたら、もう一度保存されるように）
      await db.put('inks', p.record);
      if (p.isNew) {
        await linkToLesson(lesson, 'inkIds', p.record.id);
        p.isNew = false;
      }
      console.log(`[ink] ${p.record.id}（${p.record.pageNo}ページ目、線 ${p.record.strokes.length} 本）を保存`);
    }
    statusEl.textContent = `保存しました ${new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
  });

  // ---- 元に戻す／やり直す ----
  function applyAction(action, reverse) {
    const strokes = page().record.strokes;
    if (action.type === 'add') {
      if (reverse) strokes.splice(strokes.indexOf(action.stroke), 1);
      else strokes.push(action.stroke);
    } else if (action.type === 'erase') {
      if (reverse) {
        // 消した線を元の位置に戻す（前から順に）
        for (const r of [...action.removed].sort((a, b) => a.index - b.index)) strokes.splice(r.index, 0, r.stroke);
      } else {
        for (const r of [...action.removed].sort((a, b) => b.index - a.index)) strokes.splice(r.index, 1);
      }
    } else if (action.type === 'clear') {
      page().record.strokes = reverse ? action.before : [];
    }
  }
  function undo() {
    const a = state.undo.pop();
    if (!a) return;
    applyAction(a, true);
    state.redo.push(a);
    redrawBase(); markDirty(); refreshUi();
  }
  function redo() {
    const a = state.redo.pop();
    if (!a) return;
    applyAction(a, false);
    state.undo.push(a);
    redrawBase(); markDirty(); refreshUi();
  }
  function pushAction(a) {
    state.undo.push(a);
    if (state.undo.length > 100) state.undo.shift();
    state.redo = [];
  }

  // ---- ペンで書く（Pointer Events） ----
  let current = null;     // 書いている途中の線 { stroke, pointerId, start }
  let erasing = null;     // 消している途中 { pointerId, removed: [] }
  let scrolling = null;   // 指でスクロール中 { pointerId, lastY }
  let rafPending = false;

  /** 画面の位置 → 紙の座標 */
  function toPaper(e) {
    const rect = liveCanvas.getBoundingClientRect();
    return [
      Math.round(((e.clientX - rect.left) * PAGE_WIDTH / rect.width) * 10) / 10,
      Math.round(((e.clientY - rect.top) * PAGE_HEIGHT / rect.height) * 10) / 10,
    ];
  }
  /** 筆圧を 0～1 で読む。ペン以外や 0 のときは 0.5（ふつう）にする */
  function pressureOf(e) {
    if (e.pointerType === 'pen' && e.pressure > 0) return Math.round(e.pressure * 100) / 100;
    return 0.5;
  }
  /** ペンのボタン（横のボタン・後ろの消しゴム）が押されているか */
  function isPenEraser(e) {
    return e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) || (e.buttons & 2));
  }
  /** 書き途中の線を、上のキャンバスに描き直す（1 コマに 1 回） */
  function scheduleLive() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      clearLive();
      if (current) { setTransform(liveCtx); drawStroke(liveCtx, current.stroke); }
    });
  }
  function eraseAt(p) {
    const strokes = page().record.strokes;
    let changed = false;
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (strokeHit(strokes[i], p)) {
        erasing.removed.push({ index: i, stroke: strokes[i] });
        strokes.splice(i, 1);
        changed = true;
      }
    }
    if (changed) redrawBase();
  }

  liveCanvas.addEventListener('pointerdown', (e) => {
    try {
      // 指で触ったとき：「指で書く」がオフなら、ページを動かす（スクロール）
      if (e.pointerType === 'touch' && !state.fingerDraws) {
        if (current || erasing) return; // ペンで書いている最中の手のひらは無視
        scrolling = { pointerId: e.pointerId, lastY: e.clientY, lastX: e.clientX };
        liveCanvas.setPointerCapture(e.pointerId);
        return;
      }
      if (current || erasing) return; // 2 本目の指などは無視
      e.preventDefault();
      liveCanvas.setPointerCapture(e.pointerId);
      const p = toPaper(e);
      if (state.tool === 'eraser' || isPenEraser(e)) {
        erasing = { pointerId: e.pointerId, removed: [] };
        eraseAt(p);
        return;
      }
      current = {
        pointerId: e.pointerId,
        start: e.timeStamp,
        stroke: {
          tool: state.tool,
          color: state.tool === 'marker' ? MARKER_COLOR : state.color,
          size: state.size,
          points: [[p[0], p[1], pressureOf(e), 0]],
        },
      };
      scheduleLive();
    } catch (err) { showError('手書き（書き始め）', err); }
  });

  liveCanvas.addEventListener('pointermove', (e) => {
    try {
      if (scrolling && e.pointerId === scrolling.pointerId) {
        const target = editor.classList.contains('ink-full') ? scroller : document.scrollingElement;
        target.scrollBy(scrolling.lastX - e.clientX, scrolling.lastY - e.clientY);
        scrolling.lastY = e.clientY; scrolling.lastX = e.clientX;
        return;
      }
      // ペンの動きは細かく届く（getCoalescedEvents）ので、全部拾うとなめらかになる
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const list = events.length ? events : [e];
      if (erasing && e.pointerId === erasing.pointerId) {
        for (const ev of list) eraseAt(toPaper(ev));
        return;
      }
      if (!current || e.pointerId !== current.pointerId) return;
      const pts = current.stroke.points;
      for (const ev of list) {
        const p = toPaper(ev);
        const last = pts[pts.length - 1];
        if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 1) continue; // ほぼ同じ点は省く
        pts.push([p[0], p[1], pressureOf(ev), Math.round(ev.timeStamp - current.start)]);
      }
      scheduleLive();
    } catch (err) { showError('手書き（書いている途中）', err); }
  });

  function endPointer(e) {
    try {
      if (scrolling && e.pointerId === scrolling.pointerId) { scrolling = null; return; }
      if (erasing && e.pointerId === erasing.pointerId) {
        if (erasing.removed.length) {
          pushAction({ type: 'erase', removed: erasing.removed });
          markDirty();
        }
        erasing = null;
        refreshUi();
        return;
      }
      if (!current || e.pointerId !== current.pointerId) return;
      const stroke = current.stroke;
      current = null;
      page().record.strokes.push(stroke);
      pushAction({ type: 'add', stroke });
      // 書いた線を下のキャンバスに写し、上を空にする
      setTransform(baseCtx);
      drawStroke(baseCtx, stroke);
      clearLive();
      markDirty();
      refreshUi();
    } catch (err) { showError('手書き（書き終わり）', err); }
  }
  liveCanvas.addEventListener('pointerup', endPointer);
  liveCanvas.addEventListener('pointercancel', endPointer);
  // 長押しメニューが出ないようにする
  liveCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- ボタン ----
  host.querySelector('.ink-toolbar').addEventListener('click', guard('手書きの道具の切りかえ', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.tool) {
      state.tool = btn.dataset.tool;
      if (btn.dataset.color) state.color = btn.dataset.color;
    }
    if (btn.dataset.size) state.size = Number(btn.dataset.size);
    if (btn.dataset.act === 'undo') undo();
    if (btn.dataset.act === 'redo') redo();
    if (btn.dataset.act === 'finger') {
      state.fingerDraws = !state.fingerDraws;
      localStorage.setItem(FINGER_KEY, state.fingerDraws ? '1' : '0');
    }
    if (btn.dataset.act === 'full') toggleFull();
    refreshUi();
  }));

  host.querySelector('.ink-pagebar').addEventListener('click', guard('手書きのページ操作', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'prev' && state.pageIndex > 0) goPage(state.pageIndex - 1);
    if (act === 'next' && state.pageIndex < pages.length - 1) goPage(state.pageIndex + 1);
    if (act === 'add') {
      const p = newPage(pages.length + 1);
      p.record.background = page().record.background; // 紙の種類は今のページと同じにする
      pages.push(p);
      goPage(pages.length - 1);
    }
    if (act === 'clear') await clearPage();
    refreshUi();
  }));

  bgSelect.addEventListener('change', guard('紙の種類の変更', () => {
    page().record.background = bgSelect.value;
    redrawBase();
    if (page().record.strokes.length || !page().isNew) markDirty();
  }));

  function goPage(index) {
    state.pageIndex = index;
    state.undo = [];
    state.redo = [];
    redrawBase();
    scroller.scrollTop = 0;
  }

  /**
   * 「このページを消す」：線があれば線を全部消す（元に戻せる）。
   * 線がない空のページなら、ページそのものを取り除く。
   */
  async function clearPage() {
    const p = page();
    if (p.record.strokes.length) {
      if (!confirm('このページの線を全部消しますか？（「戻す」で元に戻せます）')) return;
      pushAction({ type: 'clear', before: p.record.strokes });
      p.record.strokes = [];
      redrawBase();
      markDirty();
      return;
    }
    if (pages.length === 1) return; // 最後の 1 ページは残す
    if (!p.isNew) {
      await db.remove('inks', p.record.id);
      await unlinkFromLesson(lesson, 'inkIds', p.record.id);
      console.log(`[ink] 空のページ ${p.record.id} を取り除きました`);
    }
    pages.splice(state.pageIndex, 1);
    // ページ番号を付け直す
    pages.forEach((pg, i) => {
      if (pg.record.pageNo !== i + 1) {
        pg.record.pageNo = i + 1;
        if (!pg.isNew) { pg.dirty = true; pg.record.updatedAt = nowIso(); }
      }
    });
    goPage(Math.min(state.pageIndex, pages.length - 1));
    await saveAll();
  }

  // ---- 大きく（画面いっぱい）表示 ----
  function toggleFull() {
    const full = !editor.classList.contains('ink-full');
    editor.classList.toggle('ink-full', full);
    document.body.classList.toggle('no-scroll', full);
    // 大きさが変わったので描き直す（ResizeObserver でも動くが念のため）
    requestAnimationFrame(resize);
  }

  // ---- 画面を離れるとき・アプリを閉じるときに、保存しわすれがないようにする ----
  const onHide = () => {
    if (!document.contains(host)) { cleanup(); return; }
    if (document.visibilityState === 'hidden') saveAll();
  };
  const onLeave = () => { saveAll(); cleanup(); };
  function cleanup() {
    ro.disconnect();
    document.removeEventListener('visibilitychange', onHide);
    window.removeEventListener('hashchange', onLeave);
    document.body.classList.remove('no-scroll');
  }
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('hashchange', onLeave);

  resize();
  refreshUi();
  if (saved.length) statusEl.textContent = '保存済み';
}
