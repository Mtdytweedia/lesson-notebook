// =============================================================
// merge.js  ―  タブレットと家（スプレッドシート）の変更を合わせる
// -------------------------------------------------------------
// 「3つを見くらべる」方法で、どちらで直したかを判断します。
//
//   前回の同期のときの中身（base） … タブレットに覚えておく
//   今のタブレットの中身（local）
//   今のスプレッドシートの中身（remote）
//
//   ・タブレットだけ変わった     → タブレットの中身を使う（スプレッドシートへ送る）
//   ・スプレッドシートだけ変わった → スプレッドシートの中身を使う（タブレットへ取り込む）
//   ・両方とも変わった           → 新しく直したほうを使う（「重なり」として知らせる）
//   ・どちらも変わっていない     → そのまま
//
// 「ない（null）」も中身の 1 つとして扱うので、
// どちらかで消したものは、もう一方でも消えます。
// このファイルはブラウザの機能を使わないので、node でテストできます。
// =============================================================

/**
 * 値を比べるための文字にする（キーの順番をそろえる）。
 * null / undefined は 'null'。
 */
export function canon(value) {
  if (value === undefined || value === null) return 'null';
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  }
  return v;
}

/**
 * 3つを見くらべて合わせる。
 * @param {object} p
 * @param {Object<string,string>} p.base     key → 前回の canon 文字（前回の同期がなければ {}）
 * @param {Map<string,any>}       p.local    key → タブレットの値（比べる形にしたもの）
 * @param {Map<string,any>}       p.remote   key → スプレッドシートの値（比べる形にしたもの）
 * @param {(key:string)=>string|null} p.localTime  タブレット側を直した時刻（ISO）
 * @param {string|null}           p.remoteTime     スプレッドシートを最後に直した時刻（ISO）
 * @param {boolean}               p.firstTime      この端末で初めての同期（前回がない）なら true。重なったときはスプレッドシートを優先
 * @returns {{ merged: Map<string,any>, toLocal: string[], toRemote: string[], conflicts: Array<{key:string, winner:'local'|'remote'}> }}
 *   merged   : 合わせたあとの値（null は「消す」）
 *   toLocal  : タブレットを書きかえる key
 *   toRemote : スプレッドシートが変わる key
 */
export function threeWayMerge({ base, local, remote, localTime = () => null, remoteTime = null, firstTime = false }) {
  const keys = new Set([...Object.keys(base), ...local.keys(), ...remote.keys()]);
  const merged = new Map();
  const toLocal = [];
  const toRemote = [];
  const conflicts = [];

  for (const key of [...keys].sort()) {
    const b = base[key] ?? 'null';
    const l = local.has(key) ? local.get(key) : null;
    const r = remote.has(key) ? remote.get(key) : null;
    const lc = canon(l);
    const rc = canon(r);
    const localChanged = lc !== b;
    const remoteChanged = rc !== b;

    let pick; // 'local' か 'remote'
    if (lc === rc) pick = 'local';                    // 同じなら何もしない
    else if (localChanged && !remoteChanged) pick = 'local';
    else if (!localChanged && remoteChanged) pick = 'remote';
    else {
      // 両方とも変わっていて、中身がちがう
      if (firstTime) pick = 'remote';
      else {
        const lt = localTime(key);
        pick = (lt && remoteTime && lt > remoteTime) ? 'local' : 'remote';
      }
      conflicts.push({ key, winner: pick });
    }

    const value = pick === 'local' ? l : r;
    merged.set(key, value);
    if (canon(value) !== lc) toLocal.push(key);
    if (canon(value) !== rc) toRemote.push(key);
  }
  return { merged, toLocal, toRemote, conflicts };
}

/** 合わせた結果から、次回の比べる元（base）を作る */
export function makeBase(merged) {
  const out = {};
  for (const [k, v] of merged) if (v !== null && v !== undefined) out[k] = canon(v);
  return out;
}
