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
