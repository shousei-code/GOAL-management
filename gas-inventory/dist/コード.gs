/**
 * 部門別の原価・数量・送料 自動集計（Google Apps Script）
 *
 * このファイルは src/*.gs をまとめて生成したものです。
 * 直接編集せず、src/ を直してから次のコマンドで作り直してください。
 *   node tools/build-bundle.js
 *
 * 生成日時: 2026-12-17T03:06:02.806Z
 */

// ==========================================================================
// Config.gs
// ==========================================================================

/**
 * 設定。
 * ID やトークンは「ファイル > プロジェクトの設定 > スクリプト プロパティ」に
 * 同名のキーで登録してください（コードに直書きしないため）。
 */

function prop_(key, fallback) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  return (v === null || v === '') ? fallback : v;
}

var CONFIG = {
  /** 出力先スプレッドシート。空ならこのスクリプトを紐付けたスプレッドシートを使う */
  get SPREADSHEET_ID() { return prop_('SPREADSHEET_ID', ''); },

  /** CSV を置く取込フォルダ（PC から同期 / アップロードされる場所） */
  get INTAKE_FOLDER_ID() { return prop_('INTAKE_FOLDER_ID', ''); },

  /** 取込後の退避先。空なら取込フォルダの下に自動で作る */
  get ARCHIVE_FOLDER_ID() { return prop_('ARCHIVE_FOLDER_ID', ''); },
  get ERROR_FOLDER_ID()   { return prop_('ERROR_FOLDER_ID', ''); },

  /** Web App 経由でアップロードする場合の共有シークレット */
  get WEBAPP_TOKEN() { return prop_('WEBAPP_TOKEN', ''); },

  /** 1 回の実行で処理する最大ファイル数（実行時間 6 分の上限対策） */
  get MAX_FILES_PER_RUN() { return parseInt(prop_('MAX_FILES_PER_RUN', '20'), 10); },

  TIMEZONE: 'Asia/Tokyo'
};

/** シート名 */
var SHEETS = {
  MASTER:    '商品マスタ',
  RAW_ORDER: '受注明細RAW',
  RAW_SHIP:  '送料RAW',
  LINES:     '受注明細',
  SHIPMENT:  '送料明細',
  SEGMENT:   '部門別集計',
  PRODUCT:   '部門別商品',
  PARTNER:   '取引先別',
  ISSUE:     '要確認',
  LOG:       '取込ログ'
};

/**
 * 取込フォーマット定義。
 * - kind    : ORDER（受注明細）/ SHIPPING（送料）
 * - match   : 必須ヘッダ（別名をいくつ並べてもよい）。全部そろった方を採用する
 * - columns : 内部項目 -> CSV のヘッダ名候補
 *
 * 列名が変わったら、ここに別名を 1 語足すだけで対応できます。
 */
var FORMATS = [
  {
    // 2026-10 以降の形式。明細行ごとに品番と数量が入っているので推定が不要
    id: 'order_detail_line',
    kind: 'ORDER',
    quantityMode: 'LINE',
    match: { headers: [['注文番号'], ['品名（明細）', '品名(明細)'], ['数量（明細）', '数量(明細)']] },
    columns: {
      orderNo:     ['注文番号', '受注番号', 'Order ID'],
      sku:         ['品番（明細）', '品番(明細)', '品番', 'SKU'],
      productName: ['品名（明細）', '品名(明細)', '品名', '商品名'],
      itemCount:   ['数量（明細）', '数量(明細)'],
      shipTo:      ['送付先名', 'お届け先', '配送先'],
      orderer:     ['注文者名', 'ご依頼主']
    }
  },
  {
    // 2026-09 までの形式。「商品点数」が注文単位の合計なので数量を推定する
    id: 'order_detail_total',
    kind: 'ORDER',
    quantityMode: 'ORDER',
    match: { headers: [['注文番号'], ['商品名'], ['商品点数', '点数']] },
    columns: {
      orderNo:     ['注文番号', '受注番号', 'Order ID'],
      productName: ['商品名', '品名', 'タイトル'],
      itemCount:   ['商品点数', '点数', '数量', 'Qty'],
      shipTo:      ['送付先名', 'お届け先', '配送先'],
      // 月によっては 1 ファイルに送料まで入ってくるので、あれば一緒に読み取る
      orderer:     ['注文者名', 'ご依頼主'],
      size:        ['出荷サイズ', 'サイズ'],
      packages:    ['出荷個口数', '出荷個口', '個口数', '口数'],
      amount:      ['請求金額(税抜)', '請求金額（税抜）', '請求金額', '送料']
    }
  },
  {
    id: 'shipping',
    kind: 'SHIPPING',
    match: {
      headers: [
        ['注文番号', '受注番号'],
        ['出荷サイズ', 'WMS登録サイズ', '請求金額(税抜)', '請求金額（税抜）', '請求金額']
      ]
    },
    columns: {
      orderNo:  ['注文番号', '受注番号'],
      orderer:  ['注文者名', 'ご依頼主'],
      shipTo:   ['送付先名', 'お届け先', '配送先'],
      size:     ['出荷サイズ', 'サイズ'],
      packages: ['出荷個口数', '個口数', '口数'],
      amount:   ['請求金額(税抜)', '請求金額（税抜）', '請求金額', '送料']
    }
  }
];

// ==========================================================================
// Utils.gs
// ==========================================================================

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

// ==========================================================================
// Catalog.gs
// ==========================================================================

/**
 * 商品マスタ（原価）と部門の判定ルール。
 *
 * 原価の出典：スプレッドシート「その他 月次棚卸シート」の「仕入れ単価（税抜）」列。
 * 棚卸の在庫評価に使われている実際の仕入単価なので、会計の数字と揃います。
 *
 * ※「ショウセイ 原価Viváte H / Viváte BIJU System」の【仕入れ価格】欄とは
 *   一部の商品で金額が違います（下の表の「原価マスタ」欄）。あちらは数量を
 *   まとめたときの目標単価で、棚卸シートの方が実際の仕入単価です。
 *   どちらを使うかは スプレッドシートの『商品マスタ』シートで切り替えられます。
 *
 *     商品                         棚卸シート   原価マスタ
 *     ビジュ システム 1〜4           2,480       2,000
 *     リディームシャンプー 300ml      1,570       1,500
 *     リワードトリートメント 300ml    1,630       1,560
 *     ビジュケアミルク 100ml          980         900
 *     詰替 1000ml（SP/TM）           2,500       2,500（一致）
 *     お試し 100ml（SP/TM）           550         550（一致）
 */

/** 原価未設定を表す。集計時に「要確認」へ出ます */
var COST_UNKNOWN = null;

/**
 * 商品名の判定ルール。**上から順に**評価し、最初に当たったものを採用します。
 * type:
 *   ITEM   … 実際に出荷する商品。点数と原価に計上する
 *   BUNDLE … EC のセット商品ページ名（親行）。中身が別行にあるので原価は計上しない
 *   PROMO  … パンフレット等の販促物。点数にも原価にも計上しない
 */
var PRODUCT_RULES = [
  // --- 販促物（先に除外しないと「ミルク」「ブラシ」に誤マッチする） ---
  { re: /パンフレット/, sku: 'PROMO-PAMPHLET', name: 'パンフレット', type: 'PROMO', cost: 0 },

  // --- セット商品ページ（親行）。構成品が別行に並ぶので原価は子行で計上する ---
  // not: 「コルセットファンデーション」のように商品名の一部が「セット」になるものを除外する
  { re: /セット/, not: /コルセット/, sku: 'BUNDLE', name: 'セット商品（親行）', type: 'BUNDLE', cost: 0 },

  // --- ビジュ システムの有償サンプル（100ml）。本体より先に判定する ---
  { re: /サンプル.*ビジュ\s*システム|ビジュ\s*システム.*(有償)?サンプル/, sku: 'BIJU-SAMPLE',
    name: 'ビバテ ビジュ システム（有償サンプル 100ml）', type: 'ITEM', cost: 550 },

  // --- Viváte BIJU System（美寿システム 1000ml） ---
  { re: /ビジュ\s*システム\s*[1１]/, sku: 'BIJU-1', name: 'ビバテ ビジュ システム1', type: 'ITEM', cost: 2480 },
  { re: /ビジュ\s*システム\s*[2２]/, sku: 'BIJU-2', name: 'ビバテ ビジュ システム2', type: 'ITEM', cost: 2480 },
  { re: /ビジュ\s*システム\s*[3３]/, sku: 'BIJU-3', name: 'ビバテ ビジュ システム3', type: 'ITEM', cost: 2480 },
  { re: /ビジュ\s*システム\s*[4４]/, sku: 'BIJU-4', name: 'ビバテ ビジュ システム4', type: 'ITEM', cost: 2480 },

  // --- 自由が丘ライン。容量の細かい方から順に判定する（サイズ指定なしは 700ml レフィル扱い） ---
  { re: /自由[ヶが]丘.*トリートメント\s*プラス/, sku: 'JIYU-TMP-280', name: '自由が丘トリートメントプラス 280ml', type: 'ITEM', cost: 918 },
  { re: /自由[ヶが]丘.*シャンプー\s*250\s*ml/i,     sku: 'JIYU-SP-250', name: '自由が丘シャンプー 250ml',     type: 'ITEM', cost: 650 },
  { re: /自由[ヶが]丘.*トリートメント\s*250\s*ml/i, sku: 'JIYU-TM-250', name: '自由が丘トリートメント 250ml', type: 'ITEM', cost: 860 },
  { re: /自由[ヶが]丘.*シャンプー\s*30\s*ml/i,      sku: 'JIYU-SP-30',  name: '自由が丘シャンプー 30ml',      type: 'ITEM', cost: 161 },
  { re: /自由[ヶが]丘.*トリートメント\s*30\s*ml/i,  sku: 'JIYU-TM-30',  name: '自由が丘トリートメント 30ml',  type: 'ITEM', cost: 161 },
  { re: /自由[ヶが]丘.*シャンプー/,     sku: 'JIYU-SP-700', name: '自由が丘シャンプー レフィル 700ml',     type: 'ITEM', cost: 1760 },
  { re: /自由[ヶが]丘.*トリートメント/, sku: 'JIYU-TM-700', name: '自由が丘トリートメント レフィル 700ml', type: 'ITEM', cost: 1779 },

  // --- 100ml（お試し／サンプル）※300ml より先に判定する ---
  { re: /シャンプー\s*100\s*ml/i,     sku: 'SP-100',  name: 'ビバテ シャンプー 100ml',     type: 'ITEM', cost: 550 },
  { re: /トリートメント\s*100\s*ml/i, sku: 'TM-100',  name: 'ビバテ トリートメント 100ml', type: 'ITEM', cost: 550 },

  // --- 1000ml 詰替用（仕入 2,500円）※300ml より先に判定する ---
  { re: /リディームシャンプー.*詰替|詰替.*リディームシャンプー/, sku: 'SP-1000', name: 'ビバテ リディームシャンプー 詰替用 1000ml',     type: 'ITEM', cost: 2500 },
  { re: /リワードトリートメント.*詰替|詰替.*リワードトリートメント/, sku: 'TM-1000', name: 'ビバテ リワードトリートメント 詰替用 1000ml', type: 'ITEM', cost: 2500 },

  // --- 300ml（仕入 1,500 / 1,560円） ---
  { re: /リディームシャンプー/,     sku: 'SP-300', name: 'ビバテ リディームシャンプー 300ml',     type: 'ITEM', cost: 1570 },
  { re: /リワードトリートメント/,   sku: 'TM-300', name: 'ビバテ リワードトリートメント 300ml',   type: 'ITEM', cost: 1630 },

  // --- ビジュケアミルク（アウトバス 100ml / 仕入 900円） ---
  { re: /ビジュケア\s*ミルク|BIJU\s*CARE\s*MILK/i, sku: 'MILK-100', name: 'ビバテ ビジュケアミルク 100ml', type: 'ITEM', cost: 980 },

  // --- 他社・仕入商品 ※原価未登録 ---
  { re: /スカルプブラシ|シャンプーソムリエ/, sku: 'BRUSH',     name: 'シャンプーソムリエ スカルプブラシ', type: 'ITEM', cost: 3934 },
  { re: /ハリトス|HARITHOTH/i,               sku: 'HARITHOTH', name: 'ハリトス ファンデーション',         type: 'ITEM', cost: 6000 }
];

/**
 * 受注システムの「品番（明細）」から商品を引くための対応表。
 * 商品名のゆらぎに左右されないので、品番がある月はこちらを優先します。
 * 新しい品番が出てきたら 1 行足してください（「要確認」シートに未登録として出ます）。
 */
var SKU_CODES = {
  // Viváte BIJU System（1000ml）
  'biju1000ml-1': 'BIJU-1',
  'biju1000ml-2': 'BIJU-2',
  'biju1000ml-3': 'BIJU-3',
  'biju1000ml-4': 'BIJU-4',
  // Viváte H 詰替用（1000ml）
  'vivate-sh1000ml': 'SP-1000',
  'vivate-tr1000ml': 'TM-1000',
  // Viváte H 本体（300ml）
  'vivate-sh': 'SP-300',
  'vivate-tr': 'TM-300',
  // ビジュケアミルク（100ml）
  'vivate-milk': 'MILK-100',
  // お試し・サンプル（100ml）
  'vivate sample - sp100ml': 'SP-100',
  'vivate sample - tr100ml': 'TM-100',
  // 他社・仕入商品
  'shampoosommelierbrush': 'BRUSH',
  'harithoth': 'HARITHOTH',
  // 自由が丘シリーズ
  'a_010': 'JIYU-SP-700',
  'jygtrr1': 'JIYU-TM-700',
  'jtr1': 'JIYU-TM-250',
  // セット商品のページ（親行）。中身が別行に並ぶので原価は子行で計上する
  'set_vivate_sp_tm_1000ml_bigsize': 'BUNDLE',
  'set_vivate100ml-travel_size': 'BUNDLE',
  'set_vivate_milk100ml-travel_size': 'BUNDLE',
  'vivate-sp_tr_milk_3set': 'BUNDLE',
  'vivate-set': 'BUNDLE',
  // 販促物
  'pamphlet': 'PROMO-PAMPHLET',
  'pamphlet2': 'PROMO-PAMPHLET',
  'milk-pamphlet': 'PROMO-PAMPHLET'
};

/** SKU -> 商品マスタの 1 件（PRODUCT_RULES から引けるようにした索引） */
function productBySku_(sku) {
  for (var i = 0; i < PRODUCT_RULES.length; i++) {
    if (PRODUCT_RULES[i].sku === sku) return PRODUCT_RULES[i];
  }
  return null;
}

/**
 * 商品を引く。品番があればそれを優先し、無ければ商品名から判定する。
 * @param {string} rawName 商品名
 * @param {string=} code   品番（明細）。無ければ省略
 * @return {Object|null}
 */
function matchProduct_(rawName, code) {
  var key = normalizeText_(code).toLowerCase();
  if (key && SKU_CODES[key]) {
    var byCode = productBySku_(SKU_CODES[key]);
    if (byCode) return byCode;
  }

  var name = normalizeText_(rawName).replace(/\s+/g, ' ');
  for (var i = 0; i < PRODUCT_RULES.length; i++) {
    var rule = PRODUCT_RULES[i];
    if (!rule.re.test(name)) continue;
    if (rule.not && rule.not.test(name)) continue;
    return rule;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 部門（セグメント）判定
// ---------------------------------------------------------------------------

/**
 * 部門コード。会計の「部門別 PL 総括表」と同じ並び・同じ表記にそろえています。
 * 列の順番もこの配列の順になります。
 */
var DEPARTMENTS = [
  '000共通',
  '001KEEP',
  '002THREE',
  '003SENSE',
  '004Vivate',
  '005AGT',
  '006CP旗の台',
  '007CP高田',
  '008BIJU',
  '009自由が丘'
];

var DEPT = {
  COMMON:  '000共通',
  KEEP:    '001KEEP',
  THREE:   '002THREE',
  SENSE:   '003SENSE',
  VIVATE:  '004Vivate',
  AGT:     '005AGT',
  CP_HATA: '006CP旗の台',
  CP_TAKA: '007CP高田',
  BIJU:    '008BIJU',
  JIYU:    '009自由が丘'
};

/**
 * 注文番号・送付先に出てくる取引先名 -> 部門。**上から順に**判定します。
 *
 * koujitsu … Vivate の EC 向け取引なので 004Vivate
 * LOUNGE   … ビジュの BtoB 卸なので 008BIJU
 */
var PARTNER_RULES = [
  // THREE / SENSE を先に判定する（「THREE by KEEP」が KEEP に当たってしまうため）
  { re: /three|スリー/i,           dept: DEPT.THREE,  name: 'THREE by KEEP' },
  { re: /sense|センス/i,           dept: DEPT.SENSE,  name: 'SENSE beauty salon' },
  { re: /keep|キープ/i,            dept: DEPT.KEEP,   name: 'KEEP HAIR DESIGN' },
  { re: /koujitsu|コウジツ/i,      dept: DEPT.VIVATE, name: '株式会社koujitsu' },
  { re: /lounge|ラウンジ/i,        dept: DEPT.BIJU,   name: 'LOUNGE Hair&Grooming' }
];

/** SKU が自由が丘シリーズかどうか */
function isJiyugaokaSku_(sku) {
  return /^JIYU-/.test(String(sku));
}

/**
 * 注文番号の形で分かる販売チャネル。いずれも 004Vivate に入れます。
 * 別部門にしたい場合はここの dept を変えてください。
 * note が空でないものは「要確認」シートに印がつきます。
 */
var CHANNEL_RULES = [
  // いずれも 004Vivate で確定（2026-11 確認済み）
  { re: /^influencer/i, dept: DEPT.VIVATE, note: '' },   // インフルエンサー発送
  { re: /sample/i,      dept: DEPT.VIVATE, note: '' },   // サンプル発送
  { re: /^\d{8}$/,      dept: DEPT.VIVATE, note: '' },   // 8 桁の注文番号（別チャネルの EC）
  { re: /^vivate[-_ ]?\d+$/i, dept: DEPT.VIVATE, note: '' }   // vivate-1 など個別採番の Vivate 発送
];

// ※ 8 桁の注文でも、商品がすべて自由が丘シリーズなら 009自由が丘 に振り替わります
//    （ブランド単位の部門が優先。10001974 / 10001975 / 10001977 がこれに当たります）

/**
 * 注文番号（＋送付先名）から部門を判定する。
 *
 * ※ 005AGT / 006CP旗の台 / 007CP高田 には、この受注データからは何も入りません
 *   （部門別 PL と列をそろえるため、集計表には 0 の列として残しています）。
 *   カラープラス各店への出荷は、自社店舗宛も含めてすべて 008BIJU（卸）です。
 *
 * @return {{dept: string, partner: string, note: string}}
 */
function classifyOrder_(orderNo, shipTo, orderer) {
  var no = normalizeText_(orderNo);
  var to = normalizeText_(shipTo);
  var from = normalizeText_(orderer);

  var byPartner = function (text) {
    for (var i = 0; i < PARTNER_RULES.length; i++) {
      if (PARTNER_RULES[i].re.test(text)) return PARTNER_RULES[i];
    }
    return null;
  };

  // 1. まず注文番号に取引先名が入っていないか見る（こちらが一番確実）
  var hit = byPartner(no);
  if (hit) return { dept: hit.dept, partner: hit.name, note: '' };

  // 2. 販促・サンプル・別番号帯の EC。いずれも Vivate の販売活動なので 004Vivate に入れ、
  //    判断を変えられるように「要確認」へ印をつける
  for (var c = 0; c < CHANNEL_RULES.length; c++) {
    if (CHANNEL_RULES[c].re.test(no)) {
      return { dept: CHANNEL_RULES[c].dept, partner: to || no, note: CHANNEL_RULES[c].note };
    }
  }

  // 3. 5 桁＝カラープラス向け。自社店舗宛も含めてすべて 008BIJU（卸）
  if (/^\d{5}$/.test(no)) {
    var note = /カラープラス/.test(to) ? '' : '5桁だが送付先が「カラープラス」ではありません';
    return { dept: DEPT.BIJU, partner: to, note: note };
  }

  // 4. 4 桁＝Vivate の EC（BtoC）
  if (/^\d{4}$/.test(no)) {
    return { dept: DEPT.VIVATE, partner: to, note: '' };
  }

  // 5. 注文番号で分からなければ、送付先名 → 注文者名 の順に見る
  //    （SENSE から個人宅へ直送する注文は、注文者名にだけ店名が入る）
  hit = byPartner(to) || byPartner(from);
  if (hit) return { dept: hit.dept, partner: hit.name, note: '' };

  // 6. 注文番号が無い行だけ 000共通。それ以外の未登録の取引先は既定で 004Vivate に入れる
  //    （毎月この形の個別採番が出てくるため。印は残すので「要確認」で見えます）
  if (no === '') {
    return { dept: DEPT.COMMON, partner: to, note: '注文番号がありません' };
  }
  return {
    dept: DEPT.VIVATE,
    partner: to || no,
    note: '未登録の取引先です。既定として 004Vivate に入れています'
        + '（別部門にする場合は PARTNER_RULES / CHANNEL_RULES に追加してください）'
  };
}

// ---------------------------------------------------------------------------
// 年月の表記
// ---------------------------------------------------------------------------

/** 'yyyy-MM' -> '令和8年9月'（令和元年 = 2019年） */
function toWareki_(ym) {
  var m = normalizeText_(ym).match(/^(\d{4})-(\d{2})$/);
  if (!m) return normalizeText_(ym);
  var year = parseInt(m[1], 10);
  var month = parseInt(m[2], 10);
  if (year < 2019) return year + '年' + month + '月';
  var reiwa = year - 2018;
  return '令和' + (reiwa === 1 ? '元' : reiwa) + '年' + month + '月';
}

// ==========================================================================
// Aggregate.gs
// ==========================================================================

/**
 * 受注明細 CSV と 送料 CSV から、部門別の原価・数量・送料を組み立てる本体。
 * スプレッドシートに触らない純粋な処理なので、ローカルでもそのまま検証できます。
 */

/**
 * 送料 CSV の「出荷個口数」と「請求金額(税抜)」は、行によって入れ替わって出力されています
 * （出荷サイズが "120,120,140" のような複数口の行）。送料は常に個口数より大きいので、
 * 大きい方を金額、小さい方を個口数として読み取ります。
 */
function normalizeShippingPair_(a, b) {
  var x = toNumber_(a);
  var y = toNumber_(b);
  if (y >= x) return { packages: x, amount: y };     // ヘッダ通り（個口数, 金額）
  return { packages: y, amount: x, swapped: true };  // 入れ替わっている
}

/**
 * 受注明細を注文ごとにまとめ、1 行あたりの数量を推定する。
 *
 * この CSV の「商品点数」は **明細行ごとの数量ではなく注文全体の合計点数** です
 * （セット商品の親行と構成品行に同じ値が入っている）。そのため
 *   1 行あたりの数量 = 注文の合計点数 ÷ 実商品行数
 * として推定し、割り切れない注文は「要確認」に出します。
 *
 * @param {Array<{orderNo:string, productName:string, itemCount:*, shipTo:string}>} rows
 */
function buildOrderLines_(rows, mode) {
  mode = mode || 'ORDER';

  var orders = {};
  var order = [];

  rows.forEach(function (r) {
    var no = normalizeText_(r.orderNo);
    if (no === '') return;

    if (!orders[no]) {
      orders[no] = {
        orderNo: no, shipTo: normalizeText_(r.shipTo), orderer: normalizeText_(r.orderer),
        itemCount: 0, lines: []
      };
      order.push(no);
    }
    if (!orders[no].orderer) orders[no].orderer = normalizeText_(r.orderer);

    var qty = toNumber_(r.itemCount);
    if (mode === 'ORDER') {
      // 合計点数は全行同じ値が入っている想定。食い違う場合は大きい方を採用して印をつける
      if (qty > orders[no].itemCount) {
        if (orders[no].itemCount > 0) orders[no].itemCountConflict = true;
        orders[no].itemCount = qty;
      }
    }

    orders[no].lines.push({
      rawName: normalizeText_(r.productName),
      product: matchProduct_(r.productName, r.sku),
      qty: qty
    });
  });

  var lines = [];
  var issues = [];

  order.forEach(function (no) {
    var o = orders[no];
    var seg = classifyOrder_(no, o.shipTo, o.orderer);
    var dept = seg.dept;

    if (o.itemCountConflict) {
      issues.push({ kind: '点数不一致', orderNo: no, detail: '同じ注文の行で商品点数が揃っていません' });
    }

    var unknownNames = {};
    var items = o.lines.filter(function (l) {
      if (!l.product) { unknownNames[l.rawName] = true; return false; }
      return l.product.type === 'ITEM';
    });
    Object.keys(unknownNames).forEach(function (n) {
      issues.push({ kind: '商品名未登録', orderNo: no, detail: n });
    });

    if (!items.length) {
      issues.push({ kind: '商品なし', orderNo: no, detail: '原価を計上できる商品行がありません' });
      return;
    }

    // 自由が丘シリーズだけの注文は、ブランド独立の 009自由が丘 に振り替える
    var jiyu = items.filter(function (l) { return isJiyugaokaSku_(l.product.sku); }).length;
    if (jiyu > 0) {
      if (jiyu === items.length) {
        dept = DEPT.JIYU;
        seg.note = '';   // 自由が丘として確定したので、取引先が未登録でも注意書きは不要
      } else {
        issues.push({
          kind: '部門判定', orderNo: no,
          detail: '自由が丘シリーズと他ブランドが同じ注文に混在しています（' + dept + ' のままにしました）'
        });
      }
    }

    if (seg.note) issues.push({ kind: '部門判定', orderNo: no, detail: seg.note });

    // 同じ注文に同じ商品が複数行ある場合はまとめる
    var bySku = {};
    var skuOrder = [];
    var addQty = function (product, qty) {
      var sku = product.sku;
      if (!bySku[sku]) { bySku[sku] = { product: product, qty: 0 }; skuOrder.push(sku); }
      bySku[sku].qty += qty;
    };

    var fixed;
    if (mode === 'LINE') {
      // 明細行ごとに数量が入っているので、そのまま使う（推定なし）
      fixed = true;
      items.forEach(function (l) {
        if (l.qty <= 0) {
          issues.push({ kind: '数量不明', orderNo: no, detail: l.product.name + ' の数量が空欄または 0 です' });
        }
        addQty(l.product, l.qty);
      });
    } else {
      // 「商品点数」が注文単位の合計しかないので、商品種類数で割って推定する
      var qty;
      if (o.itemCount <= 0) {
        qty = 0; fixed = false;
        issues.push({ kind: '点数不明', orderNo: no, detail: '商品点数が空欄または 0 です' });
      } else if (o.itemCount % items.length === 0) {
        qty = o.itemCount / items.length; fixed = true;
      } else {
        qty = round_(o.itemCount / items.length, 4); fixed = false;
        issues.push({
          kind: '数量推定不可', orderNo: no,
          detail: '合計 ' + o.itemCount + ' 点 ÷ 商品 ' + items.length + ' 種類 が割り切れません。明細ごとの数量が必要です'
        });
      }
      items.forEach(function (l) { addQty(l.product, qty); });
    }

    skuOrder.forEach(function (sku) {
      var e = bySku[sku];
      var unitCost = e.product.cost;
      if (unitCost === COST_UNKNOWN) {
        issues.push({ kind: '原価未登録', orderNo: no, detail: e.product.name });
      }
      lines.push({
        orderNo: no,
        segment: dept,
        partner: seg.partner,
        shipTo: o.shipTo,
        sku: sku,
        productName: e.product.name,
        qty: round_(e.qty, 4),
        unitCost: unitCost === COST_UNKNOWN ? '' : unitCost,
        cost: unitCost === COST_UNKNOWN ? '' : round_(unitCost * e.qty),
        fixed: fixed ? '確定' : '要確認'
      });
    });
  });

  return { lines: lines, issues: issues, orders: orders };
}

/**
 * 送料 CSV を部門つきに整える。
 * @param {Array<{orderNo:string, orderer:string, shipTo:string, size:string, col6:*, col7:*}>} rows
 */
function buildShipments_(rows) {
  var out = [];
  var issues = [];

  rows.forEach(function (r) {
    var no = normalizeText_(r.orderNo);
    if (no === '') return;
    var shipTo = normalizeText_(r.shipTo);
    var seg = classifyOrder_(no, shipTo, normalizeText_(r.orderer));
    var pair = normalizeShippingPair_(r.col6, r.col7);

    if (pair.swapped) {
      issues.push({ kind: '列の入れ替わり', orderNo: no, detail: '個口数と請求金額が逆に出力されていたため読み替えました' });
    }
    out.push({
      orderNo: no,
      segment: seg.dept,
      partner: seg.partner,
      orderer: normalizeText_(r.orderer),
      shipTo: shipTo,
      size: normalizeText_(r.size),
      packages: pair.packages,
      freight: pair.amount
    });
  });

  return { shipments: out, issues: issues };
}

/** 明細と送料を突き合わせ、部門別・商品別に集計する */
function aggregate_(detailRows, shipRows, quantityMode) {
  var built = buildOrderLines_(detailRows, quantityMode);
  var ship = buildShipments_(shipRows);
  var issues = built.issues.concat(ship.issues);

  var detailOrders = {};
  built.lines.forEach(function (l) { detailOrders[l.orderNo] = l.segment; });

  // 送料は受注明細側で確定した部門に合わせる（自由が丘への振り替えなどを反映するため）
  ship.shipments.forEach(function (s) {
    if (detailOrders[s.orderNo]) s.segment = detailOrders[s.orderNo];
  });
  var shipOrders = {};
  ship.shipments.forEach(function (s) { shipOrders[s.orderNo] = true; });

  Object.keys(detailOrders).forEach(function (no) {
    if (!shipOrders[no]) issues.push({ kind: '送料なし', orderNo: no, detail: '受注明細にあるが送料 CSV に無い注文です' });
  });
  ship.shipments.forEach(function (s) {
    if (!detailOrders[s.orderNo]) {
      issues.push({ kind: '明細なし', orderNo: s.orderNo, detail: '送料 CSV にあるが受注明細に無い注文です' });
    }
  });

  // --- 部門別 ---
  var seg = {};
  var touchSeg = function (name) {
    if (!seg[name]) {
      seg[name] = {
        segment: name, orders: {}, qty: 0, cost: 0,
        freight: 0, packages: 0, shipOrders: 0, costUnknownQty: 0
      };
    }
    return seg[name];
  };

  built.lines.forEach(function (l) {
    var s = touchSeg(l.segment);
    s.orders[l.orderNo] = true;
    s.qty = round_(s.qty + l.qty, 4);
    if (l.cost === '') s.costUnknownQty = round_(s.costUnknownQty + l.qty, 4);
    else s.cost = round_(s.cost + l.cost);
  });

  ship.shipments.forEach(function (s0) {
    var s = touchSeg(s0.segment);
    s.orders[s0.orderNo] = true;
    s.freight = round_(s.freight + s0.freight);
    s.packages += s0.packages;
    s.shipOrders++;
  });

  var segments = Object.keys(seg).sort().map(function (name) {
    var s = seg[name];
    return {
      segment: name,
      orders: Object.keys(s.orders).length,
      qty: s.qty,
      cost: s.cost,
      costUnknownQty: s.costUnknownQty,
      shipOrders: s.shipOrders,
      packages: s.packages,
      freight: s.freight,
      total: round_(s.cost + s.freight)
    };
  });

  // --- 部門 × 商品 別 ---
  var prod = {};
  var prodOrder = [];
  built.lines.forEach(function (l) {
    var key = l.segment + '\u0001' + l.sku;
    if (!prod[key]) {
      prod[key] = { segment: l.segment, sku: l.sku, productName: l.productName, unitCost: l.unitCost, qty: 0, cost: 0, unknown: false };
      prodOrder.push(key);
    }
    prod[key].qty = round_(prod[key].qty + l.qty, 4);
    if (l.cost === '') prod[key].unknown = true;
    else prod[key].cost = round_(prod[key].cost + l.cost);
  });

  var products = prodOrder.map(function (k) { return prod[k]; }).sort(function (a, b) {
    if (a.segment !== b.segment) return a.segment < b.segment ? -1 : 1;
    return b.qty - a.qty;
  });

  // --- 取引先（サロン）別 ---
  var part = {};
  built.lines.forEach(function (l) {
    var key = l.segment + '\u0001' + l.partner;
    if (!part[key]) part[key] = { segment: l.segment, partner: l.partner, qty: 0, cost: 0, freight: 0 };
    part[key].qty = round_(part[key].qty + l.qty, 4);
    if (l.cost !== '') part[key].cost = round_(part[key].cost + l.cost);
  });
  ship.shipments.forEach(function (s) {
    var key = s.segment + '\u0001' + s.partner;
    if (!part[key]) part[key] = { segment: s.segment, partner: s.partner, qty: 0, cost: 0, freight: 0 };
    part[key].freight = round_(part[key].freight + s.freight);
  });
  var partners = Object.keys(part).map(function (k) { return part[k]; }).sort(function (a, b) {
    if (a.segment !== b.segment) return a.segment < b.segment ? -1 : 1;
    return (b.cost + b.freight) - (a.cost + a.freight);
  });

  return {
    lines: built.lines,
    shipments: ship.shipments,
    segments: segments,
    products: products,
    partners: partners,
    issues: issues
  };
}

// ==========================================================================
// Matrix.gs
// ==========================================================================

/**
 * 月ごとの「部門が列」のクロス集計表を組み立てる。
 * 会計の部門別 PL 総括表と同じ並びにそろえてあるので、そのまま見比べられます。
 */

/**
 * @param {string} ym 'yyyy-MM'
 * @param {Object} result aggregate_() の戻り値
 * @return {Array<Array>} そのままシートに貼れる二次元配列
 */
function buildMonthlyMatrix_(ym, result) {
  var depts = DEPARTMENTS;
  var col = {};
  depts.forEach(function (d, i) { col[d] = i; });

  var zeros = function () { return depts.map(function () { return 0; }); };
  var sum = function (arr) { return arr.reduce(function (a, b) { return a + b; }, 0); };

  // --- 商品 × 部門 の 原価 / 数量 ---
  var products = {};
  var productOrder = [];
  var unknownCost = {};

  result.products.forEach(function (p) {
    if (!products[p.sku]) {
      products[p.sku] = { name: p.productName, unitCost: p.unitCost, cost: zeros(), qty: zeros() };
      productOrder.push(p.sku);
    }
    var i = col[p.segment];
    if (i === undefined) return;
    products[p.sku].qty[i] = round_(products[p.sku].qty[i] + p.qty, 4);
    if (p.unknown) unknownCost[p.sku] = true;
    else products[p.sku].cost[i] = round_(products[p.sku].cost[i] + p.cost);
  });

  // 原価の大きい商品から並べる
  productOrder.sort(function (a, b) { return sum(products[b].cost) - sum(products[a].cost); });

  // --- 部門ごとの 送料 / 注文件数 / 口数 ---
  var freight = zeros(), orders = zeros(), packages = zeros();
  result.segments.forEach(function (s) {
    var i = col[s.segment];
    if (i === undefined) return;
    freight[i] = round_(freight[i] + s.freight);
    orders[i] += s.orders;
    packages[i] += s.packages;
  });

  // --- 表の組み立て ---
  var rows = [];
  var push = function (label, values) {
    rows.push([label].concat(values).concat([round_(sum(values), 4)]));
  };
  var blank = function () { rows.push(['']); };

  rows.push([toWareki_(ym) + '　部門別 原価・送料']);
  rows.push(['対象年月: ' + ym + '　/　作成: ' + nowStr_()]);
  blank();

  rows.push([''].concat(depts).concat(['計']));

  rows.push(['▼ 原価（税別）']);
  var costTotal = zeros();
  productOrder.forEach(function (sku) {
    var p = products[sku];
    if (sum(p.cost) === 0 && !unknownCost[sku]) return;
    push('　' + p.name + (unknownCost[sku] ? '（原価未登録）' : ''), p.cost);
    p.cost.forEach(function (v, i) { costTotal[i] = round_(costTotal[i] + v); });
  });
  push('原価 計', costTotal);
  push('送料', freight);
  push('原価＋送料', costTotal.map(function (v, i) { return round_(v + freight[i]); }));

  blank();
  rows.push(['▼ 出荷数量（点）']);
  var qtyTotal = zeros();
  productOrder.forEach(function (sku) {
    var p = products[sku];
    if (sum(p.qty) === 0) return;
    push('　' + p.name, p.qty);
    p.qty.forEach(function (v, i) { qtyTotal[i] = round_(qtyTotal[i] + v, 4); });
  });
  push('数量 計', qtyTotal);

  blank();
  push('注文件数', orders);
  push('出荷口数', packages);

  // --- 注記 ---
  var unknownNames = Object.keys(unknownCost).map(function (sku) { return products[sku].name; });
  var estimated = {};
  result.lines.forEach(function (l) { if (l.fixed !== '確定') estimated[l.orderNo] = true; });
  var estimatedOrders = Object.keys(estimated);

  if (unknownNames.length || estimatedOrders.length) {
    blank();
    rows.push(['▼ 注意']);
    if (unknownNames.length) {
      rows.push(['　原価が未登録のため 0 円で計算した商品: ' + unknownNames.join(' / ')]);
    }
    if (estimatedOrders.length) {
      rows.push(['　数量を推定した注文（合計点数が商品種類数で割り切れない）: ' + estimatedOrders.join(' / ')]);
    }
  }

  // 列数をそろえる（シートに貼るときに形が崩れないように）
  var width = depts.length + 2;
  return rows.map(function (r) {
    var out = r.slice();
    while (out.length < width) out.push('');
    return out;
  });
}

// ==========================================================================
// Sheets.gs
// ==========================================================================

/** スプレッドシートの構造定義と読み書き */

var HEADERS = {};

HEADERS[SHEETS.MASTER] = [
  'SKU', '商品名', '種別', '原価(税別)', '備考'
];

HEADERS[SHEETS.RAW_ORDER] = [
  '年月', '注文番号', '品番', '商品名', '数量', '送付先名', '注文者名', '数量の種類',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.RAW_SHIP] = [
  '年月', '注文番号', '注文者名', '送付先名', '出荷サイズ', '6列目(原文)', '7列目(原文)',
  'ソースファイル', '取込日時', '行ハッシュ'
];

HEADERS[SHEETS.LINES] = [
  '年月', '注文番号', '部門', '取引先', '送付先', 'SKU', '商品', '数量', '原価単価', '原価', '数量の確度'
];

HEADERS[SHEETS.SHIPMENT] = [
  '年月', '注文番号', '部門', '取引先', '送付先', '出荷サイズ', '口数', '送料'
];

HEADERS[SHEETS.SEGMENT] = [
  '年月', '部門', '注文数', '商品点数', '原価', '送料', '口数', '原価+送料'
];

HEADERS[SHEETS.PRODUCT] = [
  '年月', '部門', 'SKU', '商品', '数量', '原価単価', '原価'
];

HEADERS[SHEETS.PARTNER] = [
  '年月', '部門', '取引先', '商品点数', '原価', '送料', '合計'
];

HEADERS[SHEETS.ISSUE] = [
  '年月', '種別', '注文番号', '内容'
];

HEADERS[SHEETS.LOG] = [
  '日時', 'ファイル名', '種別', '年月', '読込行数', '追加行数', '重複スキップ', '結果', 'メッセージ'
];

var SS_CACHE_ = null;
var SHEETS_READY_ = false;

function getSpreadsheet_() {
  if (SS_CACHE_) return SS_CACHE_;
  var id = CONFIG.SPREADSHEET_ID;
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('SPREADSHEET_ID が未設定で、バインドされたスプレッドシートもありません。');
  SS_CACHE_ = ss;
  return ss;
}

/** 必要なシートを全部用意する */
function ensureSheets_() {
  var ss = getSpreadsheet_();
  if (SHEETS_READY_) return ss;

  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var header = HEADERS[name];
    var current = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    if (current.join('\u0001') !== header.join('\u0001')) {
      sh.getRange(1, 1, 1, header.length).setValues([header]);
    }
    sh.getRange(1, 1, 1, header.length)
      .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });

  SHEETS_READY_ = true;
  return ss;
}

function getSheet_(name) {
  ensureSheets_();
  return getSpreadsheet_().getSheetByName(name);
}

/** シートの全データ行をオブジェクト配列で返す */
function readRows_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var header = HEADERS[name];
  return sh.getRange(2, 1, last - 1, header.length).getValues().map(function (row, i) {
    var o = { _row: i + 2 };
    header.forEach(function (h, c) { o[h] = row[c]; });
    return o;
  });
}

/** 既存の行ハッシュの集合（重複取込の判定用） */
function existingHashes_(name) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  var set = {};
  if (last < 2) return set;
  var col = HEADERS[name].indexOf('行ハッシュ') + 1;
  if (col === 0) return set;
  sh.getRange(2, col, last - 1, 1).getValues().forEach(function (r) {
    if (r[0]) set[r[0]] = true;
  });
  return set;
}

function appendRows_(name, rows) {
  if (!rows.length) return;
  var sh = getSheet_(name);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, HEADERS[name].length).setValues(rows);
}

/** ヘッダを残して中身を消し、新しい内容を書き込む */
function replaceRows_(name, rows) {
  var sh = getSheet_(name);
  var last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, HEADERS[name].length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, HEADERS[name].length).setValues(rows);
}

function writeLog_(fileName, kind, ym, read, added, skipped, result, message) {
  appendRows_(SHEETS.LOG, [[
    nowStr_(), fileName, kind, ym || '', read, added, skipped, result, message || ''
  ]]);
}

/**
 * 商品マスタを用意する。
 * 既に入っている「原価(税別)」は上書きせず、新しい商品だけを追加します。
 * ここに原価を入れれば Catalog.gs の既定値より優先されます。
 */
function ensureMaster_() {
  var existing = {};
  readRows_(SHEETS.MASTER).forEach(function (r) {
    existing[normalizeText_(r['SKU'])] = true;
  });

  var add = [];
  var seen = {};
  PRODUCT_RULES.forEach(function (p) {
    if (p.type !== 'ITEM' || existing[p.sku] || seen[p.sku]) return;
    seen[p.sku] = true;
    add.push([p.sku, p.name, p.type, p.cost === COST_UNKNOWN ? '' : p.cost,
      p.cost === COST_UNKNOWN ? '原価が未登録です。入力してください' : '']);
  });
  appendRows_(SHEETS.MASTER, add);
}

/** 商品マスタに入力された原価を Catalog.gs のルールへ反映する（シートの値が優先） */
function applyMasterCosts_() {
  var bySku = {};
  readRows_(SHEETS.MASTER).forEach(function (r) {
    var sku = normalizeText_(r['SKU']);
    var raw = r['原価(税別)'];
    if (sku === '' || raw === '' || raw === null) return;
    bySku[sku] = toNumber_(raw);
  });

  PRODUCT_RULES.forEach(function (p) {
    if (bySku[p.sku] !== undefined) p.cost = bySku[p.sku];
  });
  return bySku;
}

// ==========================================================================
// Parser.gs
// ==========================================================================

/** ファイル -> 表（二次元配列） -> 列名を解決した行データ */

var TEXT_EXT  = /\.(csv|tsv|txt)$/i;
var EXCEL_EXT = /\.(xlsx|xls)$/i;

/**
 * ファイルを二次元配列にする。
 * CSV/TSV は文字コードを自動判定（UTF-8 -> 失敗したら Shift_JIS）。
 * Excel は Drive API でスプレッドシートに一時変換して読む。
 */
function fileToTable_(file) {
  var name = file.getName();

  if (EXCEL_EXT.test(name) || file.getMimeType() === MimeType.MICROSOFT_EXCEL) {
    return excelToTable_(file);
  }
  if (file.getMimeType() === MimeType.GOOGLE_SHEETS) {
    return SpreadsheetApp.openById(file.getId()).getSheets()[0].getDataRange().getValues();
  }
  if (!TEXT_EXT.test(name) && file.getMimeType() !== MimeType.CSV && file.getMimeType() !== MimeType.PLAIN_TEXT) {
    throw new Error('対応していないファイル形式です（CSV / TSV / Excel / スプレッドシートのみ）: ' + name);
  }

  var text = blobToText_(file.getBlob());
  var delimiter = /\.tsv$/i.test(name) || (text.indexOf('\t') >= 0 && text.indexOf(',') < 0) ? '\t' : ',';
  return Utilities.parseCsv(text, delimiter);
}

/** UTF-8 で読んで文字化けしていたら Shift_JIS で読み直す */
function blobToText_(blob) {
  var text = blob.getDataAsString('UTF-8');
  if (text.indexOf('�') >= 0) {
    try {
      text = blob.getDataAsString('Shift_JIS');
    } catch (e) {
      // Shift_JIS でも読めなければ UTF-8 のまま進める
    }
  }
  return text.replace(/^﻿/, '');
}

/** Excel を一時的に Google スプレッドシートへ変換して読む（Drive 詳細サービスが必要） */
function excelToTable_(file) {
  var copy = Drive.Files.copy(
    { name: 'tmp_' + file.getName(), mimeType: MimeType.GOOGLE_SHEETS },
    file.getId()
  );
  try {
    return SpreadsheetApp.openById(copy.id).getSheets()[0].getDataRange().getValues();
  } finally {
    try { Drive.Files.remove(copy.id); } catch (e) { /* 消せなくても処理は続ける */ }
  }
}

/**
 * ファイル名から対象年月を取り出す。
 * 「2026年9月」「202609」「2026_9」「2026-09」のほか、年が無い「10月」にも対応します。
 * 年が無い場合は取込時点の年を使い、その月が未来になるときは前年とみなします
 * （1 月に 12 月分を取り込むケース）。
 * @param {string} fileName
 * @param {Date=} now 判定の基準日。省略時は現在
 * @return {?string} 'yyyy-MM'、判定できなければ null
 */
function extractYearMonth_(fileName, now) {
  var s = normalizeText_(fileName);

  var m = s.match(/(20\d{2})\D{0,3}(1[0-2]|0[1-9]|[1-9])(?!\d)/);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2);

  // 「10月」のように月だけのファイル名
  m = s.match(/(1[0-2]|[1-9])\s*月/);
  if (m) {
    var base = now || new Date();
    var month = parseInt(m[1], 10);
    var year = base.getFullYear();
    if (month > base.getMonth() + 1) year -= 1;
    return year + '-' + ('0' + month).slice(-2);
  }
  return null;
}

/** 送料ファイルの「出荷日」から対象年月を決める（いちばん多い年月を採る） */
function yearMonthFromShipDates_(rows) {
  var count = {};
  rows.forEach(function (r) {
    var d = toDate_(r.shipDate);
    if (!d) return;
    var ym = ym_(d);
    count[ym] = (count[ym] || 0) + 1;
  });

  var best = null;
  Object.keys(count).forEach(function (ym) {
    if (!best || count[ym] > count[best]) best = ym;
  });
  return best;
}

/** ヘッダ行を探す（上から 10 行以内で、2 つ以上の非空セルがある最初の行） */
function findHeaderRow_(table) {
  var limit = Math.min(table.length, 10);
  for (var i = 0; i < limit; i++) {
    var filled = table[i].filter(function (c) { return normalizeText_(c) !== ''; });
    if (filled.length >= 2) return i;
  }
  return 0;
}

/** FORMATS からフォーマットを特定する（必須ヘッダが全部そろうものを採用） */
function detectFormat_(headerRow) {
  var headers = headerRow.map(normalizeText_);
  for (var i = 0; i < FORMATS.length; i++) {
    var f = FORMATS[i];
    var ok = f.match.headers.every(function (candidates) {
      return candidates.some(function (c) { return headers.indexOf(normalizeText_(c)) >= 0; });
    });
    if (ok) return f;
  }
  return null;
}

/** 内部項目 -> 列番号 の対応表を作る */
function buildColumnIndex_(format, headerRow) {
  var headers = headerRow.map(normalizeText_);
  var idx = {};
  Object.keys(format.columns).forEach(function (key) {
    var found = -1;
    format.columns[key].some(function (alias) {
      var p = headers.indexOf(normalizeText_(alias));
      if (p >= 0) { found = p; return true; }
      return false;
    });
    if (found >= 0) idx[key] = found;
  });
  return idx;
}

/**
 * ファイルを読んで、列名を解決した行データにする。
 * @return {{kind, formatId, ym, rows, readCount}}
 */
function parseFile_(file) {
  var table = fileToTable_(file);
  if (!table.length) throw new Error('中身が空のファイルです');

  var hRow = findHeaderRow_(table);
  var format = detectFormat_(table[hRow]);
  if (!format) {
    throw new Error('フォーマットを判定できませんでした。Config.gs の FORMATS に列名を追加してください。ヘッダ: '
      + table[hRow].map(normalizeText_).join(' / '));
  }

  var idx = buildColumnIndex_(format, table[hRow]);
  var get = function (row, key) { return idx[key] === undefined ? '' : row[idx[key]]; };

  var rows = [];
  for (var r = hRow + 1; r < table.length; r++) {
    var row = table[r];
    if (!row || row.join('') === '') continue;
    if (normalizeText_(get(row, 'orderNo')) === '') continue;

    if (format.kind === 'ORDER') {
      rows.push({
        orderNo: normalizeText_(get(row, 'orderNo')),
        sku: normalizeText_(get(row, 'sku')),
        productName: normalizeText_(get(row, 'productName')),
        itemCount: get(row, 'itemCount'),
        shipTo: normalizeText_(get(row, 'shipTo')),
        orderer: normalizeText_(get(row, 'orderer')),
        size: normalizeText_(get(row, 'size')),
        col6: get(row, 'packages'),
        col7: get(row, 'amount')
      });
    } else {
      rows.push({
        orderNo: normalizeText_(get(row, 'orderNo')),
        orderer: normalizeText_(get(row, 'orderer')),
        shipTo: normalizeText_(get(row, 'shipTo')),
        size: normalizeText_(get(row, 'size')),
        col6: get(row, 'packages'),
        col7: get(row, 'amount')
      });
      rows[rows.length - 1].shipDate = get(row, 'shipDate');
    }
  }

  // 年月は「送料ファイルの出荷日」>「ファイル名」の順で決める
  var ym = null;
  if (format.kind === 'SHIPPING') ym = yearMonthFromShipDates_(rows);
  if (!ym) ym = extractYearMonth_(file.getName());

  return {
    kind: format.kind,
    formatId: format.id,
    quantityMode: format.quantityMode || 'ORDER',
    ym: ym,
    rows: rows,
    readCount: rows.length
  };
}

// ==========================================================================
// Intake.gs
// ==========================================================================

/** Drive フォルダの監視と、RAW シートへの取込 */

function getIntakeFolder_() {
  var id = CONFIG.INTAKE_FOLDER_ID;
  if (!id) throw new Error('INTAKE_FOLDER_ID が未設定です（スクリプト プロパティに設定してください）');
  return DriveApp.getFolderById(id);
}

/** 指定 ID のフォルダ、無ければ親の下に名前で作る／拾う */
function resolveFolder_(id, parent, name) {
  if (id) return DriveApp.getFolderById(id);
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** 取込フォルダ直下のファイルを、更新日時の古い順で返す */
function listIntakeFiles_() {
  var files = [];
  var it = getIntakeFolder_().getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return a.getLastUpdated() - b.getLastUpdated(); });
  return files.slice(0, CONFIG.MAX_FILES_PER_RUN);
}

/** ファイル 1 件を RAW シートへ取り込む（同じ内容の再取込はスキップ） */
function importFile_(file) {
  var parsed = parseFile_(file);
  var ym = parsed.ym;
  var note = '';
  if (!ym) {
    ym = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyy-MM');
    note = 'ファイル名から年月を読み取れなかったため取込月（' + ym + '）を使いました';
  }

  var sheetName = parsed.kind === 'ORDER' ? SHEETS.RAW_ORDER : SHEETS.RAW_SHIP;
  var known = existingHashes_(sheetName);
  var seq = {};
  var stamp = nowStr_();
  var rows = [];
  var skipped = 0;

  parsed.rows.forEach(function (r) {
    var base = parsed.kind === 'ORDER'
      ? [ym, r.orderNo, r.sku, r.productName, r.itemCount].join('|')
      : [ym, r.orderNo, r.shipTo, r.size, r.col6, r.col7].join('|');

    seq[base] = (seq[base] || 0) + 1;
    var hash = rowHash_([base, seq[base]]);
    if (known[hash]) { skipped++; return; }
    known[hash] = true;

    if (parsed.kind === 'ORDER') {
      rows.push([ym, r.orderNo, r.sku, r.productName, toNumber_(r.itemCount), r.shipTo, r.orderer,
        parsed.quantityMode, file.getName(), stamp, hash]);
    } else {
      rows.push([ym, r.orderNo, r.orderer, r.shipTo, r.size, r.col6, r.col7, file.getName(), stamp, hash]);
    }
  });

  appendRows_(sheetName, rows);

  // 受注明細 CSV に送料まで入っている月がある。入っていれば送料側にも取り込む
  var extraShip = 0;
  if (parsed.kind === 'ORDER') {
    extraShip = importShippingFromOrderRows_(parsed.rows, ym, file.getName(), stamp);
  }

  return {
    kind: parsed.kind === 'ORDER' ? '受注明細' : '送料',
    ym: ym,
    read: parsed.readCount,
    added: rows.length + extraShip,
    skipped: skipped,
    note: note + (extraShip ? ' / 同じファイルから送料 ' + extraShip + ' 件も取り込みました' : '')
  };
}

/**
 * 受注明細のファイルに送料の列が入っている場合、注文ごとに 1 件だけ送料 RAW へ取り込む。
 * （同じ注文の行すべてに同じ送料が繰り返し入っているため、1 件に畳む）
 * @return {number} 追加した件数
 */
function importShippingFromOrderRows_(rows, ym, fileName, stamp) {
  var byOrder = {};
  var order = [];
  rows.forEach(function (r) {
    if (toNumber_(r.col7) <= 0 && toNumber_(r.col6) <= 0) return;   // 送料の記載なし
    if (byOrder[r.orderNo]) return;
    byOrder[r.orderNo] = r;
    order.push(r.orderNo);
  });
  if (!order.length) return 0;

  var known = existingHashes_(SHEETS.RAW_SHIP);
  var out = [];
  order.forEach(function (no) {
    var r = byOrder[no];
    var hash = rowHash_([[ym, no, r.shipTo, r.size, r.col6, r.col7].join('|'), 1]);
    if (known[hash]) return;
    known[hash] = true;
    out.push([ym, no, r.orderer, r.shipTo, r.size, r.col6, r.col7, fileName, stamp, hash]);
  });

  appendRows_(SHEETS.RAW_SHIP, out);
  return out.length;
}

// ==========================================================================
// GmailIntake.gs
// ==========================================================================

/**
 * Gmail に届いた CSV を自動で取り込む（方式 C）。
 *
 * 受注明細・送料の CSV がメールで届くなら、ダウンロードすら不要になります。
 * スクリプト プロパティ GMAIL_QUERY に Gmail の検索条件を入れてください。
 *   例) from:system@example.com has:attachment filename:csv newer_than:90d
 *
 * 取り込んだスレッドには「取込済み」ラベルを付け、二度と処理しません。
 */

var GMAIL_LABEL = '取込済み';

function gmailQuery_() {
  return prop_('GMAIL_QUERY', '');
}

/** 時間主導型トリガーから呼ぶ。Gmail の添付を取込フォルダへ保存する */
function importFromGmail() {
  var query = gmailQuery_();
  if (!query) {
    console.log('GMAIL_QUERY が未設定のため、Gmail 取込はスキップします');
    return { saved: 0 };
  }

  var label = GmailApp.getUserLabelByName(GMAIL_LABEL) || GmailApp.createLabel(GMAIL_LABEL);
  var threads = GmailApp.search(query + ' -label:' + GMAIL_LABEL, 0, 20);
  var intake = getIntakeFolder_();
  var saved = 0;

  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      msg.getAttachments().forEach(function (att) {
        var name = att.getName();
        if (!/\.(csv|tsv|xlsx|xls)$/i.test(name)) return;

        // 同名ファイルがすでに取込フォルダにあるときは日時を付けて区別する
        if (intake.getFilesByName(name).hasNext()) {
          name = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMddHHmmss') + '_' + name;
        }
        intake.createFile(att.copyBlob().setName(name));
        saved++;
      });
    });
    thread.addLabel(label);
  });

  console.log('Gmail から %s 件の添付を取込フォルダへ保存しました', saved);
  if (saved > 0) runImport();
  return { saved: saved };
}

/** Gmail 取込のトリガーを登録する（30 分おき） */
function setupGmailTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importFromGmail') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importFromGmail').timeBased().everyMinutes(30).create();
  return 'Gmail 取込トリガーを登録しました（30 分おき）';
}

// ==========================================================================
// ChatworkIntake.gs
// ==========================================================================

/**
 * ChatWork に届いた CSV を自動で取り込む。
 *
 * 毎月 ChatWork に CSV が上がるなら、誰かが PC にダウンロードする必要がなくなります。
 * GAS が直接 ChatWork から受け取って、そのままスプレッドシートに反映します。
 *
 * 【準備】スクリプト プロパティに次を登録してください。
 *   CHATWORK_TOKEN        ChatWork の API トークン
 *                         （ChatWork 右上のアイコン > サービス連携 > API Token で発行）
 *   CHATWORK_ROOM_ID      CSV が届くチャットのルーム ID
 *                         （そのチャットを開いたときの URL 末尾 #!rid123456789 の数字部分）
 *   CHATWORK_FILE_PATTERN 取り込むファイル名の条件（省略可・既定は CSV/Excel すべて）
 */

var CHATWORK_API = 'https://api.chatwork.com/v2';
var CHATWORK_SEEN_KEY = 'CHATWORK_SEEN_FILE_IDS';

function chatworkConfig_() {
  return {
    token: prop_('CHATWORK_TOKEN', ''),
    roomId: prop_('CHATWORK_ROOM_ID', ''),
    pattern: new RegExp(prop_('CHATWORK_FILE_PATTERN', '\\.(csv|tsv|xlsx|xls)$'), 'i')
  };
}

/** 取込済みの ChatWork ファイル ID（同じファイルを二度取り込まないため） */
function chatworkSeen_() {
  var raw = PropertiesService.getScriptProperties().getProperty(CHATWORK_SEEN_KEY) || '';
  var set = {};
  raw.split(',').forEach(function (id) { if (id) set[id] = true; });
  return set;
}

function saveChatworkSeen_(set) {
  // 増え続けないよう、新しい方から 500 件だけ残す
  var ids = Object.keys(set).slice(-500);
  PropertiesService.getScriptProperties().setProperty(CHATWORK_SEEN_KEY, ids.join(','));
}

function chatworkFetch_(path, token) {
  var res = UrlFetchApp.fetch(CHATWORK_API + path, {
    headers: { 'x-chatworktoken': token },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    throw new Error('ChatWork API エラー (' + code + '): ' + res.getContentText().slice(0, 200));
  }
  return JSON.parse(res.getContentText());
}

/**
 * ChatWork のルームに上がっているファイルを取込フォルダへ保存し、そのまま取込・集計する。
 * 時間主導型トリガーから 1 日 1 回ほど呼ぶ想定です。
 */
function importFromChatwork() {
  var cfg = chatworkConfig_();
  if (!cfg.token || !cfg.roomId) {
    console.log('CHATWORK_TOKEN / CHATWORK_ROOM_ID が未設定のため、ChatWork 取込はスキップします');
    return { saved: 0 };
  }

  var seen = chatworkSeen_();
  var files = chatworkFetch_('/rooms/' + cfg.roomId + '/files', cfg.token);
  var intake = getIntakeFolder_();
  var saved = 0;

  files.forEach(function (f) {
    var id = String(f.file_id);
    if (seen[id]) return;
    if (!cfg.pattern.test(f.filename || '')) return;

    try {
      var detail = chatworkFetch_(
        '/rooms/' + cfg.roomId + '/files/' + id + '?create_download_url=1', cfg.token);
      if (!detail.download_url) throw new Error('ダウンロード URL を取得できませんでした');

      // ダウンロード URL の有効期限は短いので、取得したらすぐ落とす
      var blob = UrlFetchApp.fetch(detail.download_url).getBlob().setName(f.filename);

      var name = f.filename;
      if (intake.getFilesByName(name).hasNext()) {
        name = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyyyMMddHHmmss') + '_' + name;
        blob.setName(name);
      }
      intake.createFile(blob);
      seen[id] = true;
      saved++;
      console.log('ChatWork から取得: %s', name);
    } catch (e) {
      writeLog_(f.filename || ('file_id:' + id), 'ChatWork', '', 0, 0, 0, 'ERROR',
        String(e && e.message ? e.message : e));
    }
  });

  saveChatworkSeen_(seen);
  if (saved > 0) runImport();
  return { saved: saved };
}

/** ChatWork 取込のトリガーを登録する（1 時間おき） */
function setupChatworkTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'importFromChatwork') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('importFromChatwork').timeBased().everyHours(1).create();
  return 'ChatWork 取込トリガーを登録しました（1 時間おき）';
}

/** 設定が正しいか確かめる。ルームに上がっているファイル名を 10 件まで表示します */
function testChatworkConnection() {
  var cfg = chatworkConfig_();
  if (!cfg.token || !cfg.roomId) return 'CHATWORK_TOKEN と CHATWORK_ROOM_ID を設定してください';

  var files = chatworkFetch_('/rooms/' + cfg.roomId + '/files', cfg.token);
  var names = files.slice(0, 10).map(function (f) {
    return f.filename + (cfg.pattern.test(f.filename || '') ? '  ← 取込対象' : '');
  });
  var message = '接続できました。見えているファイル ' + files.length + ' 件:\n' + names.join('\n');
  console.log(message);
  return message;
}

// ==========================================================================
// Build.gs
// ==========================================================================

/** RAW シート -> 集計シート の作り直し */

/**
 * 取り込み済みの RAW データから、部門別・商品別・取引先別の集計を作り直す。
 * 月をまたいで蓄積されるので、年月ごとに分けて計算します。
 */
function rebuildAll() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('他の処理が実行中です');
  try {
    ensureSheets_();
    ensureMaster_();
    applyMasterCosts_();   // 商品マスタに入力された原価を優先する

    var orderRows = readRows_(SHEETS.RAW_ORDER);
    var shipRows = readRows_(SHEETS.RAW_SHIP);

    var months = {};
    var touch = function (ym) {
      if (!months[ym]) months[ym] = { order: [], ship: [], mode: 'ORDER' };
      return months[ym];
    };

    orderRows.forEach(function (r) {
      var ym = normalizeText_(r['年月']);
      if (!ym) return;
      var m = touch(ym);
      m.order.push({
        orderNo: r['注文番号'], sku: r['品番'], productName: r['商品名'],
        itemCount: r['数量'], shipTo: r['送付先名'], orderer: r['注文者名']
      });
      // 明細ごとの数量が入っている月は推定しない（混在していれば明細優先）
      if (normalizeText_(r['数量の種類']) === 'LINE') m.mode = 'LINE';
    });
    shipRows.forEach(function (r) {
      var ym = normalizeText_(r['年月']);
      if (!ym) return;
      touch(ym).ship.push({
        orderNo: r['注文番号'], orderer: r['注文者名'], shipTo: r['送付先名'],
        size: r['出荷サイズ'], col6: r['6列目(原文)'], col7: r['7列目(原文)']
      });
    });

    var out = { lines: [], shipments: [], segments: [], products: [], partners: [], issues: [] };

    Object.keys(months).sort().forEach(function (ym) {
      var m = months[ym];
      var r = aggregate_(m.order, m.ship, m.mode);

      writeMonthlySheet_(ym, r);   // 「令和8年9月」のような月タブを作る／更新する

      r.lines.forEach(function (l) {
        out.lines.push([ym, l.orderNo, l.segment, l.partner, l.shipTo, l.sku, l.productName,
          l.qty, l.unitCost, l.cost, l.fixed]);
      });
      r.shipments.forEach(function (s) {
        out.shipments.push([ym, s.orderNo, s.segment, s.partner, s.shipTo, s.size, s.packages, s.freight]);
      });
      r.segments.forEach(function (s) {
        out.segments.push([ym, s.segment, s.orders, s.qty, s.cost, s.freight, s.packages, s.total]);
      });
      r.products.forEach(function (p) {
        out.products.push([ym, p.segment, p.sku, p.productName, p.qty, p.unitCost, p.unknown ? '' : p.cost]);
      });
      r.partners.forEach(function (p) {
        out.partners.push([ym, p.segment, p.partner, p.qty, p.cost, p.freight, round_(p.cost + p.freight)]);
      });
      r.issues.forEach(function (i) {
        out.issues.push([ym, i.kind, i.orderNo, i.detail]);
      });
    });

    replaceRows_(SHEETS.LINES, out.lines);
    replaceRows_(SHEETS.SHIPMENT, out.shipments);
    replaceRows_(SHEETS.SEGMENT, out.segments);
    replaceRows_(SHEETS.PRODUCT, out.products);
    replaceRows_(SHEETS.PARTNER, out.partners);
    replaceRows_(SHEETS.ISSUE, out.issues);
    formatOutputSheets_(out);

    return {
      months: Object.keys(months).length,
      lines: out.lines.length,
      issues: out.issues.length
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 月ごとのタブ（例「令和8年9月」）を作り直す。
 * 部門を列にした、会計の部門別 PL 総括表と同じ並びの表を書き込みます。
 */
function writeMonthlySheet_(ym, result) {
  var ss = getSpreadsheet_();
  var name = toWareki_(ym);
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.setTabColor('#2563eb');
  }

  var matrix = buildMonthlyMatrix_(ym, result);
  sh.clear();
  sh.getRange(1, 1, matrix.length, matrix[0].length).setValues(matrix);

  var deptCount = DEPARTMENTS.length;
  var headerRow = 4;   // 1:タイトル 2:作成日時 3:空行 4:部門名

  sh.getRange(1, 1).setFontSize(14).setFontWeight('bold');
  sh.getRange(headerRow, 1, 1, deptCount + 2)
    .setFontWeight('bold').setBackground('#1e3a8a').setFontColor('#ffffff')
    .setHorizontalAlignment('center');
  sh.getRange(headerRow + 1, 1, matrix.length - headerRow, deptCount + 2)
    .setNumberFormat('#,##0;[Red](#,##0);"-"');
  sh.getRange(1, 1, matrix.length, 1).setNumberFormat('@');   // 項目名は文字列のまま

  // 見出し行（▼ で始まる行）と合計行を強調する
  matrix.forEach(function (row, i) {
    var label = String(row[0]);
    if (label.indexOf('▼') === 0) {
      sh.getRange(i + 1, 1, 1, deptCount + 2).setFontWeight('bold').setBackground('#dbeafe');
    } else if (label === '原価 計' || label === '原価＋送料' || label === '数量 計') {
      sh.getRange(i + 1, 1, 1, deptCount + 2).setFontWeight('bold').setBackground('#f1f5f9');
    }
  });

  sh.setFrozenRows(headerRow);
  sh.setFrozenColumns(1);
  sh.setColumnWidth(1, 300);
  for (var c = 2; c <= deptCount + 2; c++) sh.setColumnWidth(c, 105);
  return name;
}

/** 金額列に通貨書式をあてる（読みやすさのためだけの処理） */
function formatOutputSheets_(out) {
  var apply = function (name, rows, firstCol, numCols) {
    if (!rows.length) return;
    getSheet_(name).getRange(2, firstCol, rows.length, numCols).setNumberFormat('#,##0');
  };
  apply(SHEETS.SEGMENT, out.segments, 5, 4);    // 原価 / 送料 / 口数 / 原価+送料
  apply(SHEETS.PARTNER, out.partners, 5, 3);    // 原価 / 送料 / 合計
  apply(SHEETS.PRODUCT, out.products, 6, 2);    // 原価単価 / 原価
  apply(SHEETS.LINES, out.lines, 9, 2);         // 原価単価 / 原価
  apply(SHEETS.SHIPMENT, out.shipments, 8, 1);  // 送料
}

/**
 * 税理士さんへ渡す用に、部門別集計シートを PDF にして Drive に保存する。
 * @return {string} 作成した PDF の URL
 */
function exportSegmentPdf(ym) {
  var ss = getSpreadsheet_();
  var sh = (ym && ss.getSheetByName(toWareki_(ym))) || ss.getSheetByName(SHEETS.SEGMENT);
  var url = ss.getUrl().replace(/\/edit.*$/, '')
    + '/export?format=pdf&portrait=false&fitw=true&gid=' + sh.getSheetId();

  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
  var blob = res.getBlob().setName('部門別原価_' + ymd_(new Date()) + '.pdf');

  var parent = getIntakeFolder_().getParents();
  var folder = parent.hasNext() ? resolveFolder_('', parent.next(), '税理士提出') : DriveApp.getRootFolder();
  return folder.createFile(blob).getUrl();
}

// ==========================================================================
// Main.gs
// ==========================================================================

/** エントリーポイント（トリガー・メニュー） */

/**
 * 取込フォルダを巡回して未処理の CSV を取り込み、集計を作り直す。
 * 時間主導型トリガーから 10 分おきに呼ぶ想定です。
 */
function runImport() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    console.log('前回の実行がまだ終わっていないため、今回はスキップします');
    return;
  }

  var result = { ok: 0, ng: 0, added: 0 };
  try {
    ensureSheets_();
    ensureMaster_();

    var intake = getIntakeFolder_();
    var archive = resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
    var errors = resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');

    listIntakeFiles_().forEach(function (file) {
      var name = file.getName();
      try {
        var r = importFile_(file);
        writeLog_(name, r.kind, r.ym, r.read, r.added, r.skipped, 'OK', r.note);
        file.moveTo(resolveFolder_('', archive, r.ym));
        result.ok++;
        result.added += r.added;
      } catch (e) {
        writeLog_(name, '-', '', 0, 0, 0, 'ERROR', String(e && e.message ? e.message : e));
        try { file.moveTo(errors); } catch (e2) { /* 移動できなくても取込は続ける */ }
        result.ng++;
      }
    });
  } finally {
    lock.releaseLock();
  }

  if (result.added > 0) rebuildAll();
  console.log('取込完了: 成功 %s 件 / 失敗 %s 件 / 追加 %s 行', result.ok, result.ng, result.added);
  return result;
}

/** 初回セットアップ：シート作成 + 商品マスタ投入 + 10 分おきのトリガー登録 */
function setup() {
  ensureSheets_();
  ensureMaster_();

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runImport') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runImport').timeBased().everyMinutes(10).create();
  if (gmailQuery_()) setupGmailTrigger();              // GMAIL_QUERY があれば Gmail 取込も登録
  if (chatworkConfig_().token) setupChatworkTrigger();  // ChatWork の設定があれば同じく登録

  var intake = getIntakeFolder_();
  resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, intake, '処理済み');
  resolveFolder_(CONFIG.ERROR_FOLDER_ID, intake, 'エラー');

  return 'セットアップ完了: ' + getSpreadsheet_().getUrl();
}

/** スプレッドシートにメニューを足す */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('部門別原価')
    .addItem('いま取り込む', 'runImport')
    .addItem('Gmail から取り込む', 'importFromGmail')
    .addItem('ChatWork から取り込む', 'importFromChatwork')
    .addItem('集計を作り直す', 'rebuildAll')
    .addItem('部門別集計を PDF 出力', 'exportSegmentPdfFromMenu')
    .addSeparator()
    .addItem('初期セットアップ', 'setup')
    .toUi();
}

function exportSegmentPdfFromMenu() {
  SpreadsheetApp.getUi().alert('PDF を作成しました:\n' + exportSegmentPdf());
}

// ==========================================================================
// WebApp.gs
// ==========================================================================

/**
 * Pattern B 用：PC のスクリプトから直接 CSV を投げ込む受け口。
 *
 * デプロイ > 新しいデプロイ > ウェブアプリ（アクセス: 全員）で公開し、
 * スクリプト プロパティ WEBAPP_TOKEN に十分長いランダム文字列を設定してください。
 *
 *   curl -X POST "$WEBAPP_URL" \
 *     -H 'Content-Type: application/json' \
 *     -d '{"token":"...","filename":"shipment_2026-10.csv","content":"<base64>"}'
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var expected = CONFIG.WEBAPP_TOKEN;

    if (!expected || body.token !== expected) {
      return json_({ ok: false, error: 'unauthorized' });
    }
    if (!body.filename || !body.content) {
      return json_({ ok: false, error: 'filename と content は必須です' });
    }

    var bytes = Utilities.base64Decode(body.content);
    var blob = Utilities.newBlob(bytes, body.mimeType || MimeType.CSV, body.filename);
    var file = getIntakeFolder_().createFile(blob);

    if (body.importNow === false) {
      return json_({ ok: true, fileId: file.getId(), imported: false });
    }

    var r = importFile_(file);
    writeLog_(file.getName(), r.kind, r.ym, r.read, r.added, r.skipped, 'OK', 'Web App 経由 ' + r.note);
    var archive = resolveFolder_(CONFIG.ARCHIVE_FOLDER_ID, getIntakeFolder_(), '処理済み');
    file.moveTo(resolveFolder_('', archive, r.ym));
    if (r.added > 0) rebuildAll();

    return json_({ ok: true, fileId: file.getId(), imported: true, added: r.added, skipped: r.skipped });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
