import re, subprocess, sys, json
FILE = sys.argv[1]
def tsc():
    out = subprocess.run("bunx tsc --noEmit -p . 2>&1", shell=True, capture_output=True, text=True).stdout
    unused, other = [], []
    for line in out.splitlines():
        if not line.startswith(FILE + "("): continue
        m = re.match(re.escape(FILE) + r"\((\d+),(\d+)\): error TS(\d+): (.*)", line)
        code, msg = m.group(3), m.group(4)
        if code in ("6133","6196","6198","6192"):
            n = re.match(r"'([^']*)'", msg)
            unused.append((int(m.group(1)), n.group(1) if n else "", code))
        else:
            other.append(line)
    return unused, other

def stmt_end(lines, start):
    L0 = lines[start]; ind = len(L0) - len(L0.lstrip())
    is_fn = re.match(r"\s*(export\s+)?(async\s+)?function\b", L0) is not None
    for i in range(start, len(lines)):
        L = lines[i]
        if i == start:
            if L.rstrip().endswith(";"): return i
            continue
        if L.strip() == "": continue
        li = len(L) - len(L.lstrip())
        if li == ind and (L.rstrip().endswith(";") or (is_fn and L.strip() == "}")):
            return i
        if li < ind: raise Exception("dedent")
    raise Exception("noend")

def apply(lines, items):
    lines = lines[:]
    for (ln, name, code) in sorted(items, key=lambda e: -e[0]):
        idx = ln - 1; L = lines[idx]
        if code == "6192":
            end = stmt_end(lines, idx); lines[idx:end+1] = []; continue
        if re.match(r"\s*(export\s+)?((const|let|function|async function)\s+" + re.escape(name) + r"\b|type\s+" + re.escape(name) + r"\s*(<[^>]*>)?\s*=)", L) and not re.match(r"\s*(import|type\s+\w+\s*,)", L):
            end = stmt_end(lines, idx); s = idx
            while s > 0 and re.match(r"\s*(/\*\*|\* |\*$|\*/|// )", lines[s-1]): s -= 1
            lines[s:end+1] = []
        else:
            nl = re.sub(r"\b(type\s+)?" + re.escape(name) + r"\b(\s+as\s+\w+)?\s*,\s*", "", L, count=1)
            if nl == L: nl = re.sub(r",?\s*\b(type\s+)?" + re.escape(name) + r"\b(\s+as\s+\w+)?", "", L, count=1)
            lines[idx] = nl
    return lines

base_unused, base_other = tsc()
nbase = len(base_other)
skip = set()
for it in range(60):
    unused, other = tsc()
    cand = [u for u in unused if (u[1], u[2]) not in skip]
    if not cand: break
    lines = open(FILE).read().split("\n")
    batch = cand
    while batch:
        try:
            new = apply(lines, batch)
        except Exception as e:
            new = None
        if new is not None:
            open(FILE, "w").write("\n".join(new))
            u2, o2 = tsc()
            if len(o2) <= nbase:
                print("it", it, "removed", len(batch), flush=True); break
            open(FILE, "w").write("\n".join(lines))
        if len(batch) == 1:
            skip.add((batch[0][1], batch[0][2])); print("skip", batch[0], flush=True); batch = []
        else:
            batch = batch[: len(batch)//2]
print("final skips", skip)
u, o = tsc(); print("unused left", len(u), "other", len(o)); print("\n".join(o[:10]))
