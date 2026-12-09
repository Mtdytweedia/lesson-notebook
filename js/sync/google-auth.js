// =============================================================
// google-auth.js  ―  Google へのログイン（アクセストークンをもらう）
// -------------------------------------------------------------
// 「同期する」を押したとき、Google のログイン画面を出して、
// ドライブとスプレッドシートを使う許可をもらいます。
// もらえるのは「アクセストークン」という 1 時間ほど使える合言葉です。
// パスワードはこのアプリには入ってきません（Google の画面で入力します）。
//
// ログインのしかたは 2 とおりあります。
//   1) ふつう：小さなログイン画面（ポップアップ）を出す
//        Google Identity Services（Google が用意したしくみ）を使う
//   2) 予備：アプリの画面ごと Google のページへ移動して、終わったら戻ってくる
//        ポップアップがうまく出ない・戻ってこないときに使う
//
// 許可の範囲（スコープ）は drive.file だけです。
// 「このアプリが作ったファイルだけ」を読み書きでき、
// ドライブのほかのファイルは見えません。
// =============================================================

export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const TOKEN_KEY = 'lessonNotebook.googleToken';     // sessionStorage に入れる（アプリを閉じると消える）
const STATE_KEY = 'lessonNotebook.oauthState';      // 予備のログインで使う合言葉
const CLIENT_ID_KEY = 'lessonNotebook.googleClientId';

// -------------------------------------------------------------
// クライアント ID（Google Cloud で作る「このアプリの名札」）
// クライアント ID は秘密の情報ではないので、タブレットに保存してよい。
// （「クライアント シークレット」は使いません。リポジトリにも入れません）
// -------------------------------------------------------------

/** 保存してあるクライアント ID（なければ ''） */
export function getClientId() {
  return localStorage.getItem(CLIENT_ID_KEY) || '';
}

/** クライアント ID を保存する。形がおかしければエラー */
export function setClientId(value) {
  const id = String(value || '').trim();
  if (id && !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) {
    throw new Error('クライアント ID の形がちがいます。「123456789-abc....apps.googleusercontent.com」のような文字をそのまま貼ってください。');
  }
  if (id) localStorage.setItem(CLIENT_ID_KEY, id);
  else localStorage.removeItem(CLIENT_ID_KEY);
  return id;
}

/**
 * Google Cloud に登録する「戻り先の URL」。
 * 例：https://mtdytweedia.github.io/lesson-notebook/
 * 予備のログインのあと、Google はここへ戻してくる。
 */
export function redirectUri() {
  return new URL('./', location.href).href;
}

// -------------------------------------------------------------
// トークンの保存
// -------------------------------------------------------------

/** 今使えるトークン（期限切れ・なしなら null） */
export function getValidToken() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
    if (saved && saved.expiresAt > Date.now() + 60 * 1000) return saved.token; // 残り1分以上あれば使う
  } catch { /* 読めなければ無視 */ }
  return null;
}

function saveToken(token, expiresInSec) {
  const expiresAt = Date.now() + (Number(expiresInSec) || 3600) * 1000;
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
  console.log(`[auth] Google のトークンをもらいました（${new Date(expiresAt).toLocaleTimeString('ja-JP')} まで有効）`);
}

/** 手元のトークンだけを捨てる（ログインが切れたときなど） */
export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY);
}

/** ログアウト（トークンを捨てて、Google にも「もう使わない」と伝える） */
export async function signOut() {
  const token = getValidToken();
  sessionStorage.removeItem(TOKEN_KEY);
  if (token) {
    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' });
    } catch { /* オフラインなどで失敗しても、手元のトークンは消えているのでよい */ }
  }
}

// -------------------------------------------------------------
// 1) ふつうのログイン（ポップアップ）
// -------------------------------------------------------------

let gisPromise = null;

/** Google Identity Services の部品を読み込む（ネットが必要） */
export function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisPromise = null;
      reject(new Error('Google のログイン部品を読み込めませんでした。Wi-Fi につながっているか確認してください。'));
    };
    document.head.appendChild(s);
  });
  return gisPromise;
}

/**
 * ポップアップでログインして、トークンをもらう。
 * ※ボタンを押した直後に呼ぶこと（時間がたつとブラウザがポップアップを止める）
 */
export function signInWithPopup() {
  const clientId = getClientId();
  if (!clientId) return Promise.reject(new Error('クライアント ID がまだ入っていません。同期の画面の「Google の設定」に貼ってください。'));
  if (!window.google?.accounts?.oauth2) {
    return Promise.reject(new Error('Google のログイン部品がまだ読み込まれていません。数秒待ってからもう一度押してください。'));
  }
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp) => {
        if (resp.error) {
          reject(new Error(`Google のログインが完了しませんでした（${resp.error}${resp.error_description ? '：' + resp.error_description : ''}）`));
          return;
        }
        saveToken(resp.access_token, resp.expires_in);
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        const why = err?.type === 'popup_closed' ? 'ログインの画面が閉じられました。'
          : err?.type === 'popup_failed_to_open' ? 'ログインの画面を開けませんでした。下の「別の方法でログイン」をためしてください。'
          : (err?.message || err?.type || '不明なエラー');
        reject(new Error(`Google のログイン：${why}`));
      },
    });
    client.requestAccessToken({ prompt: '' }); // 2回目からは、許可の確認を省く
  });
}

// -------------------------------------------------------------
// 2) 予備のログイン（画面ごと移動して戻ってくる）
// -------------------------------------------------------------

/** Google のログインページへ移動する（このあと画面はいったん Google に切り替わる） */
export function signInWithRedirect() {
  const clientId = getClientId();
  if (!clientId) throw new Error('クライアント ID がまだ入っていません。同期の画面の「Google の設定」に貼ってください。');
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  localStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
  });
  location.href = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/**
 * アプリを開いたときに呼ぶ。Google から戻ってきたところなら、
 * URL の # の後ろからトークンを取り出して保存し、true を返す。
 * （URL はふつうの画面の形に戻す）
 */
export function handleRedirectReturn() {
  const hash = location.hash.replace(/^#/, '');
  if (!/(^|&)(access_token|error)=/.test(hash)) return false;

  const p = new URLSearchParams(hash);
  const expected = localStorage.getItem(STATE_KEY);
  localStorage.removeItem(STATE_KEY);
  history.replaceState(null, '', `${location.pathname}#/sync`); // トークンを URL に残さない

  if (p.get('error')) {
    throw new Error(`Google のログインが完了しませんでした（${p.get('error')}）。もう一度ためしてください。`);
  }
  if (!expected || p.get('state') !== expected) {
    throw new Error('Google から戻ってきた情報が確認できませんでした（合言葉が一致しません）。もう一度「同期する」を押してください。');
  }
  saveToken(p.get('access_token'), p.get('expires_in'));
  return true;
}
