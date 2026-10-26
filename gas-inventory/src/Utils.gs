/** 汎用ユーティリティ */

/** 全角英数・記号を半角に寄せ、前後の空白を落とす */
function normalizeText_(v) {
  if (v === null || v === undefined) return '';
  var s = String(v);
  s = s.replace(/[！-～]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  });
  return s.replace(/　/g, ' ').replace(/^\s+|\s+$/g, '');
}

/** "¥1,234" "1,234円" "(500)" などを数値にする。空欄は 0 */
function toNumber_(v) {
  if (typeof v === 'number') return v;
  var s = normalizeText_(v);
  if (s === '') return 0;
  var negative = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[^0-9.]/g, '');
  if (s === '') return 0;
  var n = parseFloat(s);
  if (isNaN(n)) return 0;
  return negative ? -n : n;
}

/** 各種表記の日付を Date にする。失敗したら null */
function toDate_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return v;
  var s = normalizeText_(v);
  if (s === '') return null;

  var m = s.match(/(\d{4})[\/\-年.](\d{1,2})[\/\-月.](\d{1,2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);

  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);

  // ISO8601 など
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function ymd_(date) {
  if (!date) return '';
  return Utilities.formatDate(date, CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

function ym_(date) {
  if (!date) return '';
  return Utilities.formatDate(date, CONFIG.TIMEZONE, 'yyyy-MM');
}

function nowStr_() {
  return Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

/** 行の同一性を判定するためのハッシュ（重複取込の防止に使う） */
function rowHash_(parts) {
  var src = parts.map(function (p) { return normalizeText_(p); }).join('|');
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, src, Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    return ('0' + (b & 0xFF).toString(16)).slice(-2);
  }).join('');
}

/** 小数の丸め誤差を抑える */
function round_(n, digits) {
  var p = Math.pow(10, digits === undefined ? 2 : digits);
  return Math.round((n + Number.EPSILON) * p) / p;
}
