// =============================================================
// sync.js  ―  「同期する」を押したときの流れ
// -------------------------------------------------------------
// 1. ドライブに「授業ノート」フォルダを用意する
// 2. 同期用のスプレッドシートを用意する
// 3. スプレッドシート（家で直した時間割・臨時変更・予定）を読む
// 4. タブレットの中身と見くらべて合わせ、家で直したところをタブレットに取り込む
// 5. 手書き（PNG にして）と写真をドライブへ送る
// 6. スプレッドシートを書き直す（時間割・臨時変更・単元一覧・予定・授業記録・進度）
// 7. 「どこまで同期したか」をタブレットに覚える
//
// どの段階で止まったかが分かるように、段階ごとに画面へ知らせます（onLog）。
// 途中で止まっても、もう一度「同期する」を押せば続きから正しくやり直せます。
// =============================================================

import * as db from '../db.js';
import { GoogleApi, SHEET_MIME, APP_MARK_KEY, quoteSheet } from './google-api.js';
import { threeWayMerge, makeBase } from './merge.js';
import { renderInkToPng } from './ink-render.js';
import {
  SHEET, PLAN_KIND_WORDS, FREE_WORD, NONE_WORD,
  canonTimetable, timetableToRows, rowsToTimetable, applyTimetable,
  canonOverride, overridesToRows, rowsToOverrides, overrideRecord,
  curriculumToRows, canonPlan, planToRows, rowsToPlan, applyPlan,
  lessonsToRows, progressToRows, howtoRows,
} from './sheets-format.js';
import { EVENT_PRESETS, nowIso } from '../schema.js';
import { getDaySchedule } from '../timetable.js';

export const ROOT_FOLDER_NAME = '授業ノート';
export const SPREADSHEET_NAME = '授業ノート_同期';

// meta ストアに置くもの（docs/DATA_MODEL.md の meta）
const META_SYNC = 'sync';             // 最後に同期した時刻、スプレッドシートやフォルダの ID
const META_BASE = 'syncBase';         // 前回の同期のときのスプレッドシートの中身（見くらべる元）
const META_FILES = 'driveFiles';      // ドライブに送った手書き・写真の記録と、フォルダの ID

/** 同期の記録を読む（なければ空の形） */
export async function getSyncMeta() {
  return (await db.get('meta', META_SYNC)) || { key: META_SYNC, lastSyncAt: null, lastPullAt: null, spreadsheetId: null, driveFolderId: null };
}

/**
 * 前回の同期のあとにタブレットで変わったものの数（同期の画面に出す）
 */
export async function countPending() {
  const meta = await getSyncMeta();
  const since = meta.lastSyncAt || '';
  const files = (await db.get('meta', META_FILES))?.files || {};
  const changed = (rows) => rows.filter((r) => !since || (r.updatedAt && r.updatedAt > since)).length;
  const [lessons, inks, photos] = await Promise.all([db.getAll('lessons'), db.getAll('inks'), db.getAll('photos')]);
  return {
    lessons: changed(lessons),
    inks: inks.filter((i) => files[i.id]?.syncedUpdatedAt !== i.updatedAt).length,
    photos: photos.filter((p) => !files[p.id]).length,
  };
}

/**
 * 同期を最後まで行う。
 * @param {string} token   Google のアクセストークン
 * @param {(e:{label:string,state:'run'|'done'|'warn'|'error',detail?:string})=>void} onLog  段階ごとの知らせ
 * @returns 結果のまとめ
 */
export async function runSync(token, onLog = () => {}) {
  const api = new GoogleApi(token);
  const summary = { pulled: [], conflicts: [], warnings: [], uploaded: 0, replaced: 0, trashed: 0, failedFiles: 0 };

  // 段階ごとに「はじめ」「おわり」「失敗」を知らせる小さな道具
  const step = async (label, fn) => {
    onLog({ label, state: 'run' });
    try {
      const detail = await fn();
      onLog({ label, state: 'done', detail: typeof detail === 'string' ? detail : '' });
      return detail;
    } catch (err) {
      onLog({ label, state: 'error', detail: err.message });
      err.message = `【${label}】で止まりました。\n${err.message}`;
      throw err;
    }
  };
  const warn = (text) => { summary.warnings.push(text); onLog({ label: '注意', state: 'warn', detail: text }); };

  const meta = await getSyncMeta();
  const filesMeta = (await db.get('meta', META_FILES)) || { key: META_FILES, files: {}, folders: {} };
  filesMeta.files ||= {};
  filesMeta.folders ||= {};

  // ---------------------------------------------------------
  // 1. ドライブのフォルダ
  // ---------------------------------------------------------
  await step('ドライブの「授業ノート」フォルダを用意', async () => {
    if (meta.driveFolderId) {
      const f = await api.getFile(meta.driveFolderId);
      if (f && !f.trashed) return 'あります';
      meta.driveFolderId = null;
      filesMeta.folders = {}; // フォルダが消されていたら、中のフォルダの記録も使えない
    }
    const found = await api.findByMark('root');
    if (found.length) { meta.driveFolderId = found[0].id; return '前に作ったフォルダを見つけました'; }
    const created = await api.createFolder(ROOT_FOLDER_NAME, null, 'root');
    meta.driveFolderId = created.id;
    return '新しく作りました';
  });
  meta.folderUrl = `https://drive.google.com/drive/folders/${meta.driveFolderId}`;

  // ---------------------------------------------------------
  // 2. スプレッドシート
  // ---------------------------------------------------------
  let newSpreadsheet = false;
  await step('同期用のスプレッドシートを用意', async () => {
    if (meta.spreadsheetId) {
      const f = await api.getFile(meta.spreadsheetId);
      if (f && !f.trashed) return 'あります';
      meta.spreadsheetId = null;
    }
    const found = await api.findByMark('spreadsheet');
    if (found.length) { meta.spreadsheetId = found[0].id; return '前に作ったスプレッドシートを見つけました'; }
    const created = await api.createFile({
      name: SPREADSHEET_NAME, mimeType: SHEET_MIME, parents: [meta.driveFolderId],
      appProperties: { [APP_MARK_KEY]: 'spreadsheet' },
    }, 'スプレッドシートの作成');
    meta.spreadsheetId = created.id;
    newSpreadsheet = true;
    return '新しく作りました';
  });
  meta.spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${meta.spreadsheetId}/edit`;
  await db.put('meta', meta); // 見つけた ID はすぐ覚えておく

  // ---------------------------------------------------------
  // タブレットの中身を読む
  // ---------------------------------------------------------
  const [classes, timetables, overrides, curricula, queues, lessons, inks, photos] = await Promise.all(
    ['classes', 'timetables', 'overrides', 'curricula', 'planQueues', 'lessons', 'inks', 'photos'].map((s) => db.getAll(s)),
  );
  classes.sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99));
  timetables.sort((a, b) => a.id.localeCompare(b.id)); // 学期の順（2026-2, 2026-3, …）
  if (!timetables.length) throw new Error('タブレットに時間割がありません。設定画面を確認してください。');
  const itemsByGrade = new Map(curricula.map((c) => [c.grade, new Map(c.items.map((it) => [it.id, it]))]));

  // 予定のシートを作るクラス：進度を管理するクラス＋予定の列があるクラス
  const planClasses = classes.filter((c) => (c.tracksProgress && c.grade) || queues.some((q) => q.classId === c.id));

  // ---------------------------------------------------------
  // 3. スプレッドシートを読む
  // ---------------------------------------------------------
  let sheetList = [];
  let remoteData = {};
  let remoteTime = null;
  await step('スプレッドシートを読む', async () => {
    sheetList = await api.getSheetList(meta.spreadsheetId);
    const titles = new Set(sheetList.map((s) => s.title));
    const want = [...timetables.map(SHEET.timetable), SHEET.overrides, ...planClasses.map((c) => SHEET.plan(c.id))].filter((t) => titles.has(t));
    remoteData = await api.readSheets(meta.spreadsheetId, want);
    remoteTime = (await api.getFile(meta.spreadsheetId, 'id,modifiedTime'))?.modifiedTime || null;
    return newSpreadsheet ? '新しいので中身はまだありません' : `${want.length} 枚のシートを読みました`;
  });

  // ---------------------------------------------------------
  // 4. 見くらべて合わせる
  // ---------------------------------------------------------
  const baseRec = await db.get('meta', META_BASE);
  const firstTime = !baseRec;
  const base = baseRec || { key: META_BASE, timetable: {}, overrides: {}, plans: {} };
  const skipSheets = new Set(); // 読めないところがあって、今回は書き直さないシート
  const now = nowIso();

  await step('家で直したところを取り込む', async () => {
    const pulled = [];

    // (a) 基本の時間割 -------------------------------------------
    for (const timetable of timetables) {
      const title = SHEET.timetable(timetable);
      const local = new Map([[timetable.id, canonTimetable(timetable)]]);
      let remote = new Map(local); // シートがなければ「変わっていない」とみなす
      if (remoteData[title]) {
        const { value, errors } = rowsToTimetable(remoteData[title], classes, title);
        if (errors.length) { errors.forEach(warn); skipSheets.add(title); continue; }
        remote = new Map([[timetable.id, value]]);
      }
      const r = threeWayMerge({
        base: pick(base.timetable, [timetable.id]), local, remote,
        localTime: () => timetable.updatedAt, remoteTime, firstTime,
      });
      const merged = r.merged.get(timetable.id) || local.get(timetable.id);
      if (r.toLocal.length) {
        await db.put('timetables', { ...applyTimetable(timetable, merged), updatedAt: now });
        pulled.push(`基本の時間割（${timetable.name}）`);
      }
      r.conflicts.forEach((c) => summary.conflicts.push(`${timetable.name}の時間割：両方で直されていたので、${c.winner === 'local' ? 'タブレット' : 'スプレッドシート'}のほうを使いました`));
      base.timetable = { ...base.timetable, ...makeBase(new Map([[timetable.id, merged]])) };
      timetable.days = applyTimetable(timetable, merged).days; // あとでシートに書く中身
    }

    // (b) 臨時変更 -----------------------------------------------
    {
      const local = new Map(overrides.map((o) => [o.id, canonOverride(o)]));
      let remote = new Map(local);
      if (remoteData[SHEET.overrides]) {
        const { value, errors } = rowsToOverrides(remoteData[SHEET.overrides], classes);
        if (errors.length) { errors.forEach(warn); skipSheets.add(SHEET.overrides); }
        else remote = value;
      }
      if (!skipSheets.has(SHEET.overrides)) {
        const byId = new Map(overrides.map((o) => [o.id, o]));
        const r = threeWayMerge({
          base: base.overrides, local, remote,
          localTime: (k) => byId.get(k)?.updatedAt, remoteTime, firstTime,
        });
        let changedCount = 0;
        for (const id of r.toLocal) {
          const v = r.merged.get(id);
          if (v) await db.put('overrides', overrideRecord(id, v, now));
          else await db.remove('overrides', id);
          changedCount++;
        }
        if (changedCount) pulled.push(`臨時変更 ${changedCount} 件`);
        r.conflicts.forEach((c) => summary.conflicts.push(`臨時変更 ${c.key}：${c.winner === 'local' ? 'タブレット' : 'スプレッドシート'}のほうを使いました`));
        base.overrides = makeBase(r.merged);
        // あとでシートに書く中身を、合わせた結果にしておく
        overrides.length = 0;
        for (const [id, v] of r.merged) if (v) overrides.push(overrideRecord(id, v, now));
      }
    }

    // (c) 予定の列（クラスごと） ----------------------------------
    for (const cls of planClasses) {
      const title = SHEET.plan(cls.id);
      const itemsById = itemsByGrade.get(cls.grade);
      const q = queues.find((x) => x.classId === cls.id);
      if (!itemsById) {
        if (q) warn(`${cls.name}：${cls.grade}年の単元一覧がタブレットにないので、予定は同期しませんでした（設定画面で単元一覧を読み込んでください）`);
        skipSheets.add(title);
        continue;
      }
      const local = new Map(q ? [[cls.id, canonPlan(q)]] : []);
      let remote = new Map(local);
      if (remoteData[title]) {
        const { value, errors } = rowsToPlan(remoteData[title], title, itemsById);
        if (errors.length) { errors.forEach(warn); skipSheets.add(title); continue; }
        // 予定の列がまだないクラスで、シートも空なら「ない」のまま（空の列を作らない）
        const empty = !value.entries.length && !value.skippedItemIds.length;
        remote = (empty && !q) ? new Map() : new Map([[cls.id, value]]);
      }
      const r = threeWayMerge({
        base: pick(base.plans, [cls.id]), local, remote,
        localTime: () => q?.updatedAt, remoteTime, firstTime,
      });
      const merged = r.merged.get(cls.id);
      if (r.toLocal.length && merged) {
        const rec = applyPlan(q || { classId: cls.id, grade: cls.grade }, merged, now);
        await db.put('planQueues', rec);
        if (q) Object.assign(q, rec); else queues.push(rec);
        pulled.push(`${cls.name}の予定`);
      }
      r.conflicts.forEach(() => summary.conflicts.push(`${cls.name}の予定：両方で直されていたので、新しく直したほうを使いました`));
      base.plans = { ...base.plans, ...makeBase(r.merged) };
      if (!merged) delete base.plans[cls.id];
    }

    summary.pulled = pulled;
    if (pulled.length) meta.lastPullAt = now;
    return pulled.length ? `取り込み：${pulled.join('、')}` : '家で直したところはありませんでした';
  });

  // ---------------------------------------------------------
  // 5. 手書きと写真をドライブへ
  // ---------------------------------------------------------
  const lessonById = new Map(lessons.map((l) => [l.id, l]));
  const folderLinks = new Map(); // lessonId → フォルダの URL（授業記録シートに書く）

  /** 授業のフォルダ（授業ノート/クラス名/日付_時限）を用意して ID を返す */
  const lessonFolder = async (lid) => {
    const [date, p] = lid.split('_p');
    let classId = lessonById.get(lid)?.classId;
    if (!classId) {
      try { classId = (await getDaySchedule(date)).slots.find((s) => s.period === Number(p))?.classId; } catch { /* 分からなければ下で「その他」 */ }
    }
    const clsName = classes.find((c) => c.id === classId)?.name || 'その他';
    const clsFolder = await ensureFolder(api, filesMeta, clsName, meta.driveFolderId, clsName);
    const id = await ensureFolder(api, filesMeta, `${date}_${p}時間目`, clsFolder, `${clsName}/${lid}`);
    folderLinks.set(lid, `https://drive.google.com/drive/folders/${id}`);
    return id;
  };

  await step('手書きと写真をドライブへ送る', async () => {
    const jobs = [];
    for (const ink of inks) {
      const rec = filesMeta.files[ink.id];
      if (!rec || rec.syncedUpdatedAt !== ink.updatedAt) jobs.push({ kind: 'ink', rec: ink });
    }
    for (const ph of photos) if (!filesMeta.files[ph.id]) jobs.push({ kind: 'photo', rec: ph });

    let n = 0;
    for (const job of jobs) {
      n++;
      const r = job.rec;
      const name = job.kind === 'ink' ? `手書き_${r.pageNo || 1}ページ.png` : `写真_${timeLabel(r.takenAt || r.updatedAt)}_${r.id.slice(-4)}.jpg`;
      onLog({ label: '手書きと写真をドライブへ送る', state: 'run', detail: `${n} / ${jobs.length}：${r.lessonId} ${name}` });
      try {
        const blob = job.kind === 'ink' ? await renderInkToPng(r) : r.blob;
        if (!blob) throw new Error('画像のデータがありません');
        const old = filesMeta.files[r.id];
        if (old?.fileId) {
          try {
            await api.uploadReplace(old.fileId, blob, name);
            summary.replaced++;
          } catch (err) {
            if (err.status !== 404) throw err;
            old.fileId = null; // ドライブで消されていたら、新しく送る
          }
        }
        if (!old?.fileId) {
          const fileMeta = (folderId) => ({ name, parents: [folderId], mimeType: job.kind === 'ink' ? 'image/png' : (r.mimeType || 'image/jpeg') });
          let created;
          try {
            created = await api.uploadNew(fileMeta(await lessonFolder(r.lessonId)), blob);
          } catch (err) {
            if (err.status !== 404) throw err;
            // 覚えていたフォルダがドライブで消されていた → 覚えを捨てて、フォルダを作り直してもう一度
            filesMeta.folders = {};
            created = await api.uploadNew(fileMeta(await lessonFolder(r.lessonId)), blob);
          }
          filesMeta.files[r.id] = { fileId: created.id, lessonId: r.lessonId, name };
          summary.uploaded++;
        }
        filesMeta.files[r.id].syncedUpdatedAt = r.updatedAt;
        await db.put('meta', filesMeta); // 1 つ送るごとに覚える（途中で止まっても二重に送らない）
      } catch (err) {
        if (err.status === 401) throw err; // ログインが切れたら全体を止める
        summary.failedFiles++;
        warn(`${r.lessonId} の${job.kind === 'ink' ? '手書き' : '写真'}を送れませんでした：${err.message}`);
      }
    }

    // タブレットで消した手書き・写真は、ドライブでもゴミ箱へ
    const alive = new Set([...inks.map((i) => i.id), ...photos.map((p) => p.id)]);
    for (const [localId, rec] of Object.entries(filesMeta.files)) {
      if (alive.has(localId)) continue;
      try {
        if (rec.fileId) await api.trashFile(rec.fileId, rec.name);
        delete filesMeta.files[localId];
        summary.trashed++;
      } catch (err) {
        if (err.status === 401) throw err;
        warn(`ドライブの「${rec.name}」をゴミ箱へ移せませんでした：${err.message}`);
      }
    }
    await db.put('meta', filesMeta);

    // 授業記録シートに載せるため、ファイルのある授業のフォルダの URL を集める
    for (const rec of Object.values(filesMeta.files)) {
      if (rec.lessonId && !folderLinks.has(rec.lessonId)) {
        const cached = Object.entries(filesMeta.folders).find(([path]) => path.endsWith(`/${rec.lessonId}`));
        if (cached) folderLinks.set(rec.lessonId, `https://drive.google.com/drive/folders/${cached[1]}`);
      }
    }
    return jobs.length || summary.trashed
      ? `新しく ${summary.uploaded} 件・上書き ${summary.replaced} 件・ゴミ箱へ ${summary.trashed} 件${summary.failedFiles ? `・失敗 ${summary.failedFiles} 件` : ''}`
      : '送るものはありませんでした';
  });

  // ---------------------------------------------------------
  // 6. スプレッドシートを書き直す
  // ---------------------------------------------------------
  await step('スプレッドシートに書き込む', async () => {
    const appUrl = new URL('./', location.href).href;
    const entryInfo = new Map();
    for (const q of queues) for (const e of q.entries || []) entryInfo.set(e.entryId, e);
    const allItems = new Map(curricula.flatMap((c) => c.items.map((it) => [it.id, it])));
    const doneByEntry = new Map();
    for (const l of lessons) if (l.status === 'done') for (const eid of l.queueEntryIds || []) doneByEntry.set(eid, l.id);

    // 書くシートの一覧（RAW＝書いたとおりの文字、USER＝日付やリンクとして読ませる）
    const raw = [
      { title: SHEET.howto, rows: howtoRows(appUrl) },
      ...timetables.map((t) => ({ title: SHEET.timetable(t), rows: timetableToRows(t, classes) })),
      { title: SHEET.overrides, rows: overridesToRows(overrides, classes) },
      ...curricula.sort((a, b) => a.grade - b.grade).map((c) => ({ title: SHEET.curriculum(c.grade), rows: curriculumToRows(c) })),
      ...planClasses.filter((c) => itemsByGrade.has(c.grade)).map((c) => ({
        title: SHEET.plan(c.id),
        rows: planToRows(queues.find((q) => q.classId === c.id) || { entries: [], skippedItemIds: [], pins: {} }, itemsByGrade.get(c.grade), doneByEntry),
        grade: c.grade,
      })),
    ];
    const user = [
      { title: SHEET.lessons, rows: lessonsToRows(lessons, { classes, entryInfo, itemsById: allItems, folderLinks }) },
      { title: SHEET.progress, rows: progressToRows({ classes, queues, curricula, lessons }) },
    ];
    const allTitles = [...raw, ...user].map((s) => s.title);

    // (a) 足りないシートを足す。新しいスプレッドシートなら最初の「シート1」を消す
    const have = new Map(sheetList.map((s) => [s.title, s.sheetId]));
    const addReq = allTitles.filter((t) => !have.has(t)).map((title) => ({
      addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } },
    }));
    if (newSpreadsheet) {
      for (const s of sheetList) if (!allTitles.includes(s.title)) addReq.push({ deleteSheet: { sheetId: s.sheetId } });
    }
    if (addReq.length) await api.batchUpdate(meta.spreadsheetId, addReq, 'シートを足す');
    sheetList = await api.getSheetList(meta.spreadsheetId);
    const idOf = new Map(sheetList.map((s) => [s.title, s.sheetId]));

    // (b) 中身を書く（読めないところがあったシートは、直してもらうためにそのまま残す）
    await api.rewriteSheets(meta.spreadsheetId, raw.filter((s) => !skipSheets.has(s.title)), 'RAW');
    await api.rewriteSheets(meta.spreadsheetId, user, 'USER_ENTERED');

    // (c) 見出しを太字に、セルに ▼ の選択肢をつける（家で入力を少なくするため）
    const classWords = [...classes.map((c) => c.name), FREE_WORD, NONE_WORD];
    const fmt = [];
    for (const t of allTitles) {
      fmt.push({ repeatCell: { range: { sheetId: idOf.get(t), startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.93, green: 0.95, blue: 1 } } }, fields: 'userEnteredFormat(textFormat,backgroundColor)' } });
    }
    for (const t of timetables) fmt.push(listRule(idOf.get(SHEET.timetable(t)), 1, 20, 1, 7, classWords));
    fmt.push(listRule(idOf.get(SHEET.overrides), 1, 500, 2, 3, classWords));
    for (const s of raw.filter((x) => x.grade)) {
      const sid = idOf.get(s.title);
      fmt.push(listRule(sid, 1, 1000, 1, 2, PLAN_KIND_WORDS, true));
      fmt.push(listRule(sid, 1, 1000, 6, 7, EVENT_PRESETS.map((p) => p.label), true));
      fmt.push({ setDataValidation: { range: { sheetId: sid, startRowIndex: 1, endRowIndex: 1000, startColumnIndex: 2, endColumnIndex: 3 }, rule: { condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: `=${quoteSheet(SHEET.curriculum(s.grade))}!$A$2:$A` }] }, strict: false, showCustomUi: true } } });
    }
    await api.batchUpdate(meta.spreadsheetId, fmt.filter((r) => !JSON.stringify(r).includes('"sheetId":null')), 'シートの見た目と選択肢の設定');
    return skipSheets.size ? `書き込みました（${[...skipSheets].join('・')} は読めないところがあるので、そのままにしました）` : '書き込みました';
  });

  // ---------------------------------------------------------
  // 7. 覚えておく
  // ---------------------------------------------------------
  base.key = META_BASE;
  base.savedAt = now;
  await db.put('meta', base);
  meta.lastSyncAt = now;
  await db.put('meta', meta);
  summary.spreadsheetUrl = meta.spreadsheetUrl;
  summary.folderUrl = meta.folderUrl;
  onLog({ label: '同期が終わりました', state: 'done' });
  return summary;
}

// -------------------------------------------------------------
// 小さな道具
// -------------------------------------------------------------

/** オブジェクトから、指定した key だけを取り出す */
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj?.[k] !== undefined) out[k] = obj[k];
  return out;
}

/** "2026-12-09T03:04:05Z" → "0304"（写真の名前に使う。ローカル時刻） */
function timeLabel(iso) {
  const d = iso ? new Date(iso) : new Date();
  return `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

/** フォルダを用意する（覚えている ID → 名前で探す → 作る の順） */
async function ensureFolder(api, filesMeta, name, parentId, cacheKey) {
  const cached = filesMeta.folders[cacheKey];
  if (cached) return cached;
  const found = await api.findFolder(name, parentId);
  const id = found ? found.id : (await api.createFolder(name, parentId)).id;
  filesMeta.folders[cacheKey] = id;
  return id;
}

/** セルに ▼ の選択肢をつける設定（strict=true なら一覧にない文字は入れられない） */
function listRule(sheetId, r0, r1, c0, c1, words, strict = false) {
  return {
    setDataValidation: {
      range: { sheetId: sheetId ?? null, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 },
      rule: { condition: { type: 'ONE_OF_LIST', values: words.map((w) => ({ userEnteredValue: w })) }, strict, showCustomUi: true },
    },
  };
}
