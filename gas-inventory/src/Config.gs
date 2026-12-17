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
