/**
 * 設定ファイル
 *
 * スクリプトプロパティ（ファイル > プロジェクトの設定 > スクリプト プロパティ）に
 * 同名のキーを登録すると、そちらが優先されます。ID やトークンはそちらを推奨。
 */

function prop_(key, fallback) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  return (v === null || v === '') ? fallback : v;
}

var CONFIG = {
  /** 出力先スプレッドシート。空ならこのスクリプトを紐付けたスプレッドシートを使う */
  get SPREADSHEET_ID() { return prop_('SPREADSHEET_ID', ''); },

  /** 取込元フォルダ（PC から同期 / アップロードされるフォルダ） */
  get INTAKE_FOLDER_ID() { return prop_('INTAKE_FOLDER_ID', ''); },

  /** 取込に成功したファイルの退避先。空なら INTAKE 配下に「処理済み」を自動作成 */
  get ARCHIVE_FOLDER_ID() { return prop_('ARCHIVE_FOLDER_ID', ''); },

  /** 取込に失敗したファイルの退避先。空なら INTAKE 配下に「エラー」を自動作成 */
  get ERROR_FOLDER_ID() { return prop_('ERROR_FOLDER_ID', ''); },

  /**
   * 原価の計算方法
   *   MOVING_AVERAGE : 移動平均法（入荷のたびに平均原価を更新。実態に一番近い）
   *   LAST_PURCHASE  : 最終仕入原価法（届出をしていない場合の法定評価方法）
   *   PERIOD_AVERAGE : 総平均法（対象期間の仕入を一括平均）
   */
  get COSTING_METHOD() { return prop_('COSTING_METHOD', 'MOVING_AVERAGE'); },

  /** 仕入にかかった送料・関税等を原価（取得価額）に含めるか */
  get INCLUDE_INBOUND_FREIGHT() { return prop_('INCLUDE_INBOUND_FREIGHT', 'true') === 'true'; },

  /** 総平均法で使う期（会計期首の月。1 なら 1月〜12月） */
  get FISCAL_START_MONTH() { return parseInt(prop_('FISCAL_START_MONTH', '1'), 10); },

  /** Web App 経由でアップロードする場合の共有シークレット（Pattern B） */
  get WEBAPP_TOKEN() { return prop_('WEBAPP_TOKEN', ''); },

  /** 1 回の実行で処理する最大ファイル数（実行時間 6 分の上限対策） */
  get MAX_FILES_PER_RUN() { return parseInt(prop_('MAX_FILES_PER_RUN', '20'), 10); },

  TIMEZONE: 'Asia/Tokyo'
};

/** シート名 */
var SHEETS = {
  MASTER:   '商品マスタ',
  PURCHASE: '仕入明細',
  SHIPMENT: '出荷明細',
  STOCK:    '在庫',
  MONTHLY:  '月次集計',
  LOG:      '取込ログ'
};

/**
 * 取込フォーマット定義。
 *
 * 新しい CSV を取り込みたくなったら、ここに 1 ブロック足すだけで対応できます。
 * - kind    : PURCHASE（仕入・入荷） / SHIPMENT（出荷・売上）
 * - match   : 判定条件。headers（必須ヘッダ）を優先し、無ければ filename（ファイル名の正規表現）
 * - columns : 内部項目 -> CSV のヘッダ名候補（別名をいくつ並べても可。上から順に探す）
 * - const   : CSV に列が無い項目を固定値で埋めたいとき
 */
var FORMATS = [
  {
    id: 'purchase_generic',
    kind: 'PURCHASE',
    match: {
      headers: [['仕入日', '入荷日', '発注日', '納品日', '日付']],
      filename: /仕入|入荷|purchase|inbound|invoice/i
    },
    columns: {
      date:      ['仕入日', '入荷日', '発注日', '納品日', '日付'],
      slipNo:    ['伝票番号', '発注番号', '注文番号', 'PO番号', 'No'],
      sku:       ['SKU', '商品コード', '品番', 'JAN', '商品ID'],
      name:      ['商品名', '品名', 'タイトル', 'Title'],
      qty:       ['数量', '個数', '入荷数', 'Qty', 'Quantity'],
      unitPrice: ['仕入単価', '単価', '原価', 'Unit Price'],
      amount:    ['仕入金額', '金額', '小計', 'Amount'],
      freight:   ['送料', '配送料', '運賃', '輸入送料', 'Shipping'],
      fee:       ['手数料', '関税', '諸掛', 'Fee'],
      partner:   ['仕入先', '取引先', '業者名', 'Supplier']
    }
  },
  {
    id: 'shipment_generic',
    kind: 'SHIPMENT',
    match: {
      headers: [['出荷日', '発送日', '注文日', '売上日', '日付']],
      filename: /出荷|発送|売上|受注|order|shipment|sales/i
    },
    columns: {
      date:      ['出荷日', '発送日', '注文日', '売上日', '日付'],
      slipNo:    ['注文番号', '受注番号', '伝票番号', 'Order ID', 'order-id'],
      sku:       ['SKU', '商品コード', '品番', 'JAN', '商品ID', 'sku'],
      name:      ['商品名', '品名', 'タイトル', 'product-name'],
      qty:       ['数量', '個数', '出荷数', 'Qty', 'quantity'],
      unitPrice: ['販売単価', '単価', '商品単価', 'item-price'],
      amount:    ['売上金額', '商品小計', '金額', '小計'],
      freight:   ['送料', '配送料', '発送料', '出荷送料', 'shipping-price'],
      freightCharged: ['送料収入', '顧客負担送料', '送料(お客様負担)'],
      fee:       ['手数料', '販売手数料', '決済手数料', 'commission'],
      partner:   ['販売チャネル', '販売先', 'ショップ', 'sales-channel']
    }
  }
];
