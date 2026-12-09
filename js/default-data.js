// =============================================================
// default-data.js  ―  はじめて開いたときに入れる初期データ
// -------------------------------------------------------------
// 2026年2期の時間割（もらったテキストから作成）と担当クラスです。
// 生徒の個人情報は入っていません。
// あとで「同期」でスプレッドシートから取り込んだ時間割があれば、
// そちらで上書きされます。
// =============================================================

import { SCHEMA_VERSION } from './schema.js';

/** アプリの設定（1件だけ） */
export const DEFAULT_SETTINGS = {
  id: 'app',
  schemaVersion: SCHEMA_VERSION,
  termName: '2026年2期',
  termStart: null,          // 学期の始まりの日 "YYYY-MM-DD"（予定機能で使う。未設定なら null）
  termEnd: '2026-12-24',    // 学期の終わりの日（2期は12月24日まで）
  activeTimetableId: '2026-2',
  subjectLabel: '数学',
};

/**
 * 担当クラス
 *  grade          : 学年（単元一覧を選ぶのに使う）。null なら単元一覧を使わない
 *  tracksProgress : true なら単元一覧で予定・進度を管理する
 */
export const DEFAULT_CLASSES = [
  { id: '1-4', name: '1年4組', grade: 1, tracksProgress: true, color: '#16a34a', sortOrder: 1 },
  { id: '3-2', name: '3年2組', grade: 3, tracksProgress: true, color: '#2563eb', sortOrder: 2 },
  { id: '3-3', name: '3年3組', grade: 3, tracksProgress: true, color: '#9333ea', sortOrder: 3 },
  { id: '3-4', name: '3年4組', grade: 3, tracksProgress: true, color: '#ea580c', sortOrder: 4 },
  // 支援学級：時間割には出すが、進度は管理しない（あとで変更できる）
  { id: 'shien', name: '支援学級', grade: null, tracksProgress: false, color: '#0891b2', sortOrder: 5 },
];

// 書きやすくするための短い関数
const L = (classId) => ({ kind: 'lesson', classId });   // 授業
const O = (label) => ({ kind: 'other', label });        // 授業以外
const F = () => ({ kind: 'free' });                     // 空き

/**
 * 基本の時間割（2026年2期）
 *  days の配列の 1 番目が 1 時間目。月・木は 5 時間、火水金は 6 時間。
 */
export const DEFAULT_TIMETABLE = {
  id: '2026-2',
  name: '2026年2期',
  validFrom: null,   // この時間割を使い始める日（null なら期限なし）
  validTo: null,     // この時間割の最後の日
  days: {
    mon: [L('1-4'), L('3-3'), L('3-4'), F(), L('shien')],
    tue: [L('3-2'), L('3-4'), L('3-3'), L('1-4'), F(), F()],
    wed: [O('学年会'), F(), L('3-4'), F(), L('3-3'), L('3-2')],
    // 木曜：元のテキストは6コマ目に「空」がありましたが、「木は5時間」とあるので5コマにしています
    thu: [L('1-4'), O('生徒指導部員会'), L('3-2'), F(), O('1年道徳')],
    fri: [L('shien'), L('3-4'), L('3-3'), L('3-2'), L('1-4'), O('1-4総合')],
    sat: [],
    sun: [],
  },
  updatedAt: null,
};
