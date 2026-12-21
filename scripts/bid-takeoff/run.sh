#!/usr/bin/env bash
# Bid takeoff pipeline: renders + OCRs every page, builds the sheet index,
# extracts electrical/LV/FA items, leaves every line unpriced (the Rate Catalogue is retired; price
# lines from the project's Price Book in the app) and
# writes the workbook with cached formula values.
# Usage: scripts/bid-takeoff/run.sh <bid.pdf> <workdir> <out.xlsx>
# Needs: poppler-utils (pdftoppm/pdftotext), tesseract-ocr, python3, bun.
set -euo pipefail
PDF=$(realpath "$1"); WORK=$(realpath -m "$2"); OUT=$(realpath -m "$3")
HERE=$(cd "$(dirname "$0")" && pwd); APP=$(cd "$HERE/../.." && pwd)
mkdir -p "$WORK"/{txt,tb,bb,ocr}; cp "$HERE"/*.py "$WORK"/
cd "$WORK"
N=$(pdfinfo "$PDF" | awk '/^Pages/{print $2}')
W=$(pdfinfo -f 1 -l 1 "$PDF" | awk '/size/{print int($4/72*200)}'); H=$(pdfinfo -f 1 -l 1 "$PDF" | awk '/size/{print int($6/72*200)}')
for p in $(seq 1 "$N"); do
  pdftotext -f "$p" -l "$p" -layout "$PDF" "txt/$p.txt" 2>/dev/null
  pdftotext -f "$p" -l "$p" -bbox "$PDF" "bb/$p.html" 2>/dev/null
  # title block (lower-right) at 200 dpi, OCR on every page
  pdftoppm -f "$p" -l "$p" -r 200 -x $((W*7350/8400)) -y $((H*3000/6000)) -W $((W*1050/8400)) -H $((H*3000/6000)) -gray -png "$PDF" "tb/p$p"
  tesseract tb/p"$p"-*.png "tb/$p" --psm 11 >/dev/null 2>&1; rm -f tb/p"$p"-*.png
  # drawing-number box at 300 dpi (primary sheet-number source)
  mkdir -p dn; pdftoppm -f "$p" -l "$p" -r 300 -x $((W*12000/8400*2/3)) -y $((H*8440/6000*2/3)) -W 640 -H 360 -gray -png "$PDF" "dn/p$p"
  tesseract dn/p"$p"-*.png "dn/$p" --psm 6 >/dev/null 2>&1; rm -f dn/p"$p"-*.png
  # pages without a usable text layer: full-page OCR at 150 dpi
  if [ "$(wc -w < "txt/$p.txt")" -lt 30 ]; then
    pdftoppm -f "$p" -l "$p" -r 150 -gray -png "$PDF" "ocr/r$p"
    tesseract ocr/r"$p"-*.png "ocr/$p" --psm 11 >/dev/null 2>&1; rm -f ocr/r"$p"-*.png
  fi
done
echo "[]" > catalogue.json
python3 idx.py > idx.log
python3 build.py
python3 layout.py
python3 report.py
(cd "$APP" && bun "$HERE/write.ts" "$OUT" "$WORK/sheets.json")
