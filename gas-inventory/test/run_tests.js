/**
 * GAS を使わずにロジックだけを検証するテスト。
 *   node test/run_tests.js
 */
'use strict';

const env = require('../tools/gas-env');
env.installStubs();
env.loadSources(['Config.gs', 'Utils.gs', 'Catalog.gs', 'Aggregate.gs', 'Matrix.gs', 'Parser.gs']);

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
check('自由ヶ丘シャンプー（サイズ指定なし→700ml）', sku('自由ヶ丘シャンプーリフィル（700ml）「顔まで洗える」'), 'JIYU-SP-700');
check('自由が丘シャンプー 250ml', sku('自由が丘シャンプー２５０ml'), 'JIYU-SP-250');
check('自由が丘トリートメント 250ml', sku('自由が丘トリートメント２５０ml'), 'JIYU-TM-250');
check('自由が丘トリートメントプラス', sku('自由が丘トリートメントプラス'), 'JIYU-TMP-280');
check('自由が丘トリートメント 700ml リフィル', sku('自由が丘トリートメント 700ml 　リフィル'), 'JIYU-TM-700');
check('ビジュシステムの有償サンプルは 550 円の別 SKU',
  sku('サンプル　ビバテ ビジュ システム2'), 'BIJU-SAMPLE');
check('有償サンプルの原価', matchProduct_('サンプル　ビバテ ビジュ システム2').cost, 550);
check('自由が丘3点セットは親行',
  type('【自由が丘シャンプー250ml】＋【自由が丘トリートメント250ml】＋【自由が丘トリートメントプラス280g】セット販売'), 'BUNDLE');

check('セット親行は BUNDLE', type('Vivte H(ビバテ）シャンプー＆トリートメント1000mlセット【詰替用】10%OFF／送料無料'), 'BUNDLE');
check('100mlセット親行も BUNDLE', type('【10%OFF】お試しサイズ｜Vivte H(ビバテ) シャンプー・トリートメント100mlセット'), 'BUNDLE');
check('コルセットは商品（セット扱いにしない）', sku('HARITHOTH（ハリトス）コルセットファンデーション'), 'HARITHOTH');
check('パンフレットは PROMO', type('ビジュケアミルクパンフレット「ビジュ」×「美寿」'), 'PROMO');
check('ブラシのパンフレットも PROMO', type('シャンプーソムリエブラシパンフレット'), 'PROMO');
check('未知の商品は null', matchProduct_('謎の新商品'), null);

// ---------------------------------------------------------------- 3. 部門判定
section('部門判定');
check('4桁は 004Vivate', classifyOrder_('1632', '山田 太郎').dept, DEPT.VIVATE);
check('5桁は 008BIJU', classifyOrder_('16647', 'カラープラス東住吉店').dept, DEPT.BIJU);
check('旗の台も 008BIJU（自社店舗宛も卸に含める）',
  classifyOrder_('16871', 'カラープラス旗の台店').dept, DEPT.BIJU);
check('高田も 008BIJU', classifyOrder_('16879', 'カラープラスそよら横浜高田店').dept, DEPT.BIJU);
check('5桁でも送付先が店舗名でなければ印をつける',
  classifyOrder_('11111', '木田昌吾').note !== '', true);
check('keep は 001KEEP', classifyOrder_('keep20260924', 'Keep HAIR DESIGN').dept, DEPT.KEEP);
check('three は 002THREE', classifyOrder_('three-20', 'THREE by KEEP').dept, DEPT.THREE);
check('sense は 003SENSE', classifyOrder_('sense20260906', 'SENSE beauty salon').dept, DEPT.SENSE);
check('koujitsu は 004Vivate', classifyOrder_('koujitsu', '株式会社koujitsu').dept, DEPT.VIVATE);
check('LOUNGE は 008BIJU',
  classifyOrder_('LOUNGE Hair&Grooming', 'LOUNGE Hair&Grooming つつじヶ丘店').dept, DEPT.BIJU);
check('未登録の取引先は 000共通', classifyOrder_('謎の商店', '謎の商店').dept, DEPT.COMMON);
check('送付先が個人でも注文者名が SENSE なら 003SENSE',
  classifyOrder_('20268141345', '一戸 和巳', 'SENSE   beauty salon').dept, DEPT.SENSE);
check('注文番号が数字の羅列でも送付先で判定できる',
  classifyOrder_('wwwww1', 'THREE by KEEP').dept, DEPT.THREE);
check('000共通に入れたら注意書きがつく', classifyOrder_('謎の商店', '謎の商店').note !== '', true);
check('判定できなければ 000共通', classifyOrder_('', '').dept, DEPT.COMMON);

section('年月の和暦表記');
check('2026-09 は令和8年9月', toWareki_('2026-09'), '令和8年9月');
check('2019-05 は令和元年5月', toWareki_('2019-05'), '令和元年5月');
check('2027-01 は令和9年1月', toWareki_('2027-01'), '令和9年1月');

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
check('原価は 2,480 x 5', single.lines[0].cost, 12400);

// 割り切れる BtoB：18 点 ÷ 商品 3 種類 -> 各 6 個
const divisible = buildOrderLines_([
  { orderNo: 'koujitsu', productName: 'ビバテシャンプー、トリートメント、ビジュケアミルク三セット', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: '  Vivte Hビバテ　リディームシャンプー ', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: 'ビバテビジュケア ミルク', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: '  Vivte H　リワードトリートメント', itemCount: 18, shipTo: '株式会社koujitsu' },
  { orderNo: 'koujitsu', productName: 'パンフレット', itemCount: 18, shipTo: '株式会社koujitsu' }
]);
check('販促物を除いた3商品に等分', divisible.lines.map((l) => l.qty), [6, 6, 6]);
check('原価合計', divisible.lines.reduce((s, l) => s + l.cost, 0), 6 * 1570 + 6 * 980 + 6 * 1630);

// 割り切れない：16 点 ÷ 商品 3 種類 -> 要確認
const indivisible = buildOrderLines_([
  { orderNo: 'senseX', productName: 'ビバテ ビジュ システム1', itemCount: 16, shipTo: 'SENSE' },
  { orderNo: 'senseX', productName: 'ビバテ ビジュ システム2', itemCount: 16, shipTo: 'SENSE' },
  { orderNo: 'senseX', productName: 'ハリトスファンデーション', itemCount: 16, shipTo: 'SENSE' }
]);
check('割り切れない注文は要確認になる', indivisible.lines[0].fixed, '要確認');
check('要確認の理由が残る',
  indivisible.issues.some((i) => i.kind === '数量推定不可'), true);
check('原価はすべて登録済み（未登録は出ない）',
  indivisible.issues.some((i) => i.kind === '原価未登録'), false);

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

check('004Vivate の原価', bySeg[DEPT.VIVATE].cost, 5000);
check('004Vivate の送料', bySeg[DEPT.VIVATE].freight, 670);
check('008BIJU の原価', bySeg[DEPT.BIJU].cost, 2480 * 5);
check('008BIJU の送料', bySeg[DEPT.BIJU].freight, 720);
check('001KEEP の数量（10点を2商品で等分）', bySeg[DEPT.KEEP].qty, 10);
check('001KEEP の原価', bySeg[DEPT.KEEP].cost, 5 * 2500 + 5 * 2500);
check('001KEEP の送料は入れ替わりを補正して 770', bySeg[DEPT.KEEP].freight, 770);
check('部門 × 商品の件数（Vivate2 + BIJU1 + KEEP2）', result.products.length, 5);
check('突合エラーは無し',
  result.issues.filter((i) => i.kind === '送料なし' || i.kind === '明細なし').length, 0);

// 突合エラーが出ること
const mismatch = aggregate_(
  [{ orderNo: '9999', productName: 'ビバテ ビジュ システム1', itemCount: 1, shipTo: 'X' }],
  [{ orderNo: '8888', orderer: '', shipTo: 'Y', size: '080', col6: 1, col7: 720 }]
);
check('明細にあって送料に無い', mismatch.issues.some((i) => i.kind === '送料なし' && i.orderNo === '9999'), true);
check('送料にあって明細に無い', mismatch.issues.some((i) => i.kind === '明細なし' && i.orderNo === '8888'), true);

section('品番（明細）による商品判定');
check('品番が最優先される', matchProduct_('まったく違う名前', 'BIJU1000ml-2').sku, 'BIJU-2');
check('大文字小文字は無視する', matchProduct_('', 'biju1000ml-3').sku, 'BIJU-3');
check('セット商品の品番は親行', matchProduct_('', 'set_vivate100ml-travel_size').type, 'BUNDLE');
check('パンフレットの品番は販促物', matchProduct_('', 'milk-pamphlet').type, 'PROMO');
check('自由が丘700mlの品番', matchProduct_('', 'A_010').sku, 'JIYU-SP-700');
check('未登録の品番なら商品名で判定', matchProduct_('ビバテ ビジュ システム1', 'unknown-code').sku, 'BIJU-1');

section('明細ごとの数量（LINE モード）');
const lineOrder = buildOrderLines_([
  { orderNo: 'sense20260930', sku: 'BIJU1000ml-1', productName: 'ビバテ ビジュ システム1', itemCount: 5, shipTo: 'SENSE   beauty salon' },
  { orderNo: 'sense20260930', sku: 'BIJU1000ml-2', productName: 'ビバテ ビジュ システム2', itemCount: 1, shipTo: 'SENSE   beauty salon' },
  { orderNo: 'sense20260930', sku: 'set_vivate_sp_tm_1000ml_bigsize', productName: 'セット', itemCount: 4, shipTo: 'SENSE   beauty salon' },
  { orderNo: 'sense20260930', sku: 'vivate-sh1000ml', productName: 'ビバテ リディームシャンプー 詰替用', itemCount: 4, shipTo: 'SENSE   beauty salon' },
  { orderNo: 'sense20260930', sku: 'vivate-tr1000ml', productName: 'ビバテ リワードトリートメント 詰替用', itemCount: 4, shipTo: 'SENSE   beauty salon' }
], 'LINE');
check('明細の数量をそのまま使う', lineOrder.lines.map((l) => l.qty), [5, 1, 4, 4]);
check('すべて確定扱い', lineOrder.lines.every((l) => l.fixed === '確定'), true);
check('セット親行は数量に数えない', lineOrder.lines.length, 4);
check('推定不可は出ない', lineOrder.issues.some((i) => i.kind === '数量推定不可'), false);
check('原価は数量どおり', lineOrder.lines[0].cost, 5 * 2480);

section('販売チャネルの割り当て');
check('influencer は 004Vivate', classifyOrder_('influencer-1', '個人 A').dept, DEPT.VIVATE);
check('influencer は確定なので印をつけない', classifyOrder_('influencer-1', '個人 A').note, '');
check('sample は 004Vivate', classifyOrder_('Vivte　sample1', '個人 B').dept, DEPT.VIVATE);
check('sample も確定なので印をつけない', classifyOrder_('Vivte　sample1', '個人 B').note, '');
check('8桁は 004Vivate', classifyOrder_('10001980', '個人 C').dept, DEPT.VIVATE);
check('8桁も確定なので印をつけない', classifyOrder_('10001980', '個人 C').note, '');
check('vivate-1 は 004Vivate', classifyOrder_('vivate-1', '個人 F').dept, DEPT.VIVATE);
check('Vivate-3 も 004Vivate（大文字小文字を無視）', classifyOrder_('Vivate-3', '個人 G').dept, DEPT.VIVATE);
check('vivate-sh のような品番は注文番号として扱わない',
  classifyOrder_('vivate-sh', '個人 H').dept, DEPT.COMMON);
check('8桁でも自由が丘だけなら 009',
  buildOrderLines_([{ orderNo: '10001977', sku: 'A_010', productName: '自由が丘シャンプー 700ml リフィル', itemCount: 1, shipTo: '個人 E' }], 'LINE').lines[0].segment,
  DEPT.JIYU);
check('4桁は印がつかない', classifyOrder_('1660', '個人 D').note, '');

section('年月の判定');
check('年が無い「10月」は基準日の年', extractYearMonth_('10月_受注明細.csv', new Date(2026, 10, 13)), '2026-10');
check('基準日より先の月は前年', extractYearMonth_('12月_受注明細.csv', new Date(2027, 0, 5)), '2026-12');
check('出荷日から年月を決める',
  yearMonthFromShipDates_([{ shipDate: '2026/10/26' }, { shipDate: '2026/10/1' }, { shipDate: '2026/11/2' }]),
  '2026-10');

section('自由が丘シリーズは独立部門');
const jiyuOnly = buildOrderLines_([
  { orderNo: '10001974', productName: '【自由が丘シャンプー250ml】＋【自由が丘トリートメント250ml】＋【自由が丘トリートメントプラス280g】セット販売', itemCount: 3, shipTo: '個人 A' },
  { orderNo: '10001974', productName: '自由が丘シャンプー２５０ml', itemCount: 3, shipTo: '個人 A' },
  { orderNo: '10001974', productName: '自由が丘トリートメント２５０ml', itemCount: 3, shipTo: '個人 A' },
  { orderNo: '10001974', productName: '自由が丘トリートメントプラス', itemCount: 3, shipTo: '個人 A' }
]);
check('自由が丘だけの注文は 009自由が丘', jiyuOnly.lines[0].segment, DEPT.JIYU);
check('4桁のEC注文でも自由が丘だけなら 009',
  buildOrderLines_([{ orderNo: '1634', productName: '自由ヶ丘シャンプーリフィル（700ml）', itemCount: 1, shipTo: '個人 B' }]).lines[0].segment,
  DEPT.JIYU);

const mixed = buildOrderLines_([
  { orderNo: '1700', productName: '自由が丘シャンプー２５０ml', itemCount: 2, shipTo: '個人 C' },
  { orderNo: '1700', productName: 'ビバテ ビジュケア ミルク', itemCount: 2, shipTo: '個人 C' }
]);
check('混在する注文は元の部門のまま', mixed.lines[0].segment, DEPT.VIVATE);
check('混在は要確認に残る', mixed.issues.some((i) => i.kind === '部門判定'), true);

// ------------------------------------------------------- 7. 月次マトリクス
section('月次マトリクス');
const matrix = buildMonthlyMatrix_('2026-09', result);
check('タイトルに和暦が入る', String(matrix[0][0]), '令和8年9月　部門別 原価・送料');
check('見出し行は部門コード', matrix[3].slice(1, DEPARTMENTS.length + 1), DEPARTMENTS);
check('見出し行の最後は 計', matrix[3][DEPARTMENTS.length + 1], '計');
check('すべての行の列数がそろう',
  matrix.every((r) => r.length === DEPARTMENTS.length + 2), true);

const findRow = (label) => matrix.find((r) => String(r[0]) === label);
const total = (label) => findRow(label)[DEPARTMENTS.length + 1];
check('原価 計 の合計', total('原価 計'), 5000 + 2480 * 5 + 25000);
check('送料 の合計', total('送料'), 670 + 720 + 770);
check('原価＋送料 の合計', total('原価＋送料'), 5000 + 2480 * 5 + 25000 + 670 + 720 + 770);
check('注文件数の合計', total('注文件数'), 3);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
