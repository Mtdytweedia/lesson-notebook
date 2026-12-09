// =============================================================
// photos.js  ―  板書の写真を撮って、その授業に結びつける
// -------------------------------------------------------------
// ・「写真を撮る」でタブレットのカメラが開きます（ネットは使いません）。
// ・撮った写真は長い辺を 2000px に縮めて、タブレットの中（IndexedDB の photos）に保存します。
// ・小さな写真（サムネイル）を押すと、大きく表示されます。
//
// 使い方（app.js から）：
//   mountPhotos(入れる場所の要素, { date, period, classId });
// =============================================================

import * as db from './db.js';
import { guard } from './errors.js';
import { randomId, nowIso, lessonId } from './schema.js';
import { linkToLesson, unlinkFromLesson } from './lesson-record.js';

const MAX_SIDE = 2000;      // 保存する写真の長い辺（px）
const JPEG_QUALITY = 0.85;  // 画質（0～1）。大きいほどきれいで容量が増える

/**
 * 写真を縮めて JPEG にする。
 * createImageBitmap の imageOrientation で、スマホ写真の「向き」も正しく直す。
 */
export async function shrinkImage(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (err) {
    throw new Error(`写真を読み込めませんでした（${file.name || '名前なし'}）。JPEG か PNG の写真を選んでください。くわしく：${err.message}`);
  }
  const ratio = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * ratio);
  const height = Math.round(bitmap.height * ratio);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('写真を JPEG に変換できませんでした'))), 'image/jpeg', JPEG_QUALITY);
  });
  return { blob, width, height };
}

/**
 * @param {HTMLElement} host  写真の欄を入れる場所
 * @param {{date:string, period:number, classId:string}} lesson どの授業の写真か
 */
export async function mountPhotos(host, lesson) {
  const lid = lessonId(lesson.date, lesson.period);
  let photos = [];          // この授業の写真（古い順）
  let urls = new Map();     // 写真 id → 表示用の一時 URL

  host.innerHTML = `
    <div class="photo-actions">
      <label class="file-button primary">📷 写真を撮る
        <input type="file" accept="image/*" capture="environment" hidden data-input="camera">
      </label>
      <label class="file-button">🖼 保存済みの写真から選ぶ
        <input type="file" accept="image/*" multiple hidden data-input="pick">
      </label>
      <span class="photo-status"></span>
    </div>
    <div class="photo-grid"></div>`;
  const grid = host.querySelector('.photo-grid');
  const statusEl = host.querySelector('.photo-status');

  /** 一時 URL を片づける（メモリを使いすぎないように） */
  function releaseUrls() {
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls = new Map();
  }
  function urlOf(photo) {
    if (!urls.has(photo.id)) urls.set(photo.id, URL.createObjectURL(photo.blob));
    return urls.get(photo.id);
  }

  async function load() {
    photos = await db.getAllByIndex('photos', 'lessonId', lid);
    photos.sort((a, b) => (a.takenAt || '').localeCompare(b.takenAt || ''));
    renderGrid();
  }

  function renderGrid() {
    grid.innerHTML = photos.length
      ? photos.map((p, i) => `
          <button type="button" class="photo-thumb" data-index="${i}" aria-label="写真 ${i + 1} を大きく見る">
            <img src="${urlOf(p)}" alt="板書の写真 ${i + 1}" loading="lazy">
          </button>`).join('')
      : '<p class="placeholder">まだ写真はありません。</p>';
  }

  /** 選んだ・撮った写真を保存する */
  const addFiles = guard('写真の保存', async (fileList) => {
    const files = [...fileList];
    if (!files.length) return;
    for (let i = 0; i < files.length; i++) {
      statusEl.textContent = `保存しています… ${i + 1}/${files.length}`;
      const file = files[i];
      const { blob, width, height } = await shrinkImage(file);
      const record = {
        id: randomId('photo'), lessonId: lid,
        blob, mimeType: 'image/jpeg', width, height,
        takenAt: new Date(file.lastModified || Date.now()).toISOString(),
        updatedAt: nowIso(), driveFileId: null,
      };
      await db.put('photos', record);
      await linkToLesson(lesson, 'photoIds', record.id);
      console.log(`[photos] ${record.id} を保存（${width}×${height}、${Math.round(blob.size / 1024)} KB）`);
    }
    statusEl.textContent = `${files.length} 枚保存しました`;
    await load();
  });

  host.querySelectorAll('input[type="file"]').forEach((input) => {
    input.addEventListener('change', async () => {
      await addFiles(input.files);
      input.value = ''; // 同じ写真をもう一度選べるように空にする
    });
  });

  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('.photo-thumb');
    if (btn) openViewer(Number(btn.dataset.index));
  });

  // ---------------------------------------------------------
  // 大きく見る画面（写真の上に重ねて出す）
  // ---------------------------------------------------------
  function openViewer(startIndex) {
    let index = startIndex;
    const overlay = document.createElement('div');
    overlay.className = 'photo-viewer';
    overlay.innerHTML = `
      <div class="pv-bar">
        <button type="button" data-act="close">✕ 閉じる</button>
        <button type="button" data-act="prev" aria-label="前の写真">◀</button>
        <span class="pv-count"></span>
        <button type="button" data-act="next" aria-label="次の写真">▶</button>
        <button type="button" data-act="zoom">🔍 拡大</button>
        <button type="button" data-act="delete" class="danger-button">この写真を消す</button>
      </div>
      <div class="pv-body"><img alt="板書の写真"></div>`;
    document.body.appendChild(overlay);
    document.body.classList.add('no-scroll');
    const img = overlay.querySelector('img');
    const body = overlay.querySelector('.pv-body');

    function show() {
      const p = photos[index];
      img.src = urlOf(p);
      overlay.querySelector('.pv-count').textContent = `${index + 1} / ${photos.length}`;
      overlay.querySelector('[data-act="prev"]').disabled = index === 0;
      overlay.querySelector('[data-act="next"]').disabled = index === photos.length - 1;
      body.classList.remove('zoomed');
      overlay.querySelector('[data-act="zoom"]').textContent = '🔍 拡大';
    }
    function close() {
      overlay.remove();
      document.body.classList.remove('no-scroll');
      window.removeEventListener('hashchange', close);
    }
    // タブレットの「戻る」で画面が変わったときも閉じる
    window.addEventListener('hashchange', close);

    overlay.addEventListener('click', guard('写真の表示', async (e) => {
      const act = e.target.closest('button')?.dataset.act;
      if (act === 'close') close();
      if (act === 'prev' && index > 0) { index--; show(); }
      if (act === 'next' && index < photos.length - 1) { index++; show(); }
      if (act === 'zoom') {
        const zoomed = body.classList.toggle('zoomed');
        e.target.textContent = zoomed ? '🔍 全体' : '🔍 拡大';
      }
      if (act === 'delete') {
        if (!confirm('この写真を消しますか？元に戻せません。')) return;
        const p = photos[index];
        await db.remove('photos', p.id);
        await unlinkFromLesson(lesson, 'photoIds', p.id);
        console.log(`[photos] ${p.id} を消しました`);
        URL.revokeObjectURL(urls.get(p.id));
        urls.delete(p.id);
        photos.splice(index, 1);
        renderGrid();
        if (!photos.length) { close(); return; }
        index = Math.min(index, photos.length - 1);
        show();
      }
    }));
    show();
  }

  // 画面を離れたら一時 URL を片づける
  const onLeave = () => { releaseUrls(); window.removeEventListener('hashchange', onLeave); };
  window.addEventListener('hashchange', onLeave);

  await load();
}
