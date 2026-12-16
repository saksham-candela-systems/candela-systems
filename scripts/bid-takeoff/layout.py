"""items.json -> sheets.json (cells in the xlsxWriter Cell format) + report.json."""
import json, re
from collections import Counter, defaultdict

D = json.load(open('items.json'))
CAT = json.load(open('catalogue.json'))
SET = json.load(open('pricing.json'))[0]
items, index = D['items'], D['index']

SRC_PREF = ['NEE27', 'NEE26', 'NEE17', 'VER', 'PREM', 'USA', 'TYLER', 'SPARK', 'CJE', 'APEX-R', 'APEX-C']
def match(pats, unit):
    if not pats: return None
    cands = [c for c in CAT if c['material_rate'] not in (None, '') and all(re.search(p, c['description'], re.I) for p in pats)]
    if not cands: return None
    u = [c for c in cands if (c['unit'] or '').upper() == unit] or cands
    u.sort(key=lambda c: (SRC_PREF.index(c['src']) if c['src'] in SRC_PREF else 99, len(c['description'])))
    c = u[0]
    if (c['unit'] or '').upper() != unit: return None
    return c

BYCODE = {c['item_code']: c for c in CAT}
def by(code): return BYCODE.get(code)
def by_rx(rx):
    for c in CAT:
        if re.search(rx, c['description']): return c
    return None
QUOTE_SECTIONS = {'DIST', 'TH'}
def rate_for(it):
    d = it['desc']; sec = it['section']
    if it['kind'] in ('demo', 'quote'): return None
    if sec == 'LF': return None  # lighting fixture package: vendor quote
    if d.startswith('Duplex receptacle 20A'): return by('NEE17-08642')
    if d.startswith('GFCI duplex'): return by('PREM-16536')
    if d.startswith('Weatherproof receptacle'): return by('PREM-16537')
    if d.startswith('Floor box with duplex'): return by('USA-16444')
    if re.match(r'(Junction box|Power junction box|Data junction box|Data outlet|Wireless access point|Interactive board|Security camera box|Card reader box|Keypad box|Security video intercom)', d): return by('NEE17-06178')
    if d.startswith('Ceiling mounted occupancy'): return by('VER-16314')
    if d.startswith('Key operated'): return by('NEE17-08399')
    if d.startswith('Fire alarm smoke detector'): return by('VER-16311')
    if d.startswith('Fire alarm speaker/strobe'): return by('VER-16335')
    if d.startswith("Fire alarm device 'F'"): return by('TYLER-16506')
    if d.startswith('Fire alarm control panel'): return by('USA-16458')
    if d.startswith('Door contact'): return by('NEE17-11679')
    if d.startswith('Security access pushbutton'): return by('NEE17-11685')
    if re.match(r'(Equipment connection|Mechanical equipment power connection|Electric hand dryer connection|Combination fire/smoke damper power)', d): return by('VER-16316')
    if re.search(r'(branch circuit wiring|HVAC system control circuits)', d): return by('NEE17-13447')
    m = re.match(r'Circuit breaker (\d)P-(\d+)A', d)
    if m: return by_rx(rf'^120/240 volt bolt-on circuit breakers.*\| {m.group(1)} pole {m.group(2)}A$')
    m = re.match(r"Panelboard '\w+' (\d+)A main, (MLO|MCB)", d)
    if m:
        kind = 'main lugs only' if m.group(2) == 'MLO' else 'main breaker'
        cands = [c for c in CAT if re.search(r'^Indoor 120/208 volt C\.B\. panelboards', c['description']) and kind in c['description'] and re.search(rf'\| {m.group(1)}A (\d+) poles$', c['description'])]
        cands.sort(key=lambda c: int(re.search(r'(\d+) poles$', c['description']).group(1)))
        return cands[-1] if cands else None
    m = re.match(r'Disconnect switch (\d+)A, 3P, 240V', d)
    if m: return by_rx(rf'^NEMA 3R general duty non-fused 240 volt safety switches \| 3P {m.group(1)}A$')
    return None

SECTIONS = ['DIST', 'CND', 'CDR', 'GND', 'DISC', 'BKR', 'PNL', 'EQ', 'MISC', 'BW', 'CCL', 'CCP', 'WD', 'LF', 'LC', 'LV', 'AV', 'FA', 'SEC', 'DEMO', 'TH', 'TEMP']
NAMES = dict(DIST='DISTRIBUTION', CND='CONDUITS', CDR='CONDUCTORS', GND='GROUNDING', DISC='DISCONNECT SWITCHES',
             BKR='BREAKERS', PNL='PANELS', EQ='EQUIPMENT', MISC='MISCELLANEOUS', BW='BRANCH WIRING',
             CCL='CONDUITS/CONDUCTORS – LIGHTING', CCP='CONDUITS/CONDUCTORS – POWER', WD='WIRING DEVICES',
             LF='LIGHTING FIXTURES', LC='LIGHTING CONTROLS', LV='LOW VOLTAGE SYSTEM', AV='AUDIO/VISUAL',
             FA='FIRE ALARM SYSTEM', SEC='SECURITY SYSTEM', DEMO='DEMOLITION, RELOCATION & RE-INSTALLATION',
             TH='THEATRE (BRANCH WIRING, LIGHTING FIXTURES, LIGHTING CONTROLS, DEMOLITION)', TEMP='TEMPORARY POWER ALLOWANCES')
CSI = dict(DIST='262413', CND='260533', CDR='260519', GND='260526', DISC='262816', BKR='262816', PNL='262416', EQ='260500',
           MISC='260533', BW='260519', CCL='260533', CCP='260533', WD='262726', LF='265119', LC='260923', LV='271500',
           AV='275116', FA='283111', SEC='281300', DEMO='260505', TH='265561', TEMP='015000')
ALTS = {
    'EC-1': 'ALTERNATE EC-1 — AMS second floor tech classrooms & second floor roof (E103, E104, E202, E302, E303, E401: "Scope of work within area indicated shall be priced as ALT #EC-1")',
    'EC-2': 'ALTERNATE EC-2 — CRES first floor main electrical & boiler room scope (E102 CRES: "shall be priced as ALT #EC-2") — hatched boundary to confirm',
    'EC-3': 'ALTERNATE EC-3 — AMS auditorium / stage / lighting booth theatrical lighting replacement (E102, E201: "shall be priced as ALT #EC-3") — hatched boundary to confirm',
}
BLD = {'AMS': dict(tab='Electrical - AMS', mat='Material List - AMS', name='Ardsley Middle School (AMS)',
                   addr='700 Ashford Avenue, Ardsley, NY 10502 (title sheet T-1, PDF p1)'),
       'CRES': dict(tab='Electrical - Cres', mat='Material List - Cres', name='Cres — Concord Road Elementary School (CRES)',
                    addr='2 Concord Road, Ardsley, NY 10502 (title sheet T-1, PDF p1)')}
RECAP = 'Bid Recap & Summary'
PROJECT = 'Ardsley Bond 2024 — AMS Security Vestibule, STEM Classroom Addition and Related Work; CRES Security Vestibule Addition, Library Renovations and Related Work (Ardsley UFSD)'
ADDENDA = 'Bid set 09-02-2025 + Addendum #1 (09-22-2025), #2 (10-01-2025), #3 (10-06-2025) — as incorporated in the combined PDF'
SHEETS_BY_TRADE = {}

def s(v, st=None): return {'t': 's', 'v': str(v), **({'s': st} if st else {})}
def n(v, st=None): return {'t': 'n', 'v': v, **({'s': st} if st else {})}
def f(x, st=None): return {'t': 'f', 'f': x, **({'s': st} if st else {})}
def b(st): return {'t': 'b', 's': st}

# recap input cell addresses (column D of recap)
R = {}
open_items, no_rate = [], []

def build_tab(B):
    rows = []
    def put(r, c, cell):
        while len(rows) < r: rows.append([])
        row = rows[r - 1]
        while len(row) <= c: row.append(None)
        row[c] = cell
    info = BLD[B]
    put(1, 0, s(f'ELECTRICAL + LV + FA ESTIMATE — {info["name"].upper()}', 'title'))
    put(2, 0, s('PROJECT ID: (not stated in the bid documents — left blank)', 'note'))
    put(3, 0, s('SED CONTROL NO.: ' + ('66-04-05-03-0-006-031' if B == 'AMS' else '66-04-05-03-0-002-027') + ' (title sheet T-1)', 'note'))
    put(4, 0, s('Architect file no. 23513.03 (title blocks)', 'note'))
    hdr = [('PROJECT NAME', PROJECT), ('PROJECT LOCATION', info['addr']), ('Project Scope', 'ELECTRICAL + LV + FA'),
           ('Addendum', ADDENDA), ('Date', 'Prepared 2026-12-15; bid set dated 09-02-2025')]
    for i, (k, v) in enumerate(hdr):
        put(i + 1, 4, s(k, 'bold')); put(i + 1, 5, s(v, 'wrap'))
    lab = ['PROJECT COST', 'OVERHEAD COST', 'PROFIT COST', 'ADDITIONAL COST', 'TOTAL BID COST']
    for i, k in enumerate(lab):
        put(i + 1, 12, s(k, 'bold'))
    heads = ['SR. NO.', 'DWG. NO.', 'DETAIL NO.', 'CSI NO.', 'DESCRIPTION', 'QUANTITY', 'UNIT', 'WASTAGE', 'QTY WITH WASTAGE',
             'UNIT MATERIAL COST', 'MATERIAL COST', 'MANHOUR RATE', 'UNIT MANHOURS', 'TOTAL MANHOURS', 'MANHOURS COST',
             'UNIT COST', 'TOTAL COST', 'SOURCE / NOTES']
    for c, h in enumerate(heads): put(7, c, s(h, 'header'))
    r = 8
    sr = 0
    totals = {}  # key -> (mat_row, lab_row, hrs_row)
    lines = []
    my = [i for i in items if i['building'] == B]
    def emit_items(lst):
        nonlocal r, sr
        first = r
        for it in lst:
            sr += 1
            q = it['qty']
            c = rate_for(it)
            notes = [f"Source: {it['dwg']} (PDF p{it['page']}); {it['rule']}"] + it['notes']
            if q is None:
                notes.append('BLANK QUANTITY — see note above')
                open_items.append(f"{B} {it['dwg']} p{it['page']}: quantity not determined — {it['desc'][:90]} ({it['notes'][0] if it['notes'] else it['rule']})")
            if it['kind'] == 'quote':
                notes.append('QUOTE REQUIRED — vendor/subcontract price; not converted to unit prices; no quote in the documents')
            elif it['kind'] == 'demo':
                notes.append('NO RATE — no catalogue labour-hour entry for demolition; estimator to set unit manhours')
                no_rate.append((B, it['dwg'], it['desc'][:80]))
            elif c is None and it['section'] == 'LF':
                notes.append('NO RATE — lighting fixtures are priced from the lighting package vendor quote (none in the documents); catalogue has no matching LED luminaire')
                no_rate.append((B, it['dwg'], it['desc'][:80]))
            elif c is None:
                notes.append('NO RATE — no catalogue match for this description; unit cost left blank')
                no_rate.append((B, it['dwg'], it['desc'][:80]))
            else:
                if it['desc'].startswith('Panelboard'): notes.append('catalogue entry chosen at the largest pole count for this rating — confirm against the panel schedule')
                notes.append(f"Rate: catalogue {c['item_code']} ({c['title']}, {c['page_ref'] or ''}) — {c['description'][:90]}")
                if c['labor_hours'] in (None, ''):
                    notes.append('NO RATE (labour hours) — catalogue entry has no labour hours')
            put(r, 0, n(sr)); put(r, 1, s(it['dwg'])); put(r, 2, s(it['view'] or '—', 'wrap')); put(r, 3, s(CSI[it['section']]))
            put(r, 4, s(it['desc'], 'wrap'))
            put(r, 5, n(q, 'inputDecimal') if q is not None else b('inputDecimal'))
            put(r, 6, s(it['unit']))
            put(r, 7, n(0.10 if it['unit'] == 'LF' else 0, 'percent'))
            R_ = r
            put(r, 8, f(f'IF(F{R_}=0,"",F{R_}+(F{R_}*H{R_}))', 'decimal'))
            put(r, 9, n(float(c['material_rate']), 'inputMoney') if c else b('inputMoney'))
            put(r, 10, f(f'IF(F{R_}=0,"",J{R_}*I{R_})', 'money'))
            put(r, 11, f(f"'{RECAP}'!$D${R['labor_rate']}", 'money'))
            put(r, 12, n(float(c['labor_hours']), 'inputDecimal') if c and c['labor_hours'] not in (None, '') else b('inputDecimal'))
            put(r, 13, f(f'IF(F{R_}=0,"",M{R_}*I{R_})', 'decimal'))
            put(r, 14, f(f'IF(F{R_}=0,"",N{R_}*L{R_})', 'money'))
            put(r, 15, f(f'IF(F{R_}=0,"",(K{R_}+O{R_})/I{R_})', 'money'))
            put(r, 16, f(f'IF(F{R_}=0,"",P{R_}*I{R_})', 'money'))
            put(r, 17, s(' | '.join(notes), 'note'))
            lines.append(dict(row=r, it=it, cat=c))
            r += 1
        return first, r - 1
    def section(key, title, lst, empty_note):
        nonlocal r
        put(r, 0, s(title, 'bold')); put(r, 4, s(title, 'bold')); r += 1
        if lst:
            a, z = emit_items(lst)
        else:
            put(r, 4, s(empty_note, 'wrap')); put(r, 17, s('ZERO ITEMS — evidence: ' + empty_note, 'note'))
            a, z = r, r; r += 1
        tr = {}
        for lbl, col in (('TOTAL MATERIAL COST', 'K'), ('TOTAL LABOR COST', 'O'), ('TOTAL LABOR HOURS', 'N')):
            put(r, 4, s(lbl, 'bold')); put(r, 10 if col == 'K' else 14 if col == 'O' else 13, f(f'SUM({col}{a}:{col}{z})', 'totalDecimal' if col == 'N' else 'totalMoney'))
            tr[col] = r; r += 1
        totals[key] = tr
        r += 1
    checked = {}
    for p in sorted({i['page'] for i in items if i['building'] == B}): pass
    esheets = [x for x in index if x['discipline'] == 'Electrical' and x['building'] == B]
    for key in SECTIONS:
        lst = [i for i in my if i['section'] == key and i['alt'] is None]
        names = ', '.join(f"{x['sheet']} (p{x['page']})" for x in esheets)
        if key == 'BW':
            why = (f'No separate branch-wiring items: branch circuits are carried in the CONDUITS/CONDUCTORS – LIGHTING and – POWER sections. Sheets checked: {names}.')
        elif key == 'TH' and B == 'AMS':
            why = ('No base-bid theatre items: every theatrical item on E102 (p206) and E201 (p209) lies in the area the drawings say "shall be priced as ALT #EC-3"; carried in the EC-3 alternate section below.')
        elif key == 'TH':
            why = f'No theatre / stage scope on the Cres electrical sheets. Sheets checked: {names}. No theatrical, stage or dimmer items found in their text layer.'
        elif key == 'GND':
            why = f'No grounding items with a stated quantity on the {B} sheets. Sheets checked: {names}. Grounding of feeders is included in the feeder conductor callouts.'
        elif key == 'DIST':
            why = f'No new distribution equipment on the {B} one-line. Sheets checked: {names}.'
        elif key == 'DISC':
            why = f'No disconnect switches called out on the {B} one-line text; equipment disconnects are carried per equipment connection. Sheets checked: {names}.'
        elif key == 'CND':
            why = f'No separately quantified conduit items on the {B} sheets; conduit is carried with feeders and branch circuits. Sheets checked: {names}.'
        elif key == 'EQ':
            why = f'Sheets checked: {names}.'
        else:
            why = f'No items found. Sheets checked: {names}.'
        section(key, NAMES[key], lst, why)
    # alternates
    alts = sorted({i['alt'] for i in my if i['alt']})
    put(r, 0, s('ALTERNATES (ADD / DEDUCT AS STATED ON THE BID FORM — BID FORM NOT IN THE DRAWING SET)', 'bold')); r += 2
    alt_tot = {}
    for a in ('EC-1', 'EC-2', 'EC-3'):
        lst = [i for i in my if i['alt'] == a]
        if not lst: continue
        lst.sort(key=lambda i: SECTIONS.index(i['section']))
        section('ALT ' + a, ALTS[a], lst, '')
        alt_tot[a] = totals['ALT ' + a]
    # grand totals of base
    put(r, 4, s('BASE BID — GRAND TOTAL MATERIAL COST', 'bold'))
    put(r, 10, f('+'.join(f'K{totals[k]["K"]}' for k in SECTIONS), 'totalMoney')); g_mat = r; r += 1
    put(r, 4, s('BASE BID — GRAND TOTAL LABOR COST', 'bold'))
    put(r, 14, f('+'.join(f'O{totals[k]["O"]}' for k in SECTIONS), 'totalMoney')); g_lab = r; r += 1
    put(r, 4, s('BASE BID — GRAND TOTAL LABOR HOURS', 'bold'))
    put(r, 13, f('+'.join(f'N{totals[k]["N"]}' for k in SECTIONS), 'totalDecimal')); g_hrs = r; r += 1
    return dict(rows=rows, totals=totals, alt_tot=alt_tot, g=(g_mat, g_lab, g_hrs), lines=lines, esheets=esheets)

# ------------------------------------------------------------------ recap layout (addresses first)
row_of = {}
recap_rows = []
def rput(r, c, cell):
    while len(recap_rows) < r: recap_rows.append([])
    row = recap_rows[r - 1]
    while len(row) <= c: row.append(None)
    row[c] = cell

INPUTS = [
    ('labor_rate', 'Electrician labor rate ($/hr) used on trade tabs', float(SET['labor_billed_rate']),
     "NOT STATED in the bid documents (drawings only; no project manual / prevailing-wage schedule in the PDF). Value = estimator's setting 'labor billed rate' (Settings) — estimator to confirm"),
    ('prevailing', 'Prevailing wage rate (NYS DOL, Westchester) ($/hr)', None, 'not stated — estimator to confirm (no wage schedule in the PDF)'),
    ('sup_rate', 'Supervisor (foreman) rate ($/hr)', None, 'not stated — estimator to confirm'),
    ('unsk_rate', 'Unskilled / helper rate ($/hr)', None, 'not stated — estimator to confirm'),
    ('mat_tax', 'Sales tax rate on material', None, 'not stated — estimator to confirm (school district projects are often tax-exempt)'),
    ('lab_tax', 'Labor tax / burden rate', None, 'not stated — estimator to confirm'),
    ('oh', 'Overhead rate', None, 'not stated — estimator to confirm'),
    ('profit', 'Profit rate', None, 'not stated — estimator to confirm'),
    ('bond', 'Bond premium rate', None, 'not stated — estimator to confirm (bid form / Instructions to Bidders not in the PDF)'),
    ('bid_sec', 'Bid security (amount)', None, 'not stated — bid form not in the PDF; estimator to confirm'),
    ('allow', 'Allowances (amount)', None, 'NOT FOUND — checked all 239 pages (text layer + OCR): no electrical allowance; only plumbing valve/pipe allowances on P001 (p160, p169). No Division 01 allowance section in the PDF'),
    ('mob', 'Mobilization (amount)', None, 'not stated — estimator to confirm'),
    ('subs', 'Subcontracts / vendor quotes (amount)', None, 'no quotes in the documents — see quote lines marked QUOTE REQUIRED'),
    ('sup_pct', 'Supervision allowance (% of manhours)', None, 'not stated — estimator to confirm'),
    ('crew_days', 'Construction duration (working days) for man-load', None, 'not stated — estimator to confirm'),
    ('sf_AMS', 'Building area — AMS (SF)', None, 'not stated as a single project area — CC sheets (PDF p3–p7) carry fire-area tables; estimator to confirm the SF basis'),
    ('sf_CRES', 'Building area — Cres (SF)', None, 'not stated as a single project area — CC sheets (PDF p8–p10) carry fire-area tables (OCR); estimator to confirm the SF basis'),
]
# place inputs at rows 40+
r0 = 40
rput(r0 - 1, 1, s('RATES & INPUTS (yellow = input)', 'bold')); rput(r0 - 1, 3, s('VALUE', 'header')); rput(r0 - 1, 4, s('SOURCE (document & page) / STATUS', 'header'))
for i, (k, lbl, v, src) in enumerate(INPUTS):
    rr = r0 + i
    R[k] = rr
    rput(rr, 1, s(lbl)); rput(rr, 3, n(v, 'inputMoney') if v is not None and k == 'labor_rate' else b('percent' if k in ('mat_tax', 'lab_tax', 'oh', 'profit', 'bond', 'sup_pct') else 'inputMoney'))
    rput(rr, 4, s(src, 'note'))

tabs = {B: build_tab(B) for B in ('AMS', 'CRES')}

# link M1:O5 header formulas on building tabs to the recap (filled after recap rows known)
rput(1, 1, s('BID RECAP & SUMMARY — ' + PROJECT, 'title'))
rput(2, 1, s('Owner: Ardsley Union Free School District (title sheet T-1). Project ID: not stated in the documents (left blank). ' + ADDENDA, 'note'))
hd = ['BUILDING', 'MATERIAL COST', 'LABOR COST', 'MATERIAL TAX', 'LABOR TAX', 'TOTAL COST', 'OVERHEADS', 'PROFIT', 'TOTAL PRICE', 'BUILDING SF', 'COST PER SF']
for c, h in enumerate(hd): rput(4, 1 + c, s(h, 'header'))
D_ = lambda k: f'$D${R[k]}'
for i, B in enumerate(('AMS', 'CRES')):
    rr = 5 + i
    t = tabs[B]; tab = BLD[B]['tab']
    gm, gl, gh = t['g']
    rput(rr, 1, s(BLD[B]['name']))
    rput(rr, 2, f(f"'{tab}'!K{gm}", 'money'))
    rput(rr, 3, f(f"'{tab}'!O{gl}", 'money'))
    rput(rr, 4, f(f'C{rr}*{D_("mat_tax")}', 'money'))
    rput(rr, 5, f(f'D{rr}*{D_("lab_tax")}', 'money'))
    rput(rr, 6, f(f'C{rr}+D{rr}+E{rr}+F{rr}', 'money'))
    rput(rr, 7, f(f'G{rr}*{D_("oh")}', 'money'))
    rput(rr, 8, f(f'(G{rr}+H{rr})*{D_("profit")}', 'money'))
    rput(rr, 9, f(f'G{rr}+H{rr}+I{rr}', 'money'))
    rput(rr, 10, f(f'IF({D_("sf_" + B)}=0,"",{D_("sf_" + B)})', "decimal"))
    rput(rr, 11, f(f'IF(K{rr}=0,"",J{rr}/K{rr})', 'money'))
rput(7, 1, s('TOTAL', 'bold'))
for c, col in enumerate('CDEFGHIJ'):
    rput(7, 2 + c, f(f'{col}5+{col}6', 'totalMoney'))

# alternates
rput(9, 1, s('ALTERNATES', 'bold'))
for c, h in enumerate(['ALTERNATE', 'BUILDING / TRADE TAB SECTION', 'MATERIAL', 'LABOR', 'TOTAL COST (incl. tax)', 'WITH OH & P', 'SOURCE']):
    rput(10, 1 + c, s(h, 'header'))
ar = 11
alt_rows = {}
for a in ('EC-1', 'EC-2', 'EC-3'):
    for B in ('AMS', 'CRES'):
        t = tabs[B]
        if a not in t['alt_tot']: continue
        tt = t['alt_tot'][a]; tab = BLD[B]['tab']
        rput(ar, 1, s(a)); rput(ar, 2, s(f"{tab} — section '{ALTS[a][:60]}…'", 'wrap'))
        rput(ar, 3, f(f"'{tab}'!K{tt['K']}", 'money')); rput(ar, 4, f(f"'{tab}'!O{tt['O']}", 'money'))
        rput(ar, 5, f(f'D{ar}*(1+{D_("mat_tax")})+E{ar}*(1+{D_("lab_tax")})', 'money'))
        rput(ar, 6, f(f'F{ar}*(1+{D_("oh")})*(1+{D_("profit")})', 'money'))
        rput(ar, 7, s(ALTS[a], 'note'))
        alt_rows[a] = ar; ar += 1
rput(ar, 1, s('Add/deduct direction of each alternate: NOT STATED (bid form not in the PDF) — estimator to confirm. No alternates beyond EC-1, EC-2, EC-3 found on the electrical sheets (GC-1 / HC-1 are other trades).', 'note'))

# bid summary
br = 20
rput(br - 1, 1, s('BID SUMMARY', 'bold')); rput(br - 1, 3, s('AMOUNT', 'header')); rput(br - 1, 4, s('BASIS', 'header'))
S = {}
summ = [
    ('mat', 'Total material cost', 'C7', 'sum of building rows'),
    ('tax', 'Sales tax', f'D{br}*{D_("mat_tax")}', 'rate input (D' + str(R['mat_tax']) + ')'),
    ('lab', 'Labor cost', 'D7', 'sum of building rows'),
    ('ltax', 'Labor tax', f'D{br+2}*{D_("lab_tax")}', 'rate input (D' + str(R['lab_tax']) + ')'),
    ('tot', 'Total cost', f'D{br}+D{br+1}+D{br+2}+D{br+3}', ''),
    ('ovh', 'Overheads', f'D{br+4}*{D_("oh")}', 'rate input (D' + str(R['oh']) + ')'),
    ('pro', 'Profit', f'(D{br+4}+D{br+5})*{D_("profit")}', 'rate input (D' + str(R['profit']) + ')'),
    ('twp', 'Total cost with overheads and profit', f'D{br+4}+D{br+5}+D{br+6}', ''),
    ('bsec', 'Bid security', D_('bid_sec'), 'input'),
    ('alw', 'Allowances', D_('allow'), 'NOT FOUND in the documents — see input note'),
    ('mob', 'Mobilization', D_('mob'), 'input'),
    ('sub', 'Subcontracts / quotes', D_('subs'), 'input — quotes not received'),
    ('bnd', 'Bond premium', f'(D{br+7}+D{br+8}+D{br+9}+D{br+10}+D{br+11})*{D_("bond")}', 'rate input (D' + str(R['bond']) + ')'),
    ('base', 'BASE BID PRICE', f'D{br+7}+D{br+8}+D{br+9}+D{br+10}+D{br+11}+D{br+12}', ''),
]
for i, (k, lbl, fx, basis) in enumerate(summ):
    S[k] = br + i
    rput(br + i, 1, s(lbl, 'bold' if k in ('tot', 'twp', 'base') else None)); rput(br + i, 3, f(fx, 'totalMoney' if k == 'base' else 'money')); rput(br + i, 4, s(basis, 'note'))
# alternate bid prices (right side)
rput(19, 6, s('ALTERNATE BID PRICES', 'bold'))
rr = 20
for a in ('EC-1', 'EC-2', 'EC-3'):
    if a in alt_rows:
        rput(rr, 6, s(f'Base bid + {a}')); rput(rr, 7, f(f'D{S["base"]}+G{alt_rows[a]}*(1+{D_("bond")})', 'money')); rr += 1
# manhour analysis
mr = 60
rput(mr - 1, 1, s('MANHOUR ANALYSIS', 'bold'))
hrs = '+'.join(f"'{BLD[B]['tab']}'!N{tabs[B]['g'][2]}" for B in ('AMS', 'CRES'))
man = [
    ('Total manhours (base bid, both buildings)', hrs),
    ('Total manhours with supervision', f'D{mr}*(1+{D_("sup_pct")})'),
    ('Man-days (8 h)', f'D{mr+1}/8'),
    ('Man load (men per day)', f'IF({D_("crew_days")}=0,"",D{mr+2}/{D_("crew_days")})'),
    ('Electrician rate', D_('labor_rate')),
    ('Supervisor rate', D_('sup_rate')),
    ('Unskilled rate', D_('unsk_rate')),
    ('Composite labor rate (labor cost ÷ base manhours)', f'IF(D{mr}=0,"",D7/D{mr})'),
    ('Prevailing wage rate', D_('prevailing')),
]
for i, (lbl, fx) in enumerate(man):
    rput(mr + i, 1, s(lbl)); rput(mr + i, 3, f(fx, 'decimal'))

# building tabs: header M1:O5 links
for i, B in enumerate(('AMS', 'CRES')):
    rows = tabs[B]['rows']; rr = 5 + i
    links = [f"'{RECAP}'!G{rr}", f"'{RECAP}'!H{rr}", f"'{RECAP}'!I{rr}",
             f"'{RECAP}'!E{rr}+'{RECAP}'!F{rr}", f"'{RECAP}'!J{rr}"]
    for k, lx in enumerate(links):
        rows[k] += [None] * (15 - len(rows[k]))
        rows[k][14] = f(lx, 'money')

# material lists
def material(B):
    t = tabs[B]; tab = BLD[B]['tab']
    rows = [[s(f'MATERIAL LIST — {BLD[B]["name"]} (linked to {tab})', 'title')], [],
            [s(h, 'header') for h in ['SR. NO.', 'DWG. NO.', 'SECTION', 'DESCRIPTION', 'QTY WITH WASTAGE', 'UNIT', 'UNIT MATERIAL COST', 'MATERIAL COST', 'CATALOGUE MATCH / NOTE']]]
    k = 0
    for L in t['lines']:
        it = L['it']
        if it['kind'] == 'demo': continue
        k += 1; r = len(rows) + 1; src = L['row']
        rows.append([n(k), s(it['dwg']), s(NAMES[it['section']] + (f" — ALT {it['alt']}" if it['alt'] else '')), s(it['desc'], 'wrap'),
                     f(f"'{tab}'!I{src}", 'decimal'), s(it['unit']), f(f"'{tab}'!J{src}", 'money'),
                     f(f'IF(N(E{r})=0,"",E{r}*G{r})', 'money'),
                     s(L['cat']['item_code'] + ' — ' + L['cat']['description'][:80] if L['cat'] else ('QUOTE REQUIRED' if it['kind'] == 'quote' else 'NO RATE'), 'note')])
    last = len(rows)
    rows.append([None, None, None, s('TOTAL MATERIAL (all lines incl. alternates)', 'bold'), None, None, None, f(f'SUM(H4:H{last})', 'totalMoney')])
    return rows

sheets = [dict(name=RECAP, rows=recap_rows, colWidths=[3, 44, 30, 16, 60, 16, 16, 16, 16, 14, 14, 14], landscape=True)]
for B in ('AMS', 'CRES'):
    sheets.append(dict(name=BLD[B]['tab'], rows=tabs[B]['rows'], freezeRow=8, printTitleRow=7, landscape=True,
                       colWidths=[7, 9, 26, 9, 60, 10, 6, 9, 10, 11, 12, 10, 10, 10, 12, 11, 12, 80]))
for B in ('AMS', 'CRES'):
    sheets.append(dict(name=BLD[B]['mat'], rows=material(B), freezeRow=4, colWidths=[7, 9, 30, 70, 12, 6, 12, 13, 60]))
for sh in sheets:
    sh['rows'] = [[c for c in row] for row in sh['rows']]
json.dump(sheets, open('sheets.json', 'w'))

# report data
per = Counter((i['building'], ('ALT ' + i['alt']) if i['alt'] else NAMES[i['section']]) for i in items)
json.dump(dict(per=[[k[0], k[1], v] for k, v in sorted(per.items())], open_items=open_items, no_rate=no_rate,
               inputs=[(k, l, v, src) for k, l, v, src in INPUTS]), open('report.json', 'w'), indent=1)
print('lines', len(items), 'no rate', len(no_rate), 'open', len(open_items))
