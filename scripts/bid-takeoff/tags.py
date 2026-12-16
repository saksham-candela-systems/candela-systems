import re
from words import words
from lines import lines
CIRC=re.compile(r"^'?([A-Z0-9]{1,6})-(\d{1,3})(?:[,&/]\d{1,3})*'?\.?$")
def is_wordy(s): return len(re.sub(r'[^A-Za-z]','',s))>=4
def isolated_tokens(p, xmax=0.875):
    W=[w for w in words(p) if w[1]<xmax]
    out=[]
    for i,w in enumerate(W):
        s=w[0]; h=w[4]-w[2]; cx=(w[1]+w[3])/2; cy=(w[2]+w[4])/2
        # same-row neighbours closer than 0.8 char heights
        near=False; wordy=0
        for j,o in enumerate(W):
            if i==j: continue
            ox=(o[1]+o[3])/2; oy=(o[2]+o[4])/2
            if abs(oy-cy)<h*0.6 and (0<=o[1]-w[3]<h*0.9 or 0<=w[1]-o[3]<h*0.9) and is_wordy(o[0]): near=True
            if abs(ox-cx)<0.02 and abs(oy-cy)<0.012 and is_wordy(o[0]): wordy+=1
        if near or wordy>=4: continue
        out.append(w)
    return out
def views(p):
    T=[]
    for l in lines(p,0.012):
        if abs((l[4]-l[2])-0.0063)<0.0012 and re.search(r'PLAN|DIAGRAM',l[0]) and len(l[0])>12 and 'SCALE' not in l[0]:
            T.append(dict(title=l[0],x=l[1],y=l[2],x2=l[3]))
    return T
def view_of(T,w):
    best=None;bd=9
    for t in T:
        if t['y']<w[2]: continue
        dy=t['y']-w[2]; dx=0 if t['x']-0.06<=w[1]<=t['x']+0.45 else min(abs(w[1]-t['x']),abs(w[1]-t['x2']))
        d=dy+2*dx
        if d<bd: bd=d;best=t
    return best['title'] if best else '(unassigned view)'
