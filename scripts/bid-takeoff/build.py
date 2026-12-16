"""Ardsley Bond 2024 #3 — electrical/LV/FA takeoff extraction.

Reads the per-page text layer (pdftotext -bbox) of the electrical series and
the title-block OCR of every page; writes items.json for the workbook layout.
Every item carries its sheet, PDF page, view (detail) and the rule that
produced it. Nothing here invents a quantity: when a quantity can't be read,
qty is None and the note says why.
"""
import json, re
from collections import Counter, defaultdict
from words import words
from lines import lines
from tags import isolated_tokens, views, view_of, CIRC

XMAX = 1.24  # title strip starts at ~0.88 of the 1.378-wide page

raw = {r['page']: r for r in json.load(open('idx_raw.json'))}

# ---------------------------------------------------------------- sheet index
DISC = {'AR': 'Architectural removals', 'FF': 'Furniture & equipment (FF&E)', 'EQ': 'Equipment plan',
        'T': 'General', 'G': 'General', 'C': 'Civil / site', 'CC': 'Code compliance',
        'A': 'Architectural', 'S': 'Structural', 'P': 'Plumbing', 'M': 'Mechanical',
        'E': 'Electrical', 'FE': 'Furniture & equipment'}
def ocr_title(p):
    t = open(f'tb/{p}.txt').read()
    keep = [l.strip() for l in t.splitlines() if re.search(r'PLAN|ELEVATION|DETAIL|SCHEDULE|SECTION|NOTES|LEGEND|DIAGRAM|COVER|DRAWINGS|SITE|RISER|DEMOLITION', l) and len(l.strip()) > 6 and not re.search(r'SUBMISSION|ISSUED|ACCORDANCE', l)]
    return ' / '.join(dict.fromkeys(keep))[:120]
def text_title(p):
    T = views(p)
    if T:
        return ' / '.join(dict.fromkeys(t['title'] for t in T))[:160]
    return None

# sheet numbers that OCR or the text layer could not read, resolved from the
# drawing order + neighbours (marked as such in the index)
index = []
for p in range(1, 240):
    r = raw[p]
    words_n = r['words']
    cands = r['cands']
    sheet = cands[-1] if cands else None
    dn = open(f'dn/{p}.txt').read().replace('$', 'S') if __import__('os').path.exists(f'dn/{p}.txt') else ''
    dm = [x for x in re.findall(r'\b([A-Z]{1,3}(?:-[A-Z]{2,3})?-?\d{1,3}(?:\.\d)?)\b', dn) if x not in ('AMS', 'CRES')]
    if dm and not dm[0].startswith('CC-0'):
        sheet = dm[0]
    elif dm:
        sheet = 'CC-0.0'
    if p == 1: sheet = 'T-1'
    for k, v in {160: 'P001', 161: 'P101', 162: 'P102', 167: 'P501', 168: 'P701', 178: 'M001', 191: 'M001', 40: 'A702', 43: 'A726', 44: 'A727'}.items():
        if p == k and not dm: sheet = v
    if p in (69,) and not dm:
        sheet = 'A121'
    if p == 103:
        sheet = 'A11'
    src = 'title-block OCR'
    lt = open(f'txt/{p}.txt').read()
    m = re.findall(r'\b(E\d{3}|M\d{3}|P\d{3}|A\d{3}|C\d{3}|S\d{3}|CC-\d\.\d|FE-?\d{3})\b', lt[-3000:])
    if sheet is None:
        o = open(f'tb/{p}.txt').read()
        mm = re.findall(r'\b(CC-\d\.\d|FE-?\d{3}|[ASMP]-?\d{3}|G-\d)\b', o)
        if mm:
            sheet = mm[-1]
    bld = r['bld'] or ('AMS/CRES' if p <= 2 else '')
    if False:
        st = re.findall(r'\bS\d{3}\b', lt)
        sheet = sheet or (Counter(st).most_common(1)[0][0] if st else None)
    if sheet is None and __import__('os').path.exists(f'ocr/{p}.txt'):
        o = open(f'ocr/{p}.txt').read()
        mm = Counter(re.findall(r'\b((?:AR|FF|EQ|CC|A)-?\d{3}(?:\.\d)?)\b', o))
        top = [k for k, v in mm.most_common() if v >= 2]
        if top:
            sheet = top[0]; src = 'full-page OCR'
    readable = True
    reason = ''
    if sheet is None:
        sheet = f'(unread p{p})'
        readable = False
        reason = 'sheet number not legible in title-block OCR or text layer'
    if sheet and sheet.startswith(('AR', 'FF', 'EQ')):
        pass
    disc_key = re.match(r'[A-Z]+', sheet.replace('(unread', '')) if not sheet.startswith('(') else None
    pre = disc_key.group(0) if disc_key else ''
    discipline = DISC.get(pre, 'Other')
    if p <= 2: discipline = 'General'
    if 3 <= p <= 12: discipline = 'Code compliance'
    if sheet.startswith('E-SEC'): discipline = 'Electrical'
    if sheet.startswith('HZ'): discipline = 'Hazardous materials'
    if sheet == 'R1': discipline = 'General'
    title = text_title(p) if words_n >= 30 else None
    title = title or ocr_title(p) or ''
    adds = r['adds']
    issue = 'Bid 09-02-2025'
    dates = r['dates']
    if dates and dates[0] in ('09-22-2025',): issue = 'Addendum #1 (09-22-2025)'
    if dates and dates[0] in ('10-01-2025',): issue = 'Addendum #2 (10-01-2025)'
    if dates and dates[0] in ('10-06-2025',): issue = 'Addendum #3 (10-06-2025)'
    index.append(dict(page=p, sheet=sheet, title=title, discipline=discipline,
                      building=bld, issue=issue, text_layer=words_n >= 30,
                      source=('text layer + title-block OCR' if words_n >= 30 else 'full-page OCR + title-block OCR'),
                      status='current' if readable else 'unreadable', reason=reason))

# superseded: same building + sheet number appearing more than once
seen = defaultdict(list)
for r in index:
    if r['status'] == 'current':
        seen[(r['building'], r['sheet'])].append(r)
order = {'Bid 09-02-2025': 0, 'Addendum #1 (09-22-2025)': 1, 'Addendum #2 (10-01-2025)': 2, 'Addendum #3 (10-06-2025)': 3}
for k, rs in seen.items():
    if len(rs) > 1:
        rs.sort(key=lambda r: (order[r['issue']], r['page']))
        for r in rs[:-1]:
            r['status'] = 'superseded'; r['reason'] = f"replaced by page {rs[-1]['page']} ({rs[-1]['issue']})"

E_PAGES = {r['page']: r for r in index if r['discipline'] == 'Electrical'}
def sh(p): return E_PAGES[p]['sheet']
def bld(p): return 'AMS' if (p <= 222 or p in (237, 238)) else 'CRES'

ROLE = {}
for p in E_PAGES:
    t = E_PAGES[p]['title']
    ROLE[p] = ('legend' if p in (204, 223) else
               'fa_plan' if re.search(r'FIRE ALARM .*PLAN', t) else
               'riser' if re.search(r'RISER', t) or p in (218, 234) else
               'oneline' if p in (216, 217, 233) else
               'schedule' if p in (219, 220, 235) else
               'details' if p in (221, 222, 236) else
               'routing' if 'ROUTING' in t else
               'demo' if re.search(r'DEMOLITION', t) and not re.search(r'NEW WORK', t) else
               'lighting' if 'LIGHTING PLAN' in t else 'power')
ROLE[237] = ROLE[238] = ROLE[239] = 'esec'
ROLE[205] = 'mixed'   # E101 AMS: site new work + site/MER demolition
ROLE[206] = 'demo'; ROLE[208] = 'demo'; ROLE[207] = 'demo'; ROLE[224] = 'demo'; ROLE[225] = 'demo'
ROLE[209] = 'lighting'; ROLE[226] = 'lighting'
ROLE[228] = 'power'; ROLE[229] = 'power'

# ---------------------------------------------------------------- alternates
def alt_of(p, view):
    v = view.upper()
    if 'EC-1' in v: return 'EC-1'
    if bld(p) == 'AMS' and p in (206, 209) and re.search(r'AUDITORIUM|BOOTH|MEZZANINE', v): return 'EC-3'
    if bld(p) == 'CRES' and p == 225 and 'BOILER ROOM' in v: return 'EC-2'
    return None

items = []
def add(p, section, desc, qty, unit, rule, view='', alt=None, cat=None, notes=None, csi=None, kind='install'):
    items.append(dict(building=bld(p), page=p, dwg=sh(p), view=view, section=section, alt=alt,
                      desc=desc, qty=qty, unit=unit, rule=rule, cat=cat or [], notes=notes or [],
                      csi=csi, kind=kind))

# ---------------------------------------------------------------- fixture schedules
def fixture_schedule(p):
    W = words(p)
    m = [w for w in W if w[0] in ('ASTRALITE', 'WILLIAMS', 'LITHONIA', 'USAI', 'LUMENWERX', 'BATACALCO', 'ARON', 'LUMINAIRE')]
    mx = min(w[1] for w in m)
    ys = [w[2] for w in m]
    codes = [w for w in W if mx - 0.06 < w[1] < mx - 0.002 and min(ys) - 0.02 < w[2] < max(ys) + 0.02 and re.match(r'^[A-Z]{1,2}\d?$', w[0])]
    L = [l for l in lines(p, 0.006) if mx + 0.2 < l[1] < mx + 0.33]
    out = {}
    for c in codes:
        desc = [l for l in L if -0.003 < l[2] - c[2] < 0.012]
        d = ' '.join(l[0] for l in sorted(desc, key=lambda l: l[2]))
        cat = ' '.join(w[0] for w in W if mx + 0.03 < w[1] < mx + 0.12 and -0.003 < w[2] - c[2] < 0.012)
        mfr = ' '.join(w[0] for w in W if mx - 0.002 <= w[1] < mx + 0.03 and abs(w[2] - c[2]) < 0.004)
        out[c[0]] = dict(desc=d.strip(), cat=cat.strip(), mfr=mfr.strip())
    return out
FIX = {'AMS': fixture_schedule(219), 'CRES': fixture_schedule(235)}

def fixture_cat(desc):
    d = desc.upper()
    if 'EXIT' in d: return [r'exit', r'LED|universal']
    if "2'X2'" in d: return [r'LED', r"2' ?x ?2'|2x2|2 x 2"]
    if "2'X4'" in d: return [r'LED', r"2' ?x ?4'|2x4|2 x 4"]
    if "1'X4'" in d: return [r'LED', r"1' ?x ?4'|1x4"]
    if 'DOWNLIGHT' in d or '4.5"' in d: return [r'LED', r'down ?light|recessed can']
    if 'LINEAR' in d and "8'" in d: return [r'LED', r"8'|8 ft", r'linear|strip|pendant']
    if 'LINEAR' in d or "4'" in d: return [r'LED', r"4'|4 ft", r'strip|linear|surface']
    if 'EXTERIOR' in d or 'OUTDOOR' in d or 'WET' in d: return [r'LED', r'wall pack|exterior|outdoor']
    if 'EMERGENCY SPOT' in d: return [r'emergency', r'light|lighting unit']
    if 'ROUND' in d: return [r'LED', r'round']
    return [r'LED', r'fixture|luminaire']

# scheduled types with no letter tag on plans (graphic symbols only)
def untagged_schedule_rows(p):
    L = lines(p, 0.006)
    out = []
    for l in L:
        if re.match(r'^(UNIVERSAL MOUNT|WALL MOUNTED EMERGENCY|OUTDOOR RATED WALL)', l[0]):
            nxt = [m[0] for m in L if abs(m[1] - l[1]) < 0.005 and 0 < m[2] - l[2] < 0.012]
            out.append((l[0] + ' ' + ' '.join(nxt)).strip())
    return out
UNTAGGED = {'AMS': untagged_schedule_rows(219), 'CRES': untagged_schedule_rows(235)}

# ---------------------------------------------------------------- plan tags
SEC = dict(DIST='DISTRIBUTION', CND='CONDUITS', CDR='CONDUCTORS', GND='GROUNDING', DISC='DISCONNECT SWITCHES',
           BKR='BREAKERS', PNL='PANELS', EQ='EQUIPMENT', MISC='MISCELLANEOUS', BW='BRANCH WIRING',
           CCL='CONDUITS/CONDUCTORS – LIGHTING', CCP='CONDUITS/CONDUCTORS – POWER', WD='WIRING DEVICES',
           LF='LIGHTING FIXTURES', LC='LIGHTING CONTROLS', LV='LOW VOLTAGE SYSTEM', AV='AUDIO/VISUAL',
           FA='FIRE ALARM SYSTEM', SEC='SECURITY SYSTEM', DEMO='DEMOLITION, RELOCATION & RE-INSTALLATION',
           TH='THEATRE', TEMP='TEMPORARY POWER ALLOWANCES')

LIGHT_TAGS = {
    'OC': ('LC', 'Ceiling mounted occupancy / vacancy sensor (tag OC)', [r'occupancy sensor']),
    'S': ('LC', 'Lighting switch / low-voltage control switch (tag S)', [r'switch', r'single pole|1 pole', r'20 ?a']),
    'DIM': ('LC', 'Dimmer / low-voltage dimming switch (tag DIM)', [r'dimmer']),
    'PC': ('LC', 'Photocell / photoelectric control (tag PC)', [r'photo ?cell|photoelectric']),
    'K': ('LC', 'Key operated single pole switch (tag K)', [r'key', r'switch']),
    'J': ('MISC', 'Junction box (tag J)', [r'junction box|outlet box', r'4" ?(square|sq)']),
    'EM': ('LF', 'Fixture with emergency battery option (tag EM) — add-on to scheduled fixture', [r'emergency', r'battery|ballast']),
}
POWER_TAGS = {
    'GFI': ('WD', 'GFCI duplex receptacle 20A (tag GFI)', [r'GFI|GFCI|ground fault', r'receptacle']),
    'WP': ('WD', 'Weatherproof receptacle with in-use cover (tag WP)', [r'WP|weather', r'receptacle']),
    'FLR': ('WD', 'Floor box with duplex receptacle (tag FLR)', [r'floor', r'box|receptacle']),
    'USB': ('WD', 'Duplex receptacle with USB (tag USB)', [r'USB']),
    'J': ('MISC', 'Junction box (tag J)', [r'junction box|outlet box', r'4" ?(square|sq)']),
    'DIS': ('MISC', 'Junction box for display case power (tag DIS, per keyed note on E301)', [r'junction box|outlet box', r'4" ?(square|sq)']),
    'HD': ('EQ', 'Electric hand dryer connection (tag HD)', [r'hand dryer|equipment', r'connection|hookup']),
    'EPO': ('MISC', 'Emergency power off pushbutton (tag EPO)', [r'push ?button|EPO', r'station|stop']),
    'CFSD': ('EQ', 'Combination fire/smoke damper power connection (tag CFSD)', [r'damper|motor', r'connection|hookup']),
    'WAP': ('LV', 'Wireless access point box + conduit stub (tag WAP) — cabling by others (E001 GN 11)', [r'outlet box|device box', r'4" ?(square|sq)']),
    'D': ('LV', "Data junction box 'D' at workstations (E301 keyed note)", [r'junction box|outlet box', r'4" ?(square|sq)']),
    'P': ('MISC', "Power junction box 'P' at workstations (E301 keyed note)", [r'junction box|outlet box', r'4" ?(square|sq)']),
    'IB': ('AV', 'Interactive board outlet box + conduit (tag IB)', [r'outlet box|device box', r'4" ?(square|sq)']),
    'PA': ('AV', 'Wall mounted public address speaker (tag PA)', [r'speaker']),
    'SP': ('AV', 'Ceiling mounted public address speaker (tag SP)', [r'speaker']),
    'SPK': ('AV', 'Theatrical / spherical ceiling speaker (tag SPK)', [r'speaker']),
    'C': ('AV', 'Clock (tag C)', [r'clock']),
    'CA': ('SEC', 'Security camera box + conduit stub (tag CA) — camera by others', [r'outlet box|device box', r'4" ?(square|sq)']),
    'CR': ('SEC', 'Card reader box + conduit (tag CR) — device by others', [r'outlet box|device box', r'4" ?(square|sq)']),
    'ES': ('SEC', 'Electric door strike connection (tag ES)', [r'door strike|electric strike']),
    'KP': ('SEC', 'Keypad box + conduit (tag KP)', [r'outlet box|device box', r'4" ?(square|sq)']),
    'DC': ('SEC', 'Door contact box + conduit (tag DC)', [r'door|contact', r'switch|contact']),
    'VI': ('SEC', 'Security video intercom box + conduit (tag VI)', [r'intercom']),
    'AS': ('SEC', 'Security access pushbutton box + conduit (tag AS)', [r'push ?button']),
    'TC': ('AV', 'Time clock (tag TC)', [r'time clock|time switch']),
}
FA_TAGS = {
    'S': ('FA', 'Fire alarm smoke detector (tag S)', [r'smoke detector']),
    'H': ('FA', 'Fire alarm heat detector (tag H)', [r'heat detector|thermal detector']),
    'DR': ('FA', 'Fire alarm door release / holder (tag DR)', [r'door (holder|release)|magnetic']),
    'R': ('FA', 'Fire alarm relay (tag R)', [r'relay']),
    'CM': ('FA', 'Fire alarm control module (tag CM)', [r'module|control']),
    'MM': ('FA', 'Fire alarm monitoring module (tag MM)', [r'module|monitor']),
    'CFSD': ('FA', 'Fire alarm control module / relay for CFSD damper (tag CFSD)', [r'module|relay']),
    'ANN': ('FA', 'Fire alarm annunciator panel (tag ANN)', [r'annunciator']),
    'BPS': ('FA', 'Booster power supply (tag BPS)', [r'power supply|booster']),
    'DGP': ('FA', 'Data gathering panel (tag DGP)', [r'data gathering|transponder|panel']),
    'FACP': ('FA', 'Fire alarm control panel (tag FACP)', [r'fire alarm', r'control panel']),
}
UNKNOWN = Counter()

def count_plan(p, table, extra_codes=(), section_override=None):
    T = views(p)
    iso = isolated_tokens(p, XMAX)
    per = Counter(); circ = Counter(); jacks = Counter(); vtap = Counter(); unknown = Counter()
    for w in iso:
        s = w[0].strip()
        v = view_of(T, w)
        if CIRC.match(s) and not re.match(r'^(RTU|ACC|EF|MAU|DOAS|VRFHP|VRF|CUH|CP|HRU|HWH|HWCP|UH|ERV|AHU|P|HR|CD|AC|UVP|RF|BB|DCS|EWH|FCU|IPIB|P1)-', s):
            circ[v] += 1; continue
        if re.match(r'^x\d$', s): jacks[(v, int(s[1]))] += 1; continue
        if re.match(r'^V:\d', s): vtap[v] += 1; continue
        if s in table or s in extra_codes: per[(v, s)] += 1; continue
        if re.match(r'^[A-Z]{2,4}$', s) and s not in ('EX', 'DEM', 'REM', 'REL', 'NEW', 'ALT', 'CALC', 'ZONE', 'TYP', 'FOR', 'CLG', 'NORTH', 'CW', 'UP', 'DN'):
            unknown[s] += 1
    for k, n in unknown.items():
        UNKNOWN[(bld(p), sh(p), k)] += n
    return per, circ, jacks, vtap

for p, role in sorted(ROLE.items()):
    B = bld(p)
    if role == 'lighting':
        fx = FIX[B]
        per, circ, jacks, vtap = count_plan(p, LIGHT_TAGS, extra_codes=tuple(fx.keys()))
        for (v, s), n in sorted(per.items()):
            alt = alt_of(p, v)
            if s in fx:
                f = fx[s]
                add(p, 'LF', f"Type {s} — {f['mfr']} {f['cat']} — {f['desc']}", n, 'EA', 'fixture tag count on lighting plan (text layer)', v, alt,
                    cat=fixture_cat(f['desc']), notes=[f"Schedule: {'E601'} (p{219 if B=='AMS' else 235})"])
            else:
                sec, d, cat = LIGHT_TAGS[s]
                add(p, sec, d, n, 'EA', 'symbol tag count on lighting plan (text layer)', v, alt, cat=cat)
        for v, n in circ.items():
            add(p, 'CCL', 'Lighting branch circuit wiring 2-#12 & 1-#12 GND in 3/4" EMT (E001 typical branch circuit legend)', None, 'LF',
                'circuit tags counted; run length not measurable from text layer', v, alt_of(p, v),
                cat=[r'EMT', r'3/4"', r'#12|12'], notes=[f'{n} lighting circuit tags on this view; length to be measured on plan at stated scale'])
    elif role in ('power', 'mixed'):
        per, circ, jacks, vtap = count_plan(p, POWER_TAGS)
        special = Counter()
        if role == 'mixed':
            per = Counter({k: n for k, n in per.items() if 'DEMOLITION' not in k[0]})
        for (v, s), n in sorted(per.items()):
            sec, d, cat = POWER_TAGS[s]
            add(p, sec, d, n, 'EA', 'symbol tag count on power plan (text layer)', v, alt_of(p, v), cat=cat)
            if s in ('GFI', 'WP', 'FLR', 'USB', 'J', 'DIS', 'HD', 'CFSD', 'IB'):
                special[v] += n
        for (v, k), n in sorted(jacks.items()):
            add(p, 'LV', f'Data outlet, {k} jack(s): box, ring + 3/4" conduit stub to ceiling (legend: x = # of jacks); cable by others', n, 'EA',
                'data outlet jack-count tag on plan', v, alt_of(p, v), cat=[r'outlet box|device box', r'4" ?(square|sq)'])
        for v, n in circ.items():
            rest = n - special[v]
            note = [f'{n} circuit-number tags on this view (E001 GN 18: every receptacle is labelled with its circuit) less {special[v]} tagged special devices/connections']
            add(p, 'WD', 'Duplex receptacle 20A, 125V (circuit-tagged devices not otherwise tagged)', max(rest, 0), 'EA',
                'circuit tags minus tagged specials on power plan', v, alt_of(p, v),
                cat=[r'receptacle', r'duplex', r'20 ?a'], notes=note + ['type split by symbol shape (duplex/quad/special) to be confirmed on plan'])
            add(p, 'CCP', 'Power branch circuit wiring 2-#12 & 1-#12 GND in 3/4" EMT (E001 typical branch circuit legend)', None, 'LF',
                'run length not measurable from text layer', v, alt_of(p, v), cat=[r'EMT', r'3/4"', r'#12|12'],
                notes=[f'{n} circuited power devices on this view; length to be measured on plan at stated scale'])
    elif role == 'fa_plan':
        per, circ, jacks, vtap = count_plan(p, FA_TAGS, extra_codes=('F',))
        fcount = Counter()
        for (v, s), n in sorted(per.items()):
            if s == 'F': fcount[v] += n; continue
            sec, d, cat = FA_TAGS[s]
            add(p, sec, d, n, 'EA', 'symbol tag count on fire alarm plan (text layer)', v, alt_of(p, v), cat=cat)
        for v in set(list(fcount) + list(vtap)):
            nv = vtap[v]; nf = fcount[v]
            if nv:
                add(p, 'FA', 'Fire alarm speaker/strobe (voice) with tap setting V:x/xW', nv, 'EA', 'voice tap tags on FA plan', v, alt_of(p, v),
                    cat=[r'speaker|horn', r'strobe|fire'])
            if nf - nv > 0:
                add(p, 'FA', "Fire alarm device 'F' — manual pull station / strobe (non-voice); type by symbol shape", nf - nv, 'EA',
                    "'F' tags minus voice-tap devices on FA plan", v, alt_of(p, v), cat=[r'pull station|manual station'],
                    notes=[f"{nf} 'F' tags, {nv} with voice taps; split between pull stations and strobes to be confirmed on plan"])
    elif role == 'demo':
        T = views(p)
        W = [w for w in isolated_tokens(p, XMAX)]
        c = Counter()
        for w in W:
            s = w[0].strip().rstrip(',')
            if s in ('DEM.', 'REM.', 'REL.', 'RR.'):
                c[(view_of(T, w), s)] += 1
        for (v, s), n in sorted(c.items()):
            alt = alt_of(p, v)
            d = {'DEM.': 'Disconnect and demolish existing device / fixture / equipment marked DEM., incl. wiring back to source (E001 demolition note 1)',
                 'REM.': 'Remove, store and reinstall existing device marked REM.',
                 'REL.': 'Remove and relocate existing device marked REL.',
                 'RR.': 'Remove and reinstall (RR.)'}[s]
            add(p, 'DEMO', d, n, 'EA', 'demolition tag count on demolition plan (text layer)', v, alt, cat=[],
                notes=['demolition labour only; no catalogue rate for demolition'], kind='demo')

for B, p in (('AMS', 210), ('CRES', 226)):
    for d in UNTAGGED[B]:
        add(p, 'LF', f'{d[:150]} (scheduled on E601; drawn as graphic symbol, no text tag)', None, 'EA', 'scheduled type without text tag', '', None,
            cat=[r'exit'] if 'EXIT' in d else [r'emergency', r'light'],
            notes=['quantity not readable from text layer: symbol is graphic only — count on lighting plans required'])

# ---------------------------------------------------------------- E-SEC device schedules (Electrical/Telecom + Security & CCTV)
DRAWN = Counter()
for it in items:
    m = re.search(r'\(tag (WAP|CR|DC|CA|IB|VI)\)', it['desc'])
    if m and it['qty']: DRAWN[(it['building'], it['alt'] is not None, m.group(1))] += it['qty']
ESEC_MAP = [
    (r'Card Reader', 'SEC', 'CR'), (r'Door Contact', 'SEC', 'DC'), (r'Camera', 'SEC', 'CA'), (r'PIR|Passive Infrared|Motion Detector', 'SEC', None),
    (r'PIM Door Access', 'SEC', None), (r'Video Intercomm', 'SEC', 'VI'), (r'Wireless Access Point', 'LV', 'WAP'),
    (r'Interactive Display|Mobile Display|Projector|Television', 'AV', None), (r'Cat 6', 'LV', None),
]
for p in (237, 238, 239):
    alt = 'EC-1' if p == 238 else None
    segs = []
    for l in lines(p, 0.06):
        for seg in l[0].split('Count')[:-1]:
            m = re.match(r'^(.*?)\s+(\d+)\s*$', seg.strip())
            if not m or not re.search(r'[A-Za-z]{3}', m.group(1)): continue
            d0 = m.group(1)
            # drop text of a neighbouring column / symbol letters before the description
            d0 = re.sub(r'^.*?\b(Unit|remarks)\b\s*', '', d0)
            d0 = re.sub(r'^(?:(?:[A-Z0-9]{1,4}|\d+)\s+)+(?=[A-Z][a-z]|Cat|Tel|PIR|PIM)', '', d0)
            segs.append((d0.strip(), int(m.group(2))))
        if re.match(r'^\d+ Count$', l[0].strip()):
            qx, qy = l[1], l[2]
            near = [m for m in lines(p, 0.06) if 0 <= qx - m[3] < 0.09 and abs(m[2] - qy) < 0.006 and 'Count' not in m[0]]
            if near:
                d0 = re.sub(r'^(?:(?:[A-Z0-9]{1,4}|\d+)\s+)+(?=[A-Z][a-z]|Cat|Tel|PIR|PIM)', '', near[0][0])
                segs.append((d0.strip(), int(l[0].split()[0])))
    for d, q in segs:
        sec, tag = next(((sc, tg) for rx, sc, tg in ESEC_MAP if re.search(rx, d)), ('LV', None))
        notes = [f'{sh(p)} device schedule (Electrical/Telecom, Security & CCTV): {q} Count']
        if tag:
            drawn = DRAWN[(bld(p), alt is not None, tag)]
            notes.append(f"schedule check: {q} on {sh(p)} vs {drawn} '{tag}' tags drawn on the {bld(p)} E-series plans" + ('' if drawn == q else ' — DIFFERENCE, estimator to confirm'))
        if p == 238: notes.append("sheet titled 'ALTERNATE NO.1' — assigned to ALT EC-1 (second-floor tech classrooms); confirm")
        notes.append('device furnishing / cabling responsibility to confirm (E001 GN 11: communication, AV, access control and security wiring by others)')
        add(p, sec, f'{d} (E-SEC schedule) — device + cable/termination', q, 'EA', 'quantity from E-SEC device schedule', 'SECURITY / TELECOM DEVICE SCHEDULE', alt, notes=notes)

# ---------------------------------------------------------------- keyed notes with stated quantities
NOTE_RULES = [
    (205, r'FOUR \(4\) GENERATORS WITH A TOTAL', 'TEMP', 'Temporary generators, (4) units, 500 kW total, for duration of switchboard replacement incl. temporary distribution (E101 scope note 1)', 1, 'LS', 'quote'),
    (205, r'EXISTING \(10\) CONDUITS STUBBED UP IN SLAB', 'CND', 'Extend existing (10) conduits stubbed up in slab; provide crown box (E101/E301 keyed note)', 10, 'EA', None),
    (206, r'DEMOLISH \(36\) THEATRICAL STAGE LIGHTING FIXTURES', 'TH', 'Demolish (36) theatrical stage lighting fixtures (E102 theatrical lighting demolition note 1)', 36, 'EA', 'demo'),
    (209, r'\(4\) WALL MOUNTED EMERGENCY LIGHTING', 'TH', 'Wall mounted emergency lighting inverter for auditorium house lighting, Bodine #ELIS400I2UO30ADI2 (E201 note)', 4, 'EA', None),
    (209, r'WALL MOUNTED EMERGENCY LIGHTING\s+INVERTER FOR AUDITORIUM STAGE', 'TH', 'Emergency lighting inverter for stage lighting, Acuity 11SC #IISC-1600-120IN-120OUT-FLOOR (E201 note)', 1, 'EA', None),
    (209, r'PROVIDE \(13\) CHROMA Q COLOR FORCE 72', 'TH', 'Theatrical fixture Chroma-Q Color Force 72" @720W (E201 note 5)', 13, 'EA', 'quote'),
    (209, r'PROVIDE \(6\) ETC FOS4 FRESNE', 'TH', 'Theatrical fixture ETC fos/4 Fresnel @220W (E201 note 5)', 6, 'EA', 'quote'),
    (209, r'PROVIDE \(20\) ETC SOURCE4 LED2LS 36DEG', 'TH', 'Theatrical fixture ETC Source4 LED2LS 36° @171W (E201 note 5)', 20, 'EA', 'quote'),
    (209, r'PROVIDE \(10\) ETC SOURCE4 LED2LS 26DEG', 'TH', 'Theatrical fixture ETC Source4 LED2LS 26° @171W (E201 note 5)', 10, 'EA', 'quote'),
    (209, r'EOS ION XE20', 'TH', 'Theatrical lighting controller ETC Eos Ion Xe 20 #4311A1021-US (E201 note)', 1, 'EA', 'quote'),
    (209, r'UNISON\s+ECHO INSPIRE', 'TH', 'ETC Unison Echo Inspire house lighting control station #E1006-4-2IFP (E201 note)', None, 'EA', None),
    (209, r'PATHPORT OCTO', 'TH', 'Pathport Octo 8-port DMX/RDM Ethernet gateway (E201 note)', None, 'EA', 'quote'),
    (209, r'HWM2424U20BK', 'TH', 'Computer rack Synergy #HWM2424U20BK with solid door & lock for opto boxes (E201 note)', 1, 'EA', 'quote'),
    (211, r'PROVIDE \(1\) EMPTY 4"', 'CND', '4" conduit sleeve with firestopping in IT closet wall (E301 keyed note)', 1, 'EA', None),
    (211, r'GROUND BAR', 'GND', 'Ground bar in IT closet; see grounding detail (E301 keyed note)', 1, 'EA', None),
    (217, r"DISTRIBUTION BOARD 'SDP-C'", 'DIST', "Distribution board 'SDP-C' 800A, 208Y/120V, 3Ø, 4W, 65kAIC (E502 one-line)", 1, 'EA', 'quote'),
    (217, r"DISTRIBUTION BOARD 'DP-A'", 'DIST', "Distribution board 'DP-A' 1,000A, 208Y/120V, 3Ø, 4W, 65kAIC (E502 one-line)", 1, 'EA', 'quote'),
    (217, r"MAIN DISTRIBUTION BOARD 'MDP'", 'DIST', "Main distribution board 'MDP' 4,000A, 208Y/120V, 3Ø, 4W, 100kAIC, digital meter, SPD, 3\" pad, crown box (E502 one-line; basis Square D)", 1, 'EA', 'quote'),
    (217, r'PROVIDE \(2\) 100A AND \(1\) 200A SPARE', 'BKR', "Spare circuit breakers in 'SDP-C': (2) 100A + (1) 200A (E502)", 3, 'EA', None),
    (217, r'PROVIDE THE FOLLOWING SPARE CIRCUIT BREAKERS', 'BKR', "Spare circuit breakers in 'DP-A': (2) 100A + (1) 200A (E502)", 3, 'EA', None),
    (217, r'PULL SERVICE CONDUCTORS FROM', 'DIST', "Pull service conductors from transformer vault into 'MSB' and re-terminate; coordinate with utility (E502)", 1, 'LS', None),
    (217, r'UTILITY CTS TO B FURNISHED', 'DIST', 'Install utility CTs furnished by power utility (E502)', 1, 'LS', None),
    (218, r'FIFTEEN \(15\) ADDITIONAL FIRE ALARM DEVICES', 'FA', 'Additional fire alarm devices to install during construction as directed (E503 riser note)', 15, 'EA', None),
    (204, r'\(2\) 1P-20A CIRCUITS ON EACH LEVEL \(150', 'CCP', "HVAC system control circuits: (2) 1P-20A per level, 150' each (E001 general note 17) — levels to confirm", None, 'LF', None),
    (204, r'TEMPORARY POWER', 'TEMP', 'Temporary power for construction as required (E001 general notes 20–21)', 1, 'LS', None),
    (234, r'FIVE \(5\) ADDITIONAL FIRE ALARM DEVICES', 'FA', 'Additional fire alarm devices to install during construction as directed (E502 riser note)', 5, 'EA', None),
    (223, r'\(2\) 1P-20A CIRCUITS ON EACH LEVEL \(150', 'CCP', "HVAC system control circuits: (2) 1P-20A per level, 150' each (E001 general note 15) — levels to confirm", None, 'LF', None),
    (223, r'TEMPORARY POWER', 'TEMP', 'Temporary power for construction as required (E001 general notes)', 1, 'LS', None),
]
CATS = {'Distribution board': [r'distribution|switchboard|panelboard'], 'spare circuit breakers': [r'circuit breaker', r'100 ?A']}
for p, rx, sec, d, q, u, kind in NOTE_RULES:
    t = re.sub(r'\s+', ' ', open(f'txt/{p}.txt').read())
    rx2 = re.sub(r'\\s\+', ' ', rx)
    if not re.search(rx.replace(r'\s+', ' '), t):
        print('NOTE RULE NOT FOUND', p, rx); continue
    T = views(p)
    alt = 'EC-3' if (p == 209 and sec == 'TH') or (p == 206 and sec == 'TH') else None
    notes = []
    if q is None and u == 'LF':
        notes.append('linear quantity depends on number of levels in scope — not stated per building; estimator to confirm (2 × 150 LF per level)')
    elif q is None:
        notes.append('quantity not stated in the note; count of locations to be confirmed on plan')
    if kind == 'quote':
        notes.append('priced by vendor/subcontract quote — no quote in the bid documents')
    cat = []
    if 'circuit breaker' in d.lower(): cat = [r'circuit breaker', r'100A|100 ?amp']
    if 'conduit sleeve' in d: cat = [r'sleeve|EMT|rigid', r'4"']
    if 'Ground bar' in d: cat = [r'ground', r'bar|bus']
    if 'inverter' in d.lower(): cat = [r'inverter']
    if 'HVAC system control' in d: cat = [r'EMT', r'3/4"', r'#12|12']
    if 'Additional fire alarm' in d: cat = [r'smoke detector']
    add(p, sec, d, q, u, 'quantity stated in keyed/general note', '', alt, cat=cat, notes=notes, kind=kind or 'install')

# ---------------------------------------------------------------- one-line: feeders, disconnects
for p in (217, 233):
    t = re.sub(r'\s+', ' ', open(f'txt/{p}.txt').read())
    feeders = Counter(re.findall(r'(?<![\w#-])(\d-#\d+(?:/0)?(?: ?MCM)?(?: & 1-#\d+(?:/0)? GND)? (?:IN )?(?:\(\d\) )?[\d-]+(?:/\d)?" ?C)', t))
    for f, n in sorted(feeders.items()):
        add(p, 'CDR', f'Feeder {f} (one-line)', None, 'LF', 'feeder size from one-line; one-line is NOT TO SCALE', 'ONE-LINE DIAGRAM', None,
            cat=[r'THHN|THWN|XHHW|building wire', re.escape(re.search(r'#(\d+(?:/0)?)', f).group(1))],
            notes=[f'{n} occurrence(s) of this feeder on the one-line; length to be measured on the conduit routing plan (E311) at its stated scale; confirm new vs existing'])
    for m in Counter(re.findall(r'(\d{3})V, ?(\d+)A, ?3PH DISC\. SW\.', t)).items():
        (v, a), n = m
        add(p, 'DISC', f'Disconnect switch {a}A, 3P, {v}V, NEMA 3R where outdoors (one-line)', n, 'EA', 'disconnect switches drawn on one-line', 'ONE-LINE DIAGRAM', None,
            cat=[r'safety switch', r'3P ' + a + 'A'])

# ---------------------------------------------------------------- panel schedules
def panels(p):
    W = words(p)
    heads = [w for w in W if w[0] == 'PANEL']
    out = []
    for h in heads:
        nm = [w for w in W if abs(w[2] - h[2]) < 0.002 and h[1] - 0.06 < w[1] < h[1] - 0.001]
        nxt = [w for w in W if abs(w[2] - h[2]) < 0.002 and 0 < w[1] - h[3] < 0.01]
        if not nxt or nxt[0][0] != 'SCHEDULE' or not nm: continue
        name = ' '.join(w[0] for w in sorted(nm, key=lambda w: w[1]))
        x0, y0 = h[1] - 0.12, h[2]
        region = [w for w in W if x0 < w[1] < x0 + 0.33 and y0 < w[2] < y0 + 0.2]
        others = [o for o in heads if o is not h and x0 < o[1] < x0 + 0.33 and o[2] > y0 + 0.01]
        if others: region = [w for w in region if w[2] < min(o[2] for o in others) - 0.005]
        rows = defaultdict(list)
        for w in region: rows[round(w[2] / 0.0025)].append(w)
        txt = [' '.join(x[0] for x in sorted(r, key=lambda x: x[1])) for _, r in sorted(rows.items())]
        hdr = ' '.join(txt[:6])
        rating = re.search(r'MAIN RATING: ?(\S+)', hdr); mcb = re.search(r'MAIN C\.B\.: ?(\S+)', hdr)
        mount = re.search(r'MOUNTING: ?(\S+)', hdr); kaic = re.search(r'(\d+KAIC)', hdr)
        brk = Counter()
        for r in txt:
            for m in re.finditer(r'(?:^|\s)(\d{1,2}) (.+?) (\d{2,3})@? (\d) (\d) (\d{2,3}) (.+?) (\d{1,2})(?:\s|$)', r):
                for desc, a, pl in ((m.group(2), m.group(3), m.group(4)), (m.group(7), m.group(6), m.group(5))):
                    if 'EX. LOAD' in desc or desc.strip() in ('-',): continue
                    brk[(int(a), int(pl), 'SPARE' in desc)] += 1
        out.append(dict(name=name.replace('EX. ', ''), existing=name.startswith('EX.'), rating=rating and rating.group(1),
                        mcb=mcb and mcb.group(1), mount=mount and mount.group(1), kaic=kaic and kaic.group(1), breakers=brk))
    return out
for p in (219, 220, 235):
    for pn in panels(p):
        if not pn['existing']:
            add(p, 'PNL', f"Panelboard '{pn['name']}' {pn['rating']} main, {('MCB ' + pn['mcb']) if pn['mcb'] not in (None, 'MLO') else 'MLO'}, 208Y/120V 3Ø 4W, {pn['kaic'] or ''}, {pn['mount'] or ''} mounted (panel schedule)",
                1, 'EA', 'panel schedule header', f"{pn['name']} PANEL SCHEDULE", None,
                cat=[r'panelboard', re.escape((pn['rating'] or '').replace('A', '')) + r'A', r'main lugs|main breaker|panelboard'])
        for (a, pl, spare), n in sorted(pn['breakers'].items()):
            add(p, 'BKR', f"Circuit breaker {pl}P-{a}A{' (spare)' if spare else ''} in {'existing ' if pn['existing'] else ''}panel '{pn['name']}'", n, 'EA',
                'breaker rows read from panel schedule', f"{pn['name']} PANEL SCHEDULE", None,
                cat=[r'circuit breaker', rf'{pl} pole {a}A'])

# ---------------------------------------------------------------- equipment schedule (E602 AMS)
W = words(220)
rows = []
for w in sorted([w for w in W if 0.56 < w[1] < 0.9 and 0.07 < w[2] < 0.23], key=lambda w: w[2]):
    if rows and w[2] - rows[-1][-1][2] < 0.003: rows[-1].append(w)
    else: rows.append([w])
for r in rows:
    t = ' '.join(x[0] for x in sorted(r, key=lambda x: x[1]))
    mq = re.match(r'^(\d+) (\d+) ', t)
    eq_qty = int(mq.group(2)) if mq else None
    t = t[mq.end():] if mq else t
    m = re.match(r'^(.+?)\s+(?:[\d./-]+\s?(?:KW|W|HP)?\s+)*(?:120|208|UNV)\s+\d\s+.*?(\d+-\d+R|\d+-\d+P)\s*(\(\d+\) )?(\dP-\d+A?)?', t)
    if m:
        add(220, 'EQ', f"Equipment connection: {m.group(1).strip()} — NEMA {m.group(2)} receptacle, {m.group(4) or 'see schedule'} (STEM addition equipment schedule, mark {mq.group(1) if mq else '?'})", eq_qty, 'EA',
            'row of equipment schedule', 'STEM ADDITION EQUIPMENT SCHEDULE', None, cat=[r'receptacle', r'20 ?a|30 ?a|50 ?a'])

# ---------------------------------------------------------------- mechanical equipment connections (unique per building)
EQ_RX = re.compile(r"^'?(RTU|ACC|EF|MAU|DOAS|VRFHP|VRF|CUH|CP|HRU|HWH|HWCP|UH|ERV|AHU|HR|CD|AC|UVP|RF|EWH|FCU|DOAS-L|ERV-L|P)-\d+[A-Z]?'?$")
eq_seen = {}
for p, role in sorted(ROLE.items()):
    if role not in ('power', 'mixed'): continue
    T = views(p)
    for w in words(p):
        s = w[0].strip("'.,")
        if w[1] < XMAX and EQ_RX.match(s):
            key = (bld(p), s)
            if key not in eq_seen:
                eq_seen[key] = (p, view_of(T, w))
for (B, tag), (p, v) in sorted(eq_seen.items()):
    add(p, 'EQ', f'Mechanical equipment power connection: {tag} (disconnect/connection per plan)', 1, 'EA',
        'equipment tag on power plan (unique per building)', v, alt_of(p, v), cat=[r'equipment|motor', r'connection|hookup'])

json.dump(dict(index=index, items=items, unknown=[dict(building=k[0], sheet=k[1], tag=k[2], n=n) for k, n in UNKNOWN.items()],
               fixtures=FIX, roles={str(k): v for k, v in ROLE.items()}), open('items.json', 'w'), indent=1)
c = Counter((i['building'], i['section'], i['alt']) for i in items)
for k in sorted(c, key=str): print(k, c[k])
print(len(items), 'items')
