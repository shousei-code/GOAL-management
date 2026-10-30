#!/usr/bin/env python3
"""analyze.js が出力した JSON から Excel(.xlsx) を作る。

    node tools/analyze.js 明細.csv 送料.csv --json out.json
    python3 tools/make_xlsx.py out.json 部門別原価.xlsx

月ごとに 1 シート（例「令和8年9月」）を作ります。
Google ドライブにアップロードすると、そのままスプレッドシートに変換されます。
外部ライブラリは使いません（標準の zipfile だけで組み立てています）。
"""

import json
import sys
import zipfile
from xml.sax.saxutils import escape

CONTENT_TYPES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
{sheets}
</Types>"""

ROOT_RELS = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

STYLES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.####"/></numFmts>
<fonts count="2">
  <font><sz val="11"/><name val="Calibri"/></font>
  <font><b/><sz val="11"/><name val="Calibri"/></font>
</fonts>
<fills count="3">
  <fill><patternFill patternType="none"/></fill>
  <fill><patternFill patternType="gray125"/></fill>
  <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
  <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  <xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
</cellXfs>
</styleSheet>"""

INVALID_SHEET_CHARS = set(r'\/?*[]:')


def safe_sheet_name(name, used):
    cleaned = ''.join(c for c in name if c not in INVALID_SHEET_CHARS)[:31] or 'Sheet'
    candidate, n = cleaned, 1
    while candidate in used:
        n += 1
        suffix = f'_{n}'
        candidate = cleaned[:31 - len(suffix)] + suffix
    used.add(candidate)
    return candidate


def col_letter(idx):
    """0 -> A, 25 -> Z, 26 -> AA"""
    name = ''
    idx += 1
    while idx:
        idx, rem = divmod(idx - 1, 26)
        name = chr(65 + rem) + name
    return name


def shared_strings_xml(strings):
    items = ''.join(f'<si><t xml:space="preserve">{escape(s)}</t></si>' for s in strings)
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            f'count="{len(strings)}" uniqueCount="{len(strings)}">{items}</sst>')


def sheet_xml(matrix, sst):
    rows = []
    for r, row in enumerate(matrix, start=1):
        bold = str(row[0]).startswith('▼') or str(row[0]) in ('原価 計', '原価＋送料', '数量 計')
        cells = []
        for c, value in enumerate(row):
            if value == '' or value is None:
                continue
            # 0 のセルは書き出さない（空欄表示になり、ファイルがかなり小さくなる）
            if isinstance(value, (int, float)) and not isinstance(value, bool) and value == 0:
                continue
            ref = f'{col_letter(c)}{r}'
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                style = 3 if bold else 1
                cells.append(f'<c r="{ref}" s="{style}"><v>{value}</v></c>')
            else:
                style = 2 if bold else 0
                cells.append(f'<c r="{ref}" s="{style}" t="s"><v>{sst[str(value)]}</v></c>')
        rows.append(f'<row r="{r}">{"".join(cells)}</row>')

    width = max((len(r) for r in matrix), default=1)
    cols = (f'<cols><col min="1" max="1" width="42" customWidth="1"/>'
            f'<col min="2" max="{max(width, 2)}" width="14" customWidth="1"/></cols>')
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<sheetViews><sheetView workbookViewId="0">'
            f'<pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/>'
            f'</sheetView></sheetViews>{cols}'
            f'<sheetData>{"".join(rows)}</sheetData></worksheet>')


def build(months, out_path):
    used = set()
    sheets = []
    for m in months:
        sheets.append((safe_sheet_name(m.get('title') or m['ym'], used), m['matrix']))

    # 文字列は共有文字列表にまとめる（同じ商品名が何度も出てくるのでファイルが小さくなる）
    sst_list = []
    sst = {}
    for _, matrix in sheets:
        for row in matrix:
            for value in row:
                if value == '' or value is None:
                    continue
                if isinstance(value, (int, float)) and not isinstance(value, bool):
                    continue
                key = str(value)
                if key not in sst:
                    sst[key] = len(sst_list)
                    sst_list.append(key)

    overrides = '\n'.join(
        f'<Override PartName="/xl/worksheets/sheet{i}.xml" '
        f'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        for i in range(1, len(sheets) + 1)
    )
    workbook_sheets = ''.join(
        f'<sheet name="{escape(name)}" sheetId="{i}" r:id="rId{i}"/>'
        for i, (name, _) in enumerate(sheets, start=1)
    )
    workbook = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<sheets>{workbook_sheets}</sheets></workbook>')

    rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">']
    for i in range(1, len(sheets) + 1):
        rels.append(f'<Relationship Id="rId{i}" '
                    f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                    f'Target="worksheets/sheet{i}.xml"/>')
    rels.append(f'<Relationship Id="rId{len(sheets) + 1}" '
                f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
                f'Target="styles.xml"/>')
    rels.append(f'<Relationship Id="rId{len(sheets) + 2}" '
                f'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" '
                f'Target="sharedStrings.xml"/>')
    rels.append('</Relationships>')

    with zipfile.ZipFile(out_path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES.format(sheets=overrides))
        z.writestr('_rels/.rels', ROOT_RELS)
        z.writestr('xl/workbook.xml', workbook)
        z.writestr('xl/_rels/workbook.xml.rels', '\n'.join(rels))
        z.writestr('xl/styles.xml', STYLES)
        z.writestr('xl/sharedStrings.xml', shared_strings_xml(sst_list))
        for i, (_, matrix) in enumerate(sheets, start=1):
            z.writestr(f'xl/worksheets/sheet{i}.xml', sheet_xml(matrix, sst))

    print(f'作成しました: {out_path}（{len(sheets)} シート）')


if __name__ == '__main__':
    if len(sys.argv) < 3:
        sys.exit('使い方: python3 tools/make_xlsx.py <analyze.js の JSON> <出力.xlsx>')
    with open(sys.argv[1], encoding='utf-8') as f:
        data = json.load(f)
    build(data['months'], sys.argv[2])
