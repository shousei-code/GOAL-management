#!/usr/bin/env bash
# Pattern A 用：ダウンロードフォルダの対象ファイルを、Google ドライブ同期フォルダへ移すだけのスクリプト。
# cron（Mac/Linux）やタスクスケジューラ（Windows の Git Bash）から 10 分おきに呼ぶ想定。
#
#   GAS_WATCH_DIR  … 監視するフォルダ（既定: ~/Downloads）
#   GAS_INTAKE_DIR … Google ドライブ パソコン版が同期しているフォルダ（= GAS の取込フォルダ）
#   GAS_FILE_PATTERN … 取り込むファイル名の条件（拡張正規表現）
set -euo pipefail

SRC="${GAS_WATCH_DIR:-$HOME/Downloads}"
DST="${GAS_INTAKE_DIR:-$HOME/Google Drive/マイドライブ/在庫管理/01_取込}"
PATTERN="${GAS_FILE_PATTERN:-(仕入|入荷|出荷|発送|売上|受注|purchase|order|shipment)}"

[ -d "$SRC" ] || { echo "監視フォルダが見つかりません: $SRC" >&2; exit 1; }
[ -d "$DST" ] || { echo "同期フォルダが見つかりません: $DST" >&2; exit 1; }

moved=0
for f in "$SRC"/*; do
  [ -f "$f" ] || continue
  base="$(basename "$f")"

  case "$(printf '%s' "$base" | tr 'A-Z' 'a-z')" in
    *.csv|*.tsv|*.xlsx|*.xls) ;;
    *) continue ;;
  esac
  printf '%s' "$base" | grep -Eiq "$PATTERN" || continue

  target="$base"
  [ -e "$DST/$target" ] && target="$(date +%Y%m%d%H%M%S)_$base"   # 同名は上書きせずリネーム

  mv "$f" "$DST/$target"
  echo "moved: $target"
  moved=$((moved + 1))
done

echo "${moved} 件を移動しました"
