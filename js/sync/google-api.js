// =============================================================
// google-api.js  ―  Google ドライブ・スプレッドシートとのやりとり
// -------------------------------------------------------------
// Google の「API（プログラムから使う窓口）」にデータを送ったり
// 受け取ったりする関数を集めています。
// どの関数も、失敗したら「何をしようとして」「Google が何と言ったか」を
// 日本語のエラーにして投げます（画面の赤い帯に出ます）。
//
// 使う窓口：
//   ドライブ      https://www.googleapis.com/drive/v3/...
//   スプレッドシート https://sheets.googleapis.com/v4/...
// =============================================================

const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

export const FOLDER_MIME = 'application/vnd.google-apps.folder';
export const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

/** このアプリが作ったファイルに付ける目印（appProperties）。別の端末からでも見つけられる */
export const APP_MARK_KEY = 'lessonNotebook';

/** Google から返ってきたエラーを、分かりやすい日本語にする */
function explainStatus(status, googleMessage) {
  if (status === 401) return 'Google へのログインの期限が切れました。もう一度「同期する」を押してください。';
  if (status === 403 && /has not been used|is disabled|not enabled/i.test(googleMessage)) {
    return 'Google Cloud で API が有効になっていません。設定手順の「APIを有効にする」を確認してください。';
  }
  if (status === 403) return 'Google に許可されませんでした（権限が足りない、または回数の上限）。少し待ってからもう一度ためしてください。';
  if (status === 404) return '相手のファイルが見つかりません（消された可能性があります）。';
  if (status === 429) return 'Google への送信が多すぎました。1分ほど待ってからもう一度ためしてください。';
  if (status >= 500) return 'Google 側で一時的なエラーが起きました。少し待ってからもう一度ためしてください。';
  return '';
}

/** Google の API にエラー付きで問い合わせる共通の関数 */
export class GoogleApi {
  /**
   * @param {string} token  ログインでもらった「アクセストークン」（1時間ほど使える合言葉）
   */
  constructor(token) {
    if (!token) throw new Error('Google にログインしていません（トークンがありません）');
    this.token = token;
  }

  /**
   * 問い合わせの本体。
   * @param {string} what   何をしようとしているか（エラー表示用）
   * @param {string} url
   * @param {object} opts   fetch に渡すもの。json を渡すと JSON にして送る
   */
  async request(what, url, opts = {}) {
    const headers = { Authorization: `Bearer ${this.token}`, ...(opts.headers || {}) };
    let body = opts.body;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json; charset=UTF-8';
      body = JSON.stringify(opts.json);
    }

    let res;
    try {
      res = await fetch(url, { method: opts.method || 'GET', headers, body });
    } catch (err) {
      // ここに来るのは、ネットが切れた・Google に届かなかったとき
      throw new Error(`${what}：Google に接続できませんでした。Wi-Fi につながっているか確認してください。（${err.message}）`);
    }

    if (!res.ok) {
      let googleMessage = '';
      try { googleMessage = (await res.json())?.error?.message || ''; } catch { /* JSON でなければ無視 */ }
      const hint = explainStatus(res.status, googleMessage);
      const err = new Error(`${what}に失敗しました（${res.status}）。${hint}${googleMessage ? `\nGoogle の説明：${googleMessage}` : ''}`);
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    const type = res.headers.get('Content-Type') || '';
    return type.includes('application/json') ? res.json() : res.text();
  }

  // -----------------------------------------------------------
  // ドライブ
  // -----------------------------------------------------------

  /** ファイルの情報を読む（なければ null） */
  async getFile(fileId, fields = 'id,name,trashed,modifiedTime,webViewLink') {
    try {
      return await this.request('ドライブのファイル情報の読み出し', `${DRIVE}/files/${encodeURIComponent(fileId)}?fields=${fields}`);
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  /**
   * 目印（appProperties）でファイルを探す。
   * このアプリは drive.file（自分が作ったファイルだけ見られる）の許可で動くので、
   * 見つかるのはこのアプリが作ったものだけ。
   */
  async findByMark(markValue, extraQuery = '') {
    const q = `appProperties has { key='${APP_MARK_KEY}' and value='${markValue}' } and trashed = false${extraQuery ? ` and ${extraQuery}` : ''}`;
    const url = `${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime,webViewLink)&orderBy=createdTime&pageSize=10`;
    const res = await this.request('ドライブでファイルを探す', url);
    return res.files || [];
  }

  /** フォルダの中で、名前が一致するフォルダを探す（なければ null） */
  async findFolder(name, parentId) {
    const safeName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = `name = '${safeName}' and mimeType = '${FOLDER_MIME}' and '${parentId}' in parents and trashed = false`;
    const res = await this.request(`フォルダ「${name}」を探す`, `${DRIVE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`);
    return res.files?.[0] || null;
  }

  /** フォルダやスプレッドシートなど、中身のないファイルを作る */
  async createFile(meta, what) {
    return this.request(what || `「${meta.name}」の作成`, `${DRIVE}/files?fields=id,name,webViewLink,modifiedTime`, { method: 'POST', json: meta });
  }

  /** フォルダを作る */
  async createFolder(name, parentId, mark) {
    const meta = { name, mimeType: FOLDER_MIME };
    if (parentId) meta.parents = [parentId];
    if (mark) meta.appProperties = { [APP_MARK_KEY]: mark };
    return this.createFile(meta, `フォルダ「${name}」の作成`);
  }

  /**
   * 画像などのファイルを新しくアップロードする（メタ情報と中身をいっしょに送る）。
   * @param {object} meta  { name, parents: [folderId], mimeType }
   * @param {Blob} blob    中身
   */
  async uploadNew(meta, blob) {
    const boundary = `lesson_notebook_${Math.random().toString(36).slice(2)}`;
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
      JSON.stringify(meta),
      `\r\n--${boundary}\r\nContent-Type: ${meta.mimeType || blob.type || 'application/octet-stream'}\r\n\r\n`,
      blob,
      `\r\n--${boundary}--`,
    ]);
    return this.request(`「${meta.name}」のアップロード`, `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  /** 前に送ったファイルの中身を新しいものに入れかえる */
  async uploadReplace(fileId, blob, name) {
    return this.request(`「${name || fileId}」の上書き`, `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
  }

  /** ファイルをゴミ箱へ（30日以内ならドライブのゴミ箱から戻せる） */
  async trashFile(fileId, name) {
    try {
      return await this.request(`「${name || fileId}」をゴミ箱へ移す`, `${DRIVE}/files/${encodeURIComponent(fileId)}?fields=id`, { method: 'PATCH', json: { trashed: true } });
    } catch (err) {
      if (err.status === 404) return null; // もうなければそれでよい
      throw err;
    }
  }

  // -----------------------------------------------------------
  // スプレッドシート
  // -----------------------------------------------------------

  /** シートの一覧（名前と番号）を読む */
  async getSheetList(spreadsheetId) {
    const res = await this.request('スプレッドシートの情報の読み出し',
      `${SHEETS}/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties(sheetId,title,index)`);
    return (res.sheets || []).map((s) => s.properties);
  }

  /**
   * いくつかのシートの中身をまとめて読む。
   * 戻り値：{ 'シート名': [[行1の値...], [行2...]], ... }（シートがなければ入らない）
   * 値はスプレッドシートで見えているとおりの文字（FORMATTED_VALUE）で読む。
   */
  async readSheets(spreadsheetId, titles) {
    if (!titles.length) return {};
    const params = titles.map((t) => `ranges=${encodeURIComponent(`${quoteSheet(t)}!A1:Z1000`)}`).join('&');
    const res = await this.request('スプレッドシートの読み出し',
      `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params}&valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`);
    const out = {};
    (res.valueRanges || []).forEach((vr, i) => { out[titles[i]] = vr.values || []; });
    return out;
  }

  /** シートの形を変える（シートを足す・消す・入力の選択肢をつけるなど） */
  async batchUpdate(spreadsheetId, requests, what = 'スプレッドシートの形の変更') {
    if (!requests.length) return { replies: [] };
    return this.request(what, `${SHEETS}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { method: 'POST', json: { requests } });
  }

  /** シートの中身を消してから書き直す */
  async rewriteSheets(spreadsheetId, sheets, inputOption = 'RAW') {
    if (!sheets.length) return;
    await this.request('スプレッドシートの古い中身を消す', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchClear`, {
      method: 'POST',
      json: { ranges: sheets.map((s) => `${quoteSheet(s.title)}!A1:Z1000`) },
    });
    await this.request('スプレッドシートへの書き込み', `${SHEETS}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, {
      method: 'POST',
      json: {
        valueInputOption: inputOption, // RAW = 書いたとおりの文字で入れる（日付を勝手に変えない）
        data: sheets.map((s) => ({ range: `${quoteSheet(s.title)}!A1`, majorDimension: 'ROWS', values: s.rows })),
      },
    });
  }
}

/** シート名を範囲の書き方で使えるように '...' で囲む */
export function quoteSheet(title) {
  return `'${String(title).replace(/'/g, "''")}'`;
}
