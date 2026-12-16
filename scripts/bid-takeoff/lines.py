from words import words
def lines(p,gap=0.012):
    w=sorted(words(p),key=lambda x:(round(x[2],3),x[1]))
    rows=[]
    for t in w:
        for r in rows:
            l=r[-1]
            if abs(l[2]-t[2])<0.002 and 0<=t[1]-l[3]<gap and abs((l[4]-l[2])-(t[4]-t[2]))<0.002:
                r.append(t);break
        else: rows.append([t])
    return [(' '.join(x[0] for x in r),r[0][1],r[0][2],r[-1][3],r[0][4]) for r in rows]
