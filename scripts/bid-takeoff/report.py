import json, os, re
from collections import Counter
D = json.load(open('items.json')); R = json.load(open('report.json'))
idx = D['index']
out = ['# Ardsley Bond 2024 #3 — takeoff run output', '']
out += ['## Sheet index (239 PDF pages)', '', '| PDF p | Sheet | Bldg | Discipline | Issue | Status | Read by | Title |', '|---|---|---|---|---|---|---|---|']
for r in idx:
    ocr_full = os.path.exists(f"ocr/{r['page']}.txt")
    src = 'text layer + title-block OCR' if r['text_layer'] else ('full-page OCR + title-block OCR' if ocr_full else 'title-block OCR (full-page OCR pending)')
    out.append(f"| {r['page']} | {r['sheet']} | {r['building']} | {r['discipline']} | {r['issue']} | {r['status']}{(' — ' + r['reason']) if r['reason'] else ''} | {src} | {r['title'][:90].replace('|', '/')} |")
sup = [r for r in idx if r['status'] == 'superseded']; unr = [r for r in idx if r['status'] == 'unreadable']
out += ['', f'Superseded pages: {len(sup)}' + (''.join(f"\n- p{r['page']} {r['sheet']}: {r['reason']}" for r in sup) or ' — none (each sheet appears once; the PDF already carries the addendum re-issues in place)'),
        f'Unreadable pages: {len(unr)}' + ''.join(f"\n- p{r['page']}: {r['reason']}" for r in unr), '']
out += ['## Lines per building and section', '', '| Building | Section | Lines |', '|---|---|---|']
for b, s, n in R['per']: out.append(f'| {b} | {s} | {n} |')
out += ['', '## Rates and allowances', '', '| Input | Value | Source / status |', '|---|---|---|']
for k, l, v, src in R['inputs']: out.append(f"| {l} | {v if v is not None else '(blank)'} | {src} |")
out += ['', f'## NO RATE lines ({len(R["no_rate"])})', ''] + [f'- {b} {d}: {t}' for b, d, t in R['no_rate']]
out += ['', f'## Blank quantities ({len(R["open_items"])})', ''] + [f'- {x}' for x in R['open_items']]
unk = [u for u in D['unknown'] if u['tag'] in ('RR', 'PF', 'MB', 'MS', 'FS', 'WM', 'CS', 'AC', 'CC', 'BP', 'LO')]
out += ['', '## Plan tags not defined in the E001 legend (not priced)', ''] + [f"- {u['building']} {u['sheet']}: '{u['tag']}' ×{u['n']}" for u in unk]
open('RUN_OUTPUT.md', 'w').write('\n'.join(out))
print(len(out))
