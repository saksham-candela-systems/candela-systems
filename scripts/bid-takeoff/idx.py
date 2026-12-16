import re,json
rows=[]
SH=re.compile(r'\b((?:CC|FE|G|C|L|A|S|M|P|E|T|FA|SV|AV|H|HM|ID)-?\d{1,3}(?:\.\d{1,2})?[A-Z]?)\b')
for p in range(1,240):
    t=open(f'tb/{p}.txt').read()
    lt=open(f'txt/{p}.txt').read()
    words=len(lt.split())
    m=re.search(r'DRAWING NO\.?(.*)',t,re.S)
    tail=m.group(1) if m else t[-600:]
    cands=[c for c in SH.findall(tail) if not re.match(r'^(CC|S)?-?\d',c)]
    bld='AMS' if re.search(r'\bAMS\b',tail) else ('CRES' if re.search(r'CRES|CRE5',tail) else '')
    adds=sorted(set(re.findall(r'ADD(?:ENDUM)?\s*(?:NO\.?|#)?\s*0?([1-3])\b',t+lt,re.I)))
    dates=re.findall(r'\d\d-\d\d-20\d\d',t)
    rows.append(dict(page=p,cands=cands[:4],bld=bld,adds=adds,dates=dates[:3],words=words))
    print(p,cands[:4],bld,adds,dates[:2],words)
json.dump(rows,open('idx_raw.json','w'))
