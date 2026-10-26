/**
 * 商品マスタ（原価）と部門（セグメント）の判定ルール。
 *
 * 原価の出典：スプレッドシート「ショウセイ 原価Viváte H(ビバテ) / Viváte BIJU System」の
 * 「仕入れ価格（税別）」列。金額を変えるときはここだけ直せば全体に反映されます。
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

  // --- Viváte BIJU System（美寿システム 1000ml / 仕入 2,000円） ---
  { re: /ビジュ\s*システム\s*[1１]/, sku: 'BIJU-1', name: 'ビバテ ビジュ システム1', type: 'ITEM', cost: 2000 },
  { re: /ビジュ\s*システム\s*[2２]/, sku: 'BIJU-2', name: 'ビバテ ビジュ システム2', type: 'ITEM', cost: 2000 },
  { re: /ビジュ\s*システム\s*[3３]/, sku: 'BIJU-3', name: 'ビバテ ビジュ システム3', type: 'ITEM', cost: 2000 },
  { re: /ビジュ\s*システム\s*[4４]/, sku: 'BIJU-4', name: 'ビバテ ビジュ システム4', type: 'ITEM', cost: 2000 },

  // --- 自由ヶ丘ライン（700ml）※原価未登録 ---
  { re: /自由ヶ丘.*シャンプー/,     sku: 'JIYU-SP-700', name: '自由ヶ丘シャンプーリフィル 700ml',     type: 'ITEM', cost: COST_UNKNOWN },
  { re: /自由ヶ丘.*トリートメント/, sku: 'JIYU-TM-700', name: '自由ヶ丘トリートメントリフィル 700ml', type: 'ITEM', cost: COST_UNKNOWN },

  // --- 100ml（お試し／サンプル）※300ml より先に判定する ---
  { re: /シャンプー\s*100\s*ml/i,     sku: 'SP-100',  name: 'ビバテ シャンプー 100ml',     type: 'ITEM', cost: 550 },
  { re: /トリートメント\s*100\s*ml/i, sku: 'TM-100',  name: 'ビバテ トリートメント 100ml', type: 'ITEM', cost: 550 },

  // --- 1000ml 詰替用（仕入 2,500円）※300ml より先に判定する ---
  { re: /リディームシャンプー.*詰替|詰替.*リディームシャンプー/, sku: 'SP-1000', name: 'ビバテ リディームシャンプー 詰替用 1000ml',     type: 'ITEM', cost: 2500 },
  { re: /リワードトリートメント.*詰替|詰替.*リワードトリートメント/, sku: 'TM-1000', name: 'ビバテ リワードトリートメント 詰替用 1000ml', type: 'ITEM', cost: 2500 },

  // --- 300ml（仕入 1,500 / 1,560円） ---
  { re: /リディームシャンプー/,     sku: 'SP-300', name: 'ビバテ リディームシャンプー 300ml',     type: 'ITEM', cost: 1500 },
  { re: /リワードトリートメント/,   sku: 'TM-300', name: 'ビバテ リワードトリートメント 300ml',   type: 'ITEM', cost: 1560 },

  // --- ビジュケアミルク（アウトバス 100ml / 仕入 900円） ---
  { re: /ビジュケア\s*ミルク|BIJU\s*CARE\s*MILK/i, sku: 'MILK-100', name: 'ビバテ ビジュケアミルク 100ml', type: 'ITEM', cost: 900 },

  // --- 他社・仕入商品 ※原価未登録 ---
  { re: /スカルプブラシ|シャンプーソムリエ/, sku: 'BRUSH',     name: 'シャンプーソムリエ スカルプブラシ', type: 'ITEM', cost: COST_UNKNOWN },
  { re: /ハリトス|HARITHOTH/i,               sku: 'HARITHOTH', name: 'ハリトス ファンデーション',         type: 'ITEM', cost: COST_UNKNOWN }
];

/** 商品名から商品マスタの 1 件を引く。該当なしは null */
function matchProduct_(rawName) {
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

var SEGMENT = {
  EC:     'Vivate EC（BtoC）',
  BIJU:   'カラープラス（美寿/BIJU・BtoB）',
  SALON:  'サロン発注',
  UNKNOWN: '要確認'
};

/** 注文番号に含まれる取引先名 → サロン名 */
var SALON_RULES = [
  { re: /keep|キープ/i,   name: 'KEEP HAIR DESIGN' },
  { re: /three|スリー/i,  name: 'THREE by KEEP' },
  { re: /sense|センス/i,  name: 'SENSE beauty salon' }
];

/**
 * 注文番号（＋送付先名）から部門を判定する。
 * @return {{segment: string, partner: string, note: string}}
 */
function classifyOrder_(orderNo, shipTo) {
  var no = normalizeText_(orderNo);
  var to = normalizeText_(shipTo);

  // サロン発注：注文番号に店舗名が入っている
  for (var i = 0; i < SALON_RULES.length; i++) {
    if (SALON_RULES[i].re.test(no)) {
      return { segment: SEGMENT.SALON, partner: SALON_RULES[i].name, note: '' };
    }
  }

  if (/^\d{4}$/.test(no)) {
    return { segment: SEGMENT.EC, partner: to, note: '' };
  }

  if (/^\d{5}$/.test(no)) {
    // 5 桁はカラープラス。送付先が店舗名でなければ要確認として印をつける
    var note = /カラープラス/.test(to) ? '' : '5桁だが送付先が「カラープラス」ではありません';
    return { segment: SEGMENT.BIJU, partner: to, note: note };
  }

  // 数字でない注文番号＝店舗名が入った発注。既知のサロン名に当たらないものもここ
  if (no !== '' && !/^\d+$/.test(no)) {
    return { segment: SEGMENT.SALON, partner: to || no, note: '未登録のサロン名です（部門の割り当てを確認してください）' };
  }

  return { segment: SEGMENT.UNKNOWN, partner: to, note: '注文番号の形式から部門を判定できません' };
}
