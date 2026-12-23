// =============================================================
// default-data.js  ―  はじめて開いたときに入れる初期データ
// -------------------------------------------------------------
// 2026年2期・3期の時間割（もらったテキストから作成）と担当クラスです。
// 生徒の個人情報は入っていません。
// あとで「同期」でスプレッドシートから取り込んだ時間割があれば、
// そちらで上書きされます。
// =============================================================

import { SCHEMA_VERSION } from './schema.js';

/** アプリの設定（1件だけ） */
export const DEFAULT_SETTINGS = {
  id: 'app',
  schemaVersion: SCHEMA_VERSION,
  activeTimetableId: '2026-2', // 期間（validFrom / validTo）のある時間割が 1 つもないときだけ使う予備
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

// 授業時間（はじまり, おわり）。配列の 1 番目が 1 時間目
const TIMES_5 = [ // 月・木（5時間の日）
  ['8:40', '9:30'], ['9:40', '10:30'], ['10:40', '11:30'], ['11:40', '12:30'], ['13:40', '14:30'],
];
const TIMES_6 = [ // 火・水・金（6時間の日）
  ['8:40', '9:30'], ['9:40', '10:30'], ['10:40', '11:30'], ['11:40', '12:30'], ['13:30', '14:20'], ['14:30', '15:20'],
];

/**
 * 基本の時間割（学期ごとに 1 つ）
 *  validFrom / validTo … その時間割を使う期間。日付を見て自動で切り替わる。
 *                        null は「こちら側の期限なし」
 *  classLastDay        … 学期の途中で授業が終わるクラスの最後の授業日。次の日から、そのコマは空きになる。なくてもよい
 *  days                … 配列の 1 番目が 1 時間目。月・木は 5 時間、火水金は 6 時間
 *  periodTimes         … 授業時間。なくてもよい（ないときは画面に時刻を出さない）
 *
 * ★新しい学期の時間割が決まったら、ここに 1 つ書き足す。
 *   すでに使っているタブレットにも、次に開いたとき自動で入る（js/timetable.js の ensureTimetables）。
 */
export const DEFAULT_TIMETABLES = [
  {
    id: '2026-2',
    name: '2026年2期',
    validFrom: null,
    validTo: '2026-12-24',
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
  },
  {
    id: '2026-3',
    name: '2026年3期',
    validFrom: '2027-01-07',
    validTo: '2027-03-31',
    // 3年生は、県立高校入試の学力検査（令和9年2月25日・木）の前日まで
    // 出典：茨城県教育委員会「令和9年度茨城県立高等学校入学者選抜実施要項」
    classLastDay: { '3-2': '2027-02-24', '3-3': '2027-02-24', '3-4': '2027-02-24' },
    days: {
      mon: [L('1-4'), L('3-4'), L('3-3'), F(), L('shien')],
      tue: [L('3-4'), L('3-2'), L('3-3'), L('1-4'), F(), F()],
      wed: [O('学年会'), L('1-4'), L('3-4'), F(), L('3-3'), L('3-2')],
      thu: [L('1-4'), O('生徒指導部員会'), L('3-2'), F(), O('1年道徳')],
      fri: [L('shien'), L('3-4'), L('3-3'), L('3-2'), O('1-4学活'), O('1-4総合')],
      sat: [],
      sun: [],
    },
    periodTimes: { mon: TIMES_5, tue: TIMES_6, wed: TIMES_6, thu: TIMES_5, fri: TIMES_6 },
    updatedAt: null,
  },
];
