/**
 * GAS を使わずにロジックだけを検証するテスト。
 *   node test/run_tests.js
 */
'use strict';

const env = require('../tools/gas-env');
env.installStubs();
env.loadSources(['Config.gs', 'Utils.gs', 'Catalog.gs', 'Aggregate.gs', 'Parser.gs']);

let pass = 0, fail = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       expected ${e}\n       actual   ${a}`); }
}
function section(name) { console.log(`\n# ${name}`); }

// ---------------------------------------------------------------- 1. 正規化
section('値の正規化');
check('全角を半角に', normalizeText_('ＡＢＣ　１２３'), 'ABC 123');
check('¥とカンマ付き金額', toNumber_('¥1,234'), 1234);
check('カッコはマイナス', toNumber_('(500)'), -500);
check('空欄は0', toNumber_(''), 0);

section('ファイル名からの年月');
check('2026年9月', extractYearMonth_('2026年9月_出荷一覧.csv'), '2026-09');
check('202609', extractYearMonth_('202609_送料.csv'), '2026-09');
check('2026_9', extractYearMonth_('2026_9_受注明細.csv'), '2026-09');
check('2026-12', extractYearMonth_('2026-12_data.csv'), '2026-12');
check('年月なしは null', extractYearMonth_('注文一覧.csv'), null);

// ------------------------------------------------------------- 2. 商品マスタ
section('商品名の判定');
const sku = (n) => { const p = matchProduct_(n); return p ? p.sku : null; };
const type = (n) => { const p = matchProduct_(n); return p ? p.type : null; };

check('ビジュ システム1', sku('ビバテ ビジュ システム1'), 'BIJU-1');
check('ビジュ システム4', sku('ビバテ ビジュ システム4'), 'BIJU-4');
check('1000ml 詰替シャンプー', sku('ビバテ リディームシャンプー 詰替用'), 'SP-1000');
check('1000ml 詰替トリートメント', sku('ビバテ リワードトリートメント 詰替用'), 'TM-1000');
check('300ml シャンプー', sku('  Vivte Hビバテ　リディームシャンプー '), 'SP-300');
check('300ml トリートメント', sku('  Vivte H　リワードトリートメント'), 'TM-300');
check('ビジュケアミルク', sku('ビバテビジュケア ミルク'), 'MILK-100');
check('英語表記のミルク', sku('Vivte BIJU CARE MILK｜ビバテビジュケア ミルク'), 'MILK-100');
check('サンプル100ml SP', sku('サンプル　ビバテ シャンプー100ml'), 'SP-100');
check('サンプル100ml TM', sku('サンプル　ビバテ トリートメント100ml'), 'TM-100');
check('お試し単品100ml', sku('お試しサイズ｜Vivte H(ビバテ) リディームシャンプー100ml'), 'SP-100');
check('スカルプブラシ', sku('シャンプーソムリエ スカルプブラシ　7,480円→税込 6,800円'), 'BRUSH');
check('自由ヶ丘シャンプー', sku('自由ヶ丘シャンプーリフィル（700ml）「顔まで洗える」'), 'JIYU-SP-700');

check('セット親行は BUNDLE', type('Vivte H(ビバテ）シャンプー＆トリートメント1000mlセット【詰替用】10%OFF／送料無料'), 'BUNDLE');
check('100mlセット親行も BUNDLE', type('【10%OFF】お試しサイズ｜Vivte H(ビバテ) シャンプー・トリートメント100mlセット'), 'BUNDLE');
check('コルセットは商品（セット扱いにしない）', sku('HARITHOTH（ハリトス）コルセットファンデーション'), 'HARITHOTH');
check('パンフレットは PROMO', type('ビジュケアミルクパンフレット「ビジュ」×「美寿」'), 'PROMO');
check('ブラシのパンフレットも PROMO', type('シャンプーソムリエブラシパンフレット'), 'PROMO');
check('未知の商品は null', matchProduct_('謎の新商品'), null);

// ---------------------------------------------------------------- 3. 部門判定
section('部門判定');
check('4桁は EC', classifyOrder_('1632', '山田 太郎').segment, SEGMENT.EC);
check('5桁はカラープラス', classifyOrder_('16647', 'カラープラス東住吉店').segment, SEGMENT.BIJU);
check('5桁でも送付先が店舗名でなければ印をつける',
  classifyOrder_('11111', '木田昌吾').note !== '', true);
check('keep はサロン', classifyOrder_('keep20260924', 'Keep HAIR DESIGN').partner, 'KEEP HAIR DESIGN');
check('three はサロン', classifyOrder_('three-20', 'THREE by KEEP').partner, 'THREE by KEEP');
check('sense はサロン', classifyOrder_('sense20260906', 'SENSE beauty salon').partner, 'SENSE beauty salon');
check('未登録サロンもサロン部門に入れて印をつける',
  classifyOrder_('koujitsu', '株式会社koujitsu').segment, SEGMENT.SALON);
check('未登録サロンには注意書きがつく',
  classifyOrder_('koujitsu', '株式会社koujitsu').note !== '', true);

// ------------------------------------------------------- 4. 送料の列入れ替わり
section('送料 CSV の列ズレ補正');
check('ヘッダ通り（1口 720円）', normalizeShippingPair_(1, 720), { packages: 1, amount: 720 });
check('入れ替わり（870円 1口）', normalizeShippingPair_(870, 1), { packages: 1, amount: 870, swapped: true });
check('複数口（2740円 3口）', normalizeShippingPair_(2740, 3), { packages: 3, amount: 2740, swapped: true });

// ------------------------------------------------------------- 5. 数量の推定
section('数量の推定');
// セット商品：親行 + 構成品 2 行、合計 2 点 -> 各 1 個
const setOrder = buildOrderLines_([
  { orderNo: '1632', productName: 'Vivte H(ビバテ）シャンプー＆トリートメント1000mlセット【詰替用】10%OFF／送料無料', itemCount: 2, shipTo: 'Aiko Macdonald' },
  { orderNo: '1632', productName: 'ビバテ リディームシャンプー 詰替用', itemCount: 2, shipTo: 'Aiko Macdonald' },
  { orderNo: '1632', productName: 'ビバテ リワードトリートメント 詰替用', itemCount: 2, shipTo: 'Aiko Macdonald' }
]);
check('セット親行は数量に数えない', setOrder.lines.length, 2);
check('構成品はそれぞれ1個', setOrder.lines.map((l) => l.qty), [1, 1]);
check('原価は 2,500 円ずつ', setOrder.lines.map((l) => l.cost), [2500, 2500]);
check('数量は確定扱い', setOrder.lines[0].fixed, '確定');

// 単品を複数：1 行で 5 点 -> 5 個
const single = buildOrderLines_([
  { orderNo: '16647', productName: 'ビバテ ビジュ システム1', itemCount: 5, shipTo: 'カラープラス東住吉店' }
]);
check('1行だけなら合計点数がそのまま数量', single.lines[0].qty, 5);
check('原価は 2,000 x 5', single.lines[0].cost, 10000);

// 割り切れる BtoB：18 点 ÷ 商品 3 種類 -> 各 6 個
const divisible = buildOrderLines_([
  { orderNo: 'koujitsu', productName: 'ビバテシャンプー、トリートメント、ビジュケアミルク三セット', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: '  Vivte Hビバテ　リディームシャンプー ', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: 'ビバテビジュケア ミルク', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: '  Vivte H　リワードトリートメント', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: 'パンフレット', itemCount: 18, shipTo: '株式会社koujitsu' }
]);
check('販促物を除いた3商品に等分', divisible.lines.map((l) => l.qty), [6, 6, 6]);
check('原価合計', divisible.lines.reduce((s, l) => s + l.cost, 0), 6 * 1500 + 6 * 900 + 6 * 1560);

// 割り切れない：16 点 ÷ 商品 3 種類 -> 要確認
const indivisible = buildOrderLines_([
  { orderNo: 'senseX', productName: 'ビバテ ビジュ システム1', itemCount: 16, shipTo: 'SENSE' },
  { orderNo: 'senseX', productName: 'ビバテ ビジュ システム2', itemCount: 16, shipTo: 'SENSE' },
  { orderNo: 'senseX', productName: 'ハリトスファンデーション', itemCount: 16, shipTo: 'SENSE' }
]);
check('割り切れない注文は要確認になる', indivisible.lines[0].fixed, '要確認');
check('要確認の理由が残る',
  indivisible.issues.some((i) => i.kind === '数量推定不可'), true);
check('原価未登録も記録される',
  indivisible.issues.some((i) => i.kind === '原価未登録'), true);

// 同じ注文に同じ商品が 2 行
const dup = buildOrderLines_([
  { orderNo: '1649', productName: 'Vivte BIJU CARE MILK｜ビバテビジュケア ミルク', itemCount: 2, shipTo: 'A' },
  { orderNo: '1649', productName: 'ビバテビジュケア ミルク', itemCount: 2, shipTo: 'A' }
]);
check('同じ商品はまとめる', dup.lines.length, 1);
check('数量は合算', dup.lines[0].qty, 2);

// -------------------------------------------------------------- 6. 全体集計
section('部門別の集計');
const result = aggregate_(
  [
    { orderNo: '1632', productName: 'ビバテ リディームシャンプー 詰替用', itemCount: 2, shipTo: '個人 A' },
    { orderNo: '1632', productName: 'ビバテ リワードトリートメント 詰替用', itemCount: 2, shipTo: '個人 A' },
    { orderNo: '16647', productName: 'ビバテ ビジュ システム1', itemCount: 5, shipTo: 'カラープラス東住吉店' },
    { orderNo: 'keep20260907', productName: 'ビバテ リワードトリートメント 詰替用', itemCount: 10, shipTo: 'Keep HAIR DESIGN' },
    { orderNo: 'keep20260907', productName: 'ビバテ リディームシャンプー 詰替用', itemCount: 10, shipTo: 'Keep HAIR DESIGN' }
  ],
  [
    { orderNo: '1632', orderer: '個人 A', shipTo: '個人 A', size: '060', col6: 1, col7: 670 },
    { orderNo: '16647', orderer: '', shipTo: 'カラープラス東住吉店', size: '080', col6: 1, col7: 720 },
    { orderNo: 'keep20260907', orderer: 'Keep', shipTo: 'Keep HAIR DESIGN', size: '100', col6: 770, col7: 1 }
  ]
);
const bySeg = {};
result.segments.forEach((s) => { bySeg[s.segment] = s; });

check('EC の原価', bySeg[SEGMENT.EC].cost, 5000);
check('EC の送料', bySeg[SEGMENT.EC].freight, 670);
check('カラープラスの原価', bySeg[SEGMENT.BIJU].cost, 10000);
check('カラープラスの送料', bySeg[SEGMENT.BIJU].freight, 720);
check('サロンの数量（10点を2商品で等分）', bySeg[SEGMENT.SALON].qty, 10);
check('サロンの原価', bySeg[SEGMENT.SALON].cost, 5 * 2500 + 5 * 2500);
check('サロンの送料は入れ替わりを補正して 770', bySeg[SEGMENT.SALON].freight, 770);
check('部門 × 商品の件数（EC2 + カラープラス1 + サロン2）', result.products.length, 5);
check('突合エラーは無し',
  result.issues.filter((i) => i.kind === '送料なし' || i.kind === '明細なし').length, 0);

// 突合エラーが出ること
const mismatch = aggregate_(
  [{ orderNo: '9999', productName: 'ビバテ ビジュ システム1', itemCount: 1, shipTo: 'X' }],
  [{ orderNo: '8888', orderer: '', shipTo: 'Y', size: '080', col6: 1, col7: 720 }]
);
check('明細にあって送料に無い', mismatch.issues.some((i) => i.kind === '送料なし' && i.orderNo === '9999'), true);
check('送料にあって明細に無い', mismatch.issues.some((i) => i.kind === '明細なし' && i.orderNo === '8888'), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
