// =============================================================
// ink-render.js  ―  手書きメモ（線のデータ）を PNG 画像にする
// -------------------------------------------------------------
// タブレットには手書きを「点の並び」で保存しています（docs/DATA_MODEL.md の inks）。
// ドライブでは画像のほうが見やすいので、同期のときに PNG 画像に描き直して送ります。
//
// ※手書き機能（別の作業）で描き方を変えたら、ここも合わせると
//   ドライブの画像がタブレットの見た目と同じになります。
// =============================================================

const MAX_SIDE = 2400; // 画像の長い辺の最大（大きすぎると送るのに時間がかかる）

/**
 * 手書き 1 ページ → PNG の Blob
 * 手書き機能（js/ink.js）に inkToPngBlob があれば、タブレットと同じ描き方になるようにそれを使う。
 * なければ（手書き機能がまだ入っていない版など）、下の簡単な描き方を使う。
 * @param {object} ink  inks ストアの 1 件
 */
export async function renderInkToPng(ink) {
  try {
    const inkModule = await import('../ink.js');
    if (typeof inkModule.inkToPngBlob === 'function') return await inkModule.inkToPngBlob(ink, 1600);
  } catch (err) {
    console.warn('[sync] js/ink.js の画像化が使えないので、同期用の描き方を使います', err?.message);
  }
  return renderSimple(ink);
}

/** 同期用の簡単な描き方 */
async function renderSimple(ink) {
  const w = Number(ink.width) || 1600;
  const h = Number(ink.height) || 2263;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));

  // 1) 背景（白＋方眼や罫線）
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawBackground(ctx, ink.background, canvas.width, canvas.height, scale);

  // 2) 線は別の透明な紙に描く（消しゴムで背景まで消えないように）
  const layer = document.createElement('canvas');
  layer.width = canvas.width;
  layer.height = canvas.height;
  const lctx = layer.getContext('2d');
  lctx.scale(scale, scale);
  for (const stroke of ink.strokes || []) drawStroke(lctx, stroke);

  // 3) 背景の上に線を重ねる
  ctx.drawImage(layer, 0, 0);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(`手書き ${ink.id} を画像にできませんでした`))), 'image/png');
  });
}

/** 方眼（grid）や罫線（lines）を描く */
function drawBackground(ctx, kind, width, height, scale) {
  if (kind !== 'grid' && kind !== 'lines') return;
  const step = 40 * scale;
  ctx.strokeStyle = '#dbeafe';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = step; y < height; y += step) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
  if (kind === 'grid') for (let x = step; x < width; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
  ctx.stroke();
}

/** 線 1 本を描く。筆圧（0～1）で太さを変える */
function drawStroke(ctx, stroke) {
  const pts = stroke.points || [];
  if (!pts.length) return;
  const size = Number(stroke.size) || 3;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (stroke.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out'; // 消しゴム：描いたところを透明にする
    ctx.strokeStyle = 'rgba(0,0,0,1)';
  } else {
    ctx.strokeStyle = stroke.color || '#111827';
    if (stroke.tool === 'marker') ctx.globalAlpha = 0.35; // マーカーは半透明
  }

  if (pts.length === 1) {
    // 点だけのとき
    const [x, y, p = 0.5] = pts[0];
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.arc(x, y, widthOf(stroke, size, p) / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0, p0 = 0.5] = pts[i - 1];
      const [x1, y1, p1 = 0.5] = pts[i];
      ctx.lineWidth = widthOf(stroke, size, (p0 + p1) / 2);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** 筆圧から線の太さを決める（ペンだけ筆圧で変える） */
function widthOf(stroke, size, pressure) {
  if (stroke.tool !== 'pen') return size;
  const p = Math.max(0, Math.min(1, Number(pressure) || 0.5));
  return size * (0.4 + p * 1.2);
}
