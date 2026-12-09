// =============================================================
// sw.js  ―  オフラインで動かすためのしくみ（Service Worker）
// -------------------------------------------------------------
// 1回ネットにつながった状態で開くと、アプリのファイルを
// タブレットの中に保存（キャッシュ）します。
// そのあとは、ネットがなくてもキャッシュから開けます。
//
// ★アプリのファイルを直したら、CACHE_VERSION の数字を変えること。
//   変えないと、タブレットは古いファイルを使い続けます。
// =============================================================

const CACHE_VERSION = 'v0.5.0';
const CACHE_NAME = `lesson-notebook-${CACHE_VERSION}`;

// キャッシュするファイルの一覧（ファイルを増やしたらここにも書き足す）
const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './css/ink-photo.css',
  './css/plan.css',
  './js/app.js',
  './js/db.js',
  './js/errors.js',
  './js/schema.js',
  './js/timetable.js',
  './js/default-data.js',
  './js/view-utils.js',
  './js/plan-bridge.js',
  './js/day-view.js',
  './js/calendar-view.js',
  './js/lesson-record.js',
  './js/ink.js',
  './js/photos.js',
  // 予定機能
  './js/holidays.js',
  './js/plan-core.js',
  './js/plan.js',
  './js/plan-view.js',
  './data/units.json',
  // 同期（Google ドライブ・スプレッドシート）
  './js/sync/google-api.js',
  './js/sync/google-auth.js',
  './js/sync/merge.js',
  './js/sync/sheets-format.js',
  './js/sync/ink-render.js',
  './js/sync/sync.js',
  './js/sync/sync-view.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

// インストール：ファイルをまとめてキャッシュに入れる
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_FILES))
      .then(() => console.log(`[sw] ${CACHE_NAME} を保存しました`))
      .catch((err) => console.error('[sw] キャッシュの保存に失敗しました。APP_FILES のファイル名を確認してください。', err))
  );
});

// 有効化：古い版のキャッシュを消す
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith('lesson-notebook-') && k !== CACHE_NAME).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

// 画面の「更新する」ボタンから呼ばれる：新しい版にすぐ切り替える
self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

// ファイルの読み込み：まずキャッシュを見て、なければネットから取る
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                          // 保存・送信はそのまま
  if (new URL(req.url).origin !== self.location.origin) return; // Google など外のサイトはそのまま

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(req).catch(() => {
        // オフラインで画面を開こうとしたときは、トップページを返す
        if (req.mode === 'navigate') return caches.match('./index.html');
        return new Response('オフラインのため読み込めません', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      });
    })
  );
});
