import re, subprocess, sys

FILE = sys.argv[1]

def tsc_errs():
    out = subprocess.run("bunx tsc --noEmit -p . 2>&1", shell=True, capture_output=True, text=True, cwd="/root/app").stdout
    res = []
    for line in out.splitlines():
        if not line.startswith(FILE + "("): continue
        m = re.match(re.escape(FILE) + r"\((\d+),(\d+)\): error TS(6133|6192|6196|6198): '([^']*)'", line)
        if m:
            res.append((int(m.group(1)), int(m.group(2)), m.group(4), m.group(3)))
        elif "TS6133" in line or "TS6192" in line or "TS6198" in line:
            m2 = re.match(re.escape(FILE) + r"\((\d+),(\d+)\)", line)
            res.append((int(m2.group(1)), int(m2.group(2)), "", "allunused"))
        else:
            res.append((-1, 0, line, "other"))
    return res

def stmt_end(lines, start):
    L0 = lines[start]
    ind = len(L0) - len(L0.lstrip())
    is_fn = re.match(r"\s*(export\s+)?(async\s+)?function\b", L0) is not None
    for i in range(start, len(lines)):
        L = lines[i]
        if i > start and L.strip() == "":
            continue
        li = len(L) - len(L.lstrip())
        st = L.rstrip()
        if i == start:
            if st.endswith(";"): return i
            continue
        if li == ind:
            if is_fn and st.strip() == "}": return i
            if st.endswith(";"): return i
    raise Exception("no end for %d" % (start+1))

for it in range(80):
    errs = tsc_errs()
    others = [e for e in errs if e[3] == "other"]
    unused = [e for e in errs if e[3] not in ("other",)]
    if not unused:
        print("done; other errors:", len(others))
        for o in others[:30]: print(o[2])
        break
    lines = open(FILE).read().split("\n")
    done = set()
    for (ln, col, name, code) in sorted(unused, key=lambda e: (-e[0], -e[1])):
        idx = ln - 1
        if idx in done or idx >= len(lines): continue
        L = lines[idx]
        if code == "allunused":
            # whole import declaration unused
            end = stmt_end(lines, idx)
            lines[idx:end+1] = []
            done.add(idx); continue
        decl = re.match(r"\s*(export\s+)?((const|let|function|async function)\s+" + re.escape(name) + r"\b|type\s+" + re.escape(name) + r"\s*(<[^>]*>)?\s*=)", L)
        if decl:
            end = stmt_end(lines, idx)
            s = idx
            while s > 0 and re.match(r"\s*(\*|/\*\*|//|\*/)", lines[s-1]):
                s -= 1
            lines[s:end+1] = []
            done.add(idx)
        else:
            newL = re.sub(r"\b(type\s+)?" + re.escape(name) + r"\b(\s+as\s+\w+)?\s*,\s*", "", L, count=1)
            if newL == L:
                newL = re.sub(r",?\s*\b(type\s+)?" + re.escape(name) + r"\b(\s+as\s+\w+)?", "", L, count=1)
            lines[idx] = newL
            done.add(idx)
    open(FILE, "w").write("\n".join(lines))
    print("iteration", it, "fixed", len(unused))
