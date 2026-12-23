// =============================================================
// 同期の流れを、ブラウザで「練習用の Google」（本物ではない）相手に確かめるテスト
// -------------------------------------------------------------
// 本物の Google には一切つながりません。ドライブとスプレッドシートの
// 返事をこのファイルの中でまねして、同期の動きだけを確かめます。
// 動かし方（パソコン・Playwright が入っているとき）：
//   node tests/e2e-sync-mock.mjs
// =============================================================
import { createRequire } from 'module';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node-tools/node_modules/playwright')); }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNITS = process.env.UNITS_JSON || '/mnt/project-files/単元一覧/units.json';
const PORT = 8765;

// ---------- アプリのファイルを配る小さなサーバー ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT);

// ---------- 練習用の Google（ドライブ・スプレッドシートのまね） ----------
let n = 0;
const newId = (p) => `${p}${++n}`;
const files = new Map();
const books = new Map();
const calls = { uploads: 0, replaces: 0 };
const nowIso = () => new Date().toISOString();
const touch = (fid) => { const f = files.get(fid); if (f) f.modifiedTime = nowIso(); };
const reply = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const sheetTitle = (r) => r.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'");

async function mockGoogle(route) {
  const req = route.request();
  const url = new URL(req.url());
  const m = req.method();
  const p = url.pathname;

  if (url.host === 'www.googleapis.com' && p.startsWith('/upload/drive/v3/files')) {
    if (m === 'POST') {
      const raw = req.postDataBuffer().toString('latin1');
      const meta = JSON.parse(Buffer.from(raw.split('\r\n\r\n')[1].split('\r\n--')[0], 'latin1').toString('utf8'));
      const fid = newId('file');
      files.set(fid, { id: fid, ...meta, trashed: false, modifiedTime: nowIso() });
      calls.uploads++;
      return reply(route, { id: fid, name: meta.name });
    }
    calls.replaces++;
    return reply(route, { id: p.split('/').pop() });
  }
  if (url.host === 'www.googleapis.com' && p.startsWith('/drive/v3/files')) {
    const fid = p.split('/')[4];
    if (m === 'GET' && fid) { const f = files.get(fid); return f ? reply(route, f) : reply(route, { error: { message: 'not found' } }, 404); }
    if (m === 'GET') {
      const q = url.searchParams.get('q');
      let list = [...files.values()].filter((f) => !f.trashed);
      if (q.includes('appProperties')) { const v = /value='(\w+)'/.exec(q)[1]; list = list.filter((f) => f.appProperties?.lessonNotebook === v); }
      const nm = /name = '([^']+)'/.exec(q);
      if (nm) { const par = /'([^']+)' in parents/.exec(q)[1]; list = list.filter((f) => f.name === nm[1] && f.parents?.includes(par)); }
      return reply(route, { files: list });
    }
    if (m === 'POST') {
      const meta = JSON.parse(req.postData());
      const isSheet = meta.mimeType.includes('spreadsheet');
      const fid = newId(isSheet ? 'ss' : 'folder');
      files.set(fid, { id: fid, ...meta, trashed: false, modifiedTime: nowIso() });
      if (isSheet) books.set(fid, [{ sheetId: 0, title: 'シート1', values: [] }]);
      return reply(route, files.get(fid));
    }
    if (m === 'PATCH') { Object.assign(files.get(fid), JSON.parse(req.postData())); return reply(route, { id: fid }); }
  }
  if (url.host === 'sheets.googleapis.com') {
    const ssid = p.split('/')[3].split(':')[0];
    const book = books.get(ssid);
    if (m === 'GET' && !p.includes('values')) return reply(route, { sheets: book.map((s, i) => ({ properties: { sheetId: s.sheetId, title: s.title, index: i } })) });
    if (p.endsWith('values:batchGet')) {
      return reply(route, { valueRanges: url.searchParams.getAll('ranges').map((r) => ({ range: r, values: book.find((s) => s.title === sheetTitle(r))?.values || [] })) });
    }
    const body = JSON.parse(req.postData());
    if (p.endsWith('values:batchClear')) {
      for (const r of body.ranges) { const s = book.find((x) => x.title === sheetTitle(r)); if (s) s.values = []; }
      touch(ssid); return reply(route, {});
    }
    if (p.endsWith('values:batchUpdate')) {
      for (const d of body.data) {
        const s = book.find((x) => x.title === sheetTitle(d.range));
        if (!s) return reply(route, { error: { message: `no sheet ${d.range}` } }, 400);
        s.values = d.values.map((r) => r.map((v) => String(v)));
      }
      touch(ssid); return reply(route, {});
    }
    if (p.endsWith(':batchUpdate')) {
      for (const r of body.requests) {
        if (r.addSheet) book.push({ sheetId: 100 + (++n), title: r.addSheet.properties.title, values: [] });
        if (r.deleteSheet) book.splice(book.findIndex((s) => s.sheetId === r.deleteSheet.sheetId), 1);
        const rng = r.repeatCell?.range || r.setDataValidation?.range;
        if (rng && rng.sheetId == null) return reply(route, { error: { message: 'sheetId がない設定' } }, 400);
      }
      touch(ssid); return reply(route, { replies: [] });
    }
  }
  console.log('練習用 Google が知らない問い合わせ:', m, req.url());
  return reply(route, { error: { message: 'unsupported' } }, 500);
}

// ---------- テスト本体 ----------
const failures = [];
const check = (ok, what) => { console.log(`${ok ? '✓' : '×'} ${what}`); if (!ok) failures.push(what); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1000, height: 1300 } });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.route(/googleapis\.com/, mockGoogle);
await page.route(/accounts\.google\.com/, (route) => route.abort()); // ログイン部品は使わない

await page.goto(`http://localhost:${PORT}/#/day/2026-12-08`);
await page.waitForSelector('.slots');

// 準備：クライアントID、ログイン済みの状態、単元一覧・予定・記録・手書き・写真
const units = JSON.parse(fs.readFileSync(UNITS, 'utf8'));
await page.evaluate(async (unitsJson) => {
  localStorage.setItem('lessonNotebook.googleClientId', '1234-test.apps.googleusercontent.com');
  sessionStorage.setItem('lessonNotebook.googleToken', JSON.stringify({ token: 'test-token', expiresAt: Date.now() + 3600e3 }));
  const db = await import('./js/db.js');
  const s = await import('./js/schema.js');
  await db.putMany('curricula', s.splitUnitsByGrade(unitsJson));
  const items = unitsJson.units.filter((u) => u.grade === 3).slice(0, 3);
  const entries = [];
  let k = 0;
  for (const it of items) for (let i = 1; i <= it.plannedHours; i++) entries.push({ entryId: `e${++k}`, kind: 'item', itemId: it.id, part: i, parts: it.plannedHours });
  await db.put('planQueues', { classId: '3-2', grade: 3, entries, skippedItemIds: [], pins: {}, updatedAt: s.nowIso() });
  await db.put('lessons', { id: '2026-12-08_p1', date: '2026-12-08', period: 1, classId: '3-2', status: 'done', queueEntryIds: ['e1'], eventId: null, memo: '', inkIds: ['ink_1'], photoIds: ['ph_1'], createdAt: s.nowIso(), updatedAt: s.nowIso() });
  await db.put('inks', { id: 'ink_1', lessonId: '2026-12-08_p1', pageNo: 1, width: 800, height: 600, background: 'grid', strokes: [{ tool: 'pen', color: '#111827', size: 4, points: [[10, 10, 0.2, 0], [200, 120, 0.9, 10], [400, 100, 0.5, 20]] }], updatedAt: s.nowIso() });
  const c = document.createElement('canvas'); c.width = 50; c.height = 50;
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg'));
  await db.put('photos', { id: 'ph_1', lessonId: '2026-12-08_p1', blob, mimeType: 'image/jpeg', width: 50, height: 50, takenAt: s.nowIso(), updatedAt: s.nowIso() });
}, units);

const runSyncOnce = async () => {
  await page.click('#sync-run');
  await page.waitForFunction(() => document.querySelector('#sync-run')?.textContent.includes('⇅ 同期する') && document.querySelector('#sync-result')?.textContent.length > 0, null, { timeout: 20000 });
  return page.locator('#sync-result').innerText();
};

// --- 1 回目：はじめての同期 ---
await page.click('#nav-sync');
await page.waitForSelector('#sync-run:not([disabled])');
let result = await runSyncOnce();
console.log('--- 1回目の途中経過 ---\n' + await page.locator('#sync-log').innerText());
const ssid = [...books.keys()][0];
const book = books.get(ssid);
const sh = (t) => book.find((s) => s.title === t)?.values || [];
console.log('シート:', book.map((s) => s.title).join(', '));
check(result.includes('同期が終わりました'), '1回目の同期が最後まで終わる');
check(!book.some((s) => s.title === 'シート1'), '最初の「シート1」は消える');
check(calls.uploads === 2, `手書きと写真の 2 件がドライブに送られる（${calls.uploads}件）`);
check(sh('時間割')[1]?.[1] === '1年4組', '時間割シートに月曜 1 時間目「1年4組」');
check(sh('予定_3-2').length > 1, '予定_3-2 シートができる');
check(String(sh('授業記録')[1]?.[9] || '').includes('HYPERLINK'), '授業記録にドライブのフォルダのリンク');
check(sh('進度').length > 1, '進度シートができる');
await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'sync-1.png') });

// --- 家でスプレッドシートを直す＋タブレットでも別のところを直す ---
await new Promise((r) => setTimeout(r, 30));
sh('時間割')[4][1] = '3年2組';                                    // 月曜 4 時間目：空き → 3年2組
sh('時間割_2026年3期')[4][3] = '1年4組';                           // 3期の水曜 4 時間目：空き → 1年4組
sh('臨時変更').push(['2026/12/10', '3', '3年3組', '入れ替え']);     // 臨時変更を足す
const plan = sh('予定_3-2');
plan.push(['1.5', '行事', '', '', '', '', 'テスト返し', '', '', '']); // 1 番目と 2 番目の間にテスト返し
plan.splice(2, 1);                                                // 2 番目の枠を消す（まとめる）
touch(ssid);
await page.evaluate(async () => {
  const db = await import('./js/db.js');
  const s = await import('./js/schema.js');
  await db.put('overrides', { id: '2026-12-11_p0', date: '2026-12-11', period: 0, slot: { kind: 'none', label: '体育祭' }, reason: '', updatedAt: s.nowIso() });
});

const before = calls.uploads;
result = await runSyncOnce();
console.log('--- 2回目の結果 ---\n' + result);
const local = await page.evaluate(async () => {
  const db = await import('./js/db.js');
  return {
    mon: (await db.get('timetables', '2026-2')).days.mon,
    wed3: (await db.get('timetables', '2026-3')).days.wed,
    ov: (await db.getAll('overrides')).map((o) => o.id).sort(),
    q: (await db.get('planQueues', '3-2')).entries.map((e) => `${e.itemId || e.eventId} ${e.part || ''}/${e.parts || ''}`),
  };
});
console.log('タブレットの予定:', local.q.join(' | '));
check(local.mon[3]?.classId === '3-2', '家で直した時間割がタブレットに入る');
check(local.wed3[3]?.classId === '1-4' && local.mon[0]?.classId === '1-4', '家で直した3期の時間割も、2期とは別にタブレットに入る');
check(local.ov.join() === '2026-12-10_p3,2026-12-11_p0', '家で足した臨時変更と、タブレットで足した臨時変更の両方が残る');
check(sh('臨時変更').some((r) => r[0] === '2026-12-11'), 'タブレットで足した臨時変更がシートに出る');
check(local.q[1]?.startsWith('test-return'), 'テスト返しが 2 番目に入る');
const firstParts = Number(sh('予定_3-2')[1][5].split('/')[1]);
check(local.q[0]?.endsWith(`1/${firstParts}`) && local.q.filter((x) => x.startsWith(local.q[0].split(' ')[0])).length === firstParts, `1 コマ消すと、その項目の時数が 1 つ減ってふり直される（${local.q[0]}）`);
check(!result.includes('1年4組の予定'), '予定のないクラスに空の予定を作らない');
check(calls.uploads === before, '変わっていない手書き・写真は送り直さない');

// --- 3 回目：家で読めない日付を書いたとき ---
sh('臨時変更').push(['あした', '2', '1年4組', '']);
touch(ssid);
result = await runSyncOnce();
console.log('--- 3回目の結果 ---\n' + result);
check(result.includes('日付「あした」が読めません'), '読めない行は「確かめてほしいこと」に出る');
check(sh('臨時変更').some((r) => r[0] === 'あした'), '読めない行は消さずにシートに残す');
await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', 'sync-3.png'), fullPage: true });

check(pageErrors.length === 0, `画面のエラーなし ${pageErrors.join(' / ')}`);
await browser.close();
server.close();
console.log(failures.length ? `\n失敗 ${failures.length} 件` : '\nすべて成功');
process.exit(failures.length ? 1 : 0);
