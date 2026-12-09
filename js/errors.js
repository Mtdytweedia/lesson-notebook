// =============================================================
// errors.js  ―  エラーを画面に出すしくみ
// -------------------------------------------------------------
// うまく動かないとき、「どこで」「何が」起きたかを画面の上に
// 赤い帯で表示します。帯の「内容をコピー」を押すと、
// エラーの文をコピーできるので、そのまま Claude に貼ってください。
// =============================================================

const history = []; // これまでのエラー（設定画面で見られる）

/**
 * エラーを表示する。
 * @param {string} where  どこで起きたか（例：'授業記録の保存'）
 * @param {any}    err    エラーの中身
 */
export function showError(where, err) {
  const message = err?.message || String(err);
  const detail = `【どこで】${where}\n【内容】${message}\n【時刻】${new Date().toLocaleString('ja-JP')}\n【画面】${location.hash || '(最初の画面)'}\n【版】${window.APP_VERSION || '?'}`;
  console.error(`[lesson-notebook] ${where}:`, err);
  history.unshift(detail);
  if (history.length > 20) history.pop();

  const bar = document.getElementById('error-bar');
  if (!bar) { alert(detail); return; } // 画面ができる前なら alert で出す
  bar.querySelector('.error-text').textContent = `エラー：${where}\n${message}`;
  bar.dataset.detail = detail;
  bar.hidden = false;
}

/** これまでのエラー一覧 */
export function getErrorHistory() {
  return [...history];
}

/**
 * 関数を「エラーが出たら表示する」形で包む。
 * 例）button.onclick = guard('保存ボタン', async () => { ... });
 */
export function guard(where, fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      showError(where, err);
    }
  };
}

/** 想定していないエラーもすべて拾って表示する */
export function installGlobalHandlers() {
  window.addEventListener('error', (e) => {
    showError(`プログラム（${(e.filename || '').split('/').pop()} ${e.lineno}行目）`, e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    showError('処理の途中', e.reason);
  });

  const bar = document.getElementById('error-bar');
  bar.querySelector('.error-close').onclick = () => { bar.hidden = true; };
  bar.querySelector('.error-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(bar.dataset.detail || '');
      bar.querySelector('.error-copy').textContent = 'コピーしました';
      setTimeout(() => { bar.querySelector('.error-copy').textContent = '内容をコピー'; }, 1500);
    } catch {
      // コピーできないときは、選んでコピーできるように表示する
      prompt('この文を長押ししてコピーしてください', bar.dataset.detail || '');
    }
  };
}
