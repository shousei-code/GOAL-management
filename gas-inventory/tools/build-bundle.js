/**
 * src/*.gs を 1 ファイルにまとめる。
 * Apps Script のエディタに貼り付けるのは、この 1 ファイルだけで済みます。
 *
 *   node tools/build-bundle.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

// 読み込み順は依存関係の順（Apps Script は全ファイルを 1 つの名前空間で扱うため実行順は問いませんが、
// 1 ファイルにまとめる以上は定義が先に来るように並べます）
const ORDER = [
  'Config.gs', 'Utils.gs', 'Catalog.gs', 'Aggregate.gs', 'Matrix.gs',
  'Sheets.gs', 'Parser.gs', 'Intake.gs', 'GmailIntake.gs', 'ChatworkIntake.gs',
  'Build.gs', 'Main.gs', 'WebApp.gs'
];

const srcDir = path.join(__dirname, '..', 'src');
const outDir = path.join(__dirname, '..', 'dist');
const outFile = path.join(outDir, 'コード.gs');

const header = `/**
 * 部門別の原価・数量・送料 自動集計（Google Apps Script）
 *
 * このファイルは src/*.gs をまとめて生成したものです。
 * 直接編集せず、src/ を直してから次のコマンドで作り直してください。
 *   node tools/build-bundle.js
 *
 * 生成日時: ${new Date().toISOString()}
 */

`;

const body = ORDER.map((f) => {
  const code = fs.readFileSync(path.join(srcDir, f), 'utf8').trim();
  const bar = '='.repeat(74);
  return `// ${bar}\n// ${f}\n// ${bar}\n\n${code}\n`;
}).join('\n');

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outFile, header + body, 'utf8');

const lines = (header + body).split('\n').length;
console.log(`生成しました: ${outFile}（${ORDER.length} ファイル / ${lines} 行）`);
