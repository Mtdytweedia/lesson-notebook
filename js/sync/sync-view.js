// =============================================================
// sync-view.js  ―  同期の画面（#/sync）
// -------------------------------------------------------------
// ・「同期する」ボタン
// ・前回の同期の時刻と、まだ送っていないものの数
// ・同期の途中経過（どの段階まで進んだか、どこで止まったか）
// ・Google の設定（クライアント ID を貼る欄）※はじめに 1 回だけ
// =============================================================

import { showError } from '../errors.js';
import {
  getClientId, setClientId, redirectUri, getValidToken, loadGis,
  signInWithPopup, signInWithRedirect, handleRedirectReturn, signOut, clearToken,
} from './google-auth.js';
import { runSync, getSyncMeta, countPending } from './sync.js';

const SETUP_DOC_URL = 'https://github.com/Mtdytweedia/lesson-notebook/blob/main/docs/GOOGLE_SETUP.md';

let running = false;          // 同期の途中なら true（二重に押されないように）
let autoStartAfterLogin = false; // 予備のログインから戻ってきたら、そのまま同期を始める

/**
 * アプリの起動時に、ほかの画面より先に呼ぶ。
 * Google のログインページから戻ってきたところなら、トークンを受け取って
 * 同期の画面（#/sync）へ進める。
 */
export function initSyncOnStart() {
  try {
    if (handleRedirectReturn()) autoStartAfterLogin = true;
  } catch (err) {
    showError('Google のログインから戻るところ', err);
  }
}

/** "2026-12-09T..." → "12月9日 18:30" */
function formatTime(iso) {
  if (!iso) return 'まだ同期していません';
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 前回の同期の時刻と、まだ送っていないものの数 */
function statusHtml(meta, pending) {
  return `<p>前回の同期：<strong>${esc(formatTime(meta.lastSyncAt))}</strong></p>
    <p class="hint">まだ送っていないもの：授業記録 ${pending.lessons} 件・手書き ${pending.inks} 件・写真 ${pending.photos} 件</p>`;
}

/** スプレッドシートとフォルダを開くリンク（一度同期すると出る） */
function linksHtml(meta) {
  if (!meta.spreadsheetId) return '';
  return `<p class="sync-links">
    <a href="${esc(meta.spreadsheetUrl)}" target="_blank" rel="noopener">スプレッドシートを開く</a>
    <a href="${esc(meta.folderUrl)}" target="_blank" rel="noopener">ドライブのフォルダを開く</a>
  </p>`;
}

/**
 * 同期の画面を表示する
 * @param {HTMLElement} view  画面の中身を入れる場所（index.html の <main id="view">）
 */
export async function renderSync(view) {
  const [meta, pending] = await Promise.all([getSyncMeta(), countPending()]);
  const clientId = getClientId();
  const online = navigator.onLine;
  const origin = location.origin;

  view.innerHTML = `
    <section class="sync-view">
      <h1>Google と同期</h1>

      <div class="card">
        <div id="sync-status">${statusHtml(meta, pending)}</div>
        ${!clientId ? '<p class="sync-warn">はじめに、下の「Google の設定」でクライアント ID を貼ってください。</p>' : ''}
        ${!online ? '<p class="sync-warn">いまはオフラインです。家の Wi-Fi につないでから押してください。</p>' : ''}
        <button type="button" id="sync-run" class="sync-button" ${!clientId || !online ? 'disabled' : ''}>⇅ 同期する</button>
        <ol id="sync-log" class="sync-log" hidden></ol>
        <div id="sync-result"></div>
        <div id="sync-links">${linksHtml(meta)}</div>
        <details class="sync-more">
          <summary>ログインの画面が出ない・アプリに戻ってこないとき</summary>
          <p class="hint">アプリの画面ごと Google のページに移動してログインし、終わったら自動でこの画面に戻ります。</p>
          <button type="button" id="sync-redirect" ${!clientId || !online ? 'disabled' : ''}>別の方法でログインして同期する</button>
        </details>
      </div>

      <div class="card">
        <h2>Google の設定（はじめに 1 回だけ）</h2>
        <p class="hint">Google Cloud で作った「OAuth クライアント ID」を貼って「保存」を押します。作り方は
          <a href="${SETUP_DOC_URL}" target="_blank" rel="noopener">設定の手順</a> にあります。</p>
        <label class="sync-field">クライアント ID
          <input type="text" id="client-id" value="${esc(clientId)}" placeholder="123456789-xxxx.apps.googleusercontent.com" autocomplete="off" spellcheck="false">
        </label>
        <button type="button" id="client-id-save">保存</button>
        <p class="hint">Google Cloud の「承認済みの JavaScript 生成元」には <code>${esc(origin)}</code>、
          「承認済みのリダイレクト URI」には <code>${esc(redirectUri())}</code> を登録します。</p>
        <button type="button" id="sync-signout" class="small">Google からログアウト</button>
      </div>
    </section>`;

  // ポップアップのログインは「押した直後」でないと止められるので、部品を先に読み込んでおく
  if (clientId && online) loadGis().catch((err) => console.warn('[sync] ログイン部品の先読みに失敗', err));

  const logEl = view.querySelector('#sync-log');
  const resultEl = view.querySelector('#sync-result');
  const runBtn = view.querySelector('#sync-run');

  /** 途中経過を 1 行ずつ表示する（同じ段階は同じ行を書きかえる） */
  const onLog = ({ label, state, detail }) => {
    logEl.hidden = false;
    const mark = { run: '…', done: '✓', warn: '！', error: '×' }[state] || '';
    let li = state === 'warn' ? null : logEl.querySelector(`li[data-label="${CSS.escape(label)}"]`);
    if (!li) {
      li = document.createElement('li');
      li.dataset.label = label;
      logEl.appendChild(li);
    }
    li.className = `log-${state}`;
    li.textContent = `${mark} ${label}${detail ? `：${detail}` : ''}`;
    console.log(`[sync] ${mark} ${label}${detail ? `：${detail}` : ''}`);
  };

  /** 同期の本体（トークンがある前提） */
  const doSync = async (token) => {
    running = true;
    runBtn.disabled = true;
    runBtn.textContent = '同期しています…（画面を閉じないでください）';
    logEl.innerHTML = '';
    resultEl.innerHTML = '';
    try {
      const s = await runSync(token, onLog);
      resultEl.innerHTML = `
        <div class="sync-done">
          <p><strong>同期が終わりました。</strong></p>
          <p>取り込んだもの：${esc(s.pulled.length ? s.pulled.join('、') : 'なし')}</p>
          <p>ドライブに送ったもの：新しく ${s.uploaded} 件・上書き ${s.replaced} 件</p>
          ${s.conflicts.length ? `<p>両方で直されていたところ：</p><ul>${s.conflicts.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
          ${s.warnings.length ? `<p class="sync-warn">確かめてほしいこと（${s.warnings.length} 件）：</p><ul>${s.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
        </div>`;
      // 上の「前回の同期」とリンクを新しくする
      const [m2, p2] = await Promise.all([getSyncMeta(), countPending()]);
      view.querySelector('#sync-status').innerHTML = statusHtml(m2, p2);
      view.querySelector('#sync-links').innerHTML = linksHtml(m2);
    } catch (err) {
      if (err.status === 401) clearToken(); // ログインが切れていたら、次はログインからやり直す
      showError('同期', err);
      resultEl.innerHTML = '<p class="sync-warn">同期は途中で止まりました。上の一覧の「×」の行を見てください。もう一度押すと、続きからやり直します。</p>';
    } finally {
      running = false;
      runBtn.disabled = false;
      runBtn.textContent = '⇅ 同期する';
    }
  };

  // 「同期する」
  runBtn.onclick = async () => {
    if (running) return;
    try {
      if (!navigator.onLine) throw new Error('オフラインです。Wi-Fi につないでから押してください。');
      let token = getValidToken();
      if (!token) {
        onLog({ label: 'Google にログイン', state: 'run' });
        token = await signInWithPopup();
        onLog({ label: 'Google にログイン', state: 'done' });
      }
      await doSync(token);
    } catch (err) {
      onLog({ label: 'Google にログイン', state: 'error', detail: err.message });
      showError('同期の準備（ログイン）', err);
    }
  };

  // 予備のログイン
  view.querySelector('#sync-redirect').onclick = () => {
    try { signInWithRedirect(); } catch (err) { showError('別の方法でのログイン', err); }
  };

  // クライアント ID の保存
  view.querySelector('#client-id-save').onclick = async () => {
    try {
      const saved = setClientId(view.querySelector('#client-id').value);
      alert(saved ? 'クライアント ID を保存しました。' : 'クライアント ID を消しました。');
      await renderSync(view);
    } catch (err) {
      showError('クライアント ID の保存', err);
    }
  };

  // ログアウト
  view.querySelector('#sync-signout').onclick = async () => {
    await signOut();
    alert('Google からログアウトしました。次に同期するときは、もう一度ログインします。');
  };

  // 予備のログインから戻ってきたところなら、そのまま同期を始める
  if (autoStartAfterLogin && !running) {
    autoStartAfterLogin = false;
    const token = getValidToken();
    if (token) await doSync(token);
  }
}
