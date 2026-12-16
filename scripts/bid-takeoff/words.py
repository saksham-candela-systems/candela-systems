import re,html
def words(p):
    t=open(f'bb/{p}.html').read()
    pw,ph=map(float,re.search(r'<page width="([\d.]+)" height="([\d.]+)"',t).groups())
    out=[]
    for m in re.finditer(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</word>',t):
        a,b,c,d=(float(x) for x in m.groups()[:4])
        out.append((html.unescape(m.group(5)),a/pw,b/ph,c/pw,d/ph))
    return out
