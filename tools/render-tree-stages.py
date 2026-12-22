#!/usr/bin/env python3
"""Draw a build guide's levelling tree, stage by stage, as annotated PNGs.

Each picture crops the part of the PoE2 passive tree that stage covers, with
the points you already have, the points to take now (numbered, with arrows
for direction) and a callout arrow on each notable to aim for.

Usage:
  curl -o tree.json https://raw.githubusercontent.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/dev/src/TreeData/1_0/tree.json
  python3 -I tools/render-tree-stages.py tree.json guides/builds/img/plant-oracle/levelling.build.json guides/builds/img/plant-oracle

levelling.build.json is the in-game planner export (passives in point order).
Stages are listed in STAGES below. Needs Pillow and the Inter font.

A 4th argument draws extra stages from a JSON file instead, on top of a
saved tree (see guides/builds/img/plant-oracle/after-85.json).
"""
import json, math, sys
from PIL import Image, ImageDraw, ImageFont

TREE = json.load(open(sys.argv[1]))
BUILD = json.load(open(sys.argv[2]))
OUT = sys.argv[3]
N = TREE['nodes']; G = TREE['groups']; C = TREE['constants']
R = C['orbitRadii']; ANG = C['orbitAnglesByOrbit']
NAMES = {'Relentless Vindicator': 'Guardian of the Wilds', 'Bolstering Presence': 'Harbinger of Disaster'}

def pos(k):
    v = N[k]; g = G[v['group'] - 1]
    if v.get('orbit', 0) == 0: return g['x'], g['y']
    a = ANG[v['orbit']][v['orbitIndex']]; r = R[v['orbit']]
    return g['x'] + r * math.sin(a), g['y'] - r * math.cos(a)

def drawable(k):
    v = N.get(k)
    return v and 'group' in v and not v.get('ascendancyName') and not v.get('isOnlyImage') and v.get('name')

P = {k: pos(k) for k in N if drawable(k)}
adj = {k: set() for k in P}
for k in P:
    for c in N[k].get('connections', []):
        o = str(c['id'])
        if o in P:
            adj[k].add(o); adj[o].add(k)
sid = {v.get('stringId'): k for k, v in N.items()}
order = [sid[p['id']] for p in BUILD['passives']]
START = '61525'

STAGES = [
    ('act1', 1, 18, 'Points 1-18 · Act 1', ['61444', '49363']),
    ('act2', 19, 37, 'Points 19-37 · Act 2', None),
    ('act3-aspiring-genius', 38, 41, 'Points 38-41 · Act 3: Aspiring Genius', None),
    ('act3-ossification', [*range(42, 52), 53, 54], None, 'Points 42-51, 53-54 · Act 3: Ossification and Shredding Force', None),
    ('act3-radial-force', [52], None, 'Point 52 · Act 3: Radial Force (one-point detour)', None),
    ('act4', 55, 63, 'Points 55-63 · Act 4: Excruciation, then attributes', None),
    ('act5-6', 64, 80, 'Points 64-80 · Acts 5 and 6', None),
]

BG = (31, 30, 28); DIM_N = (74, 71, 66); DIM_L = (52, 50, 47)
OLD = (150, 138, 108); NEW = (230, 133, 95); GOLD = (255, 210, 122); TXT = (236, 230, 218); SUB = (170, 162, 150)
F = lambda s, b=False: ImageFont.truetype('/usr/share/fonts/opentype/inter/Inter-%s.otf' % ('SemiBold' if b else 'Medium'), s)

def size(k):
    v = N[k]
    return 30 if v.get('isKeystone') else 22 if v.get('isNotable') else 11

def render(slug, a, b, title, targets):
    pts_ = list(range(a, b + 1)) if b else a
    new = [order[i - 1] for i in pts_]; old = {order[i] for i in range(pts_[0] - 1)} | {order[i - 1] for i in range(1, max(pts_)) if i not in pts_} | {START}
    draw(slug, new, pts_, old, title, targets)


def draw(slug, new, pts_, old, title, targets, labels=None, word='Point'):
    num = {k: p for k, p in zip(new, pts_)}
    lab_ = dict(zip(new, labels)) if labels else {k: str(p) for k, p in num.items()}
    if targets is None: targets = [k for k in new if N[k].get('isNotable') or N[k].get('isKeystone') or N[k].get('isJewelSocket') or N[k]['name'] == 'Jewel Socket']
    # where this stage starts: the earlier node the first new node hangs off
    parent = {}
    for k in new:
        cands = [o for o in adj[k] if o in old or (o in num and num[o] < num[k])]
        parent[k] = min(cands, key=lambda o: num.get(o, 0)) if cands else None
    entry = parent[new[0]]
    pts = [P[k] for k in new] + [P[entry]]
    x0 = min(p[0] for p in pts); x1 = max(p[0] for p in pts); y0 = min(p[1] for p in pts); y1 = max(p[1] for p in pts)
    pad = 520
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad
    W = 1100; HMAX = 1150
    s = min(W / (x1 - x0), HMAX / (y1 - y0), 0.26)
    xe = (W / s - (x1 - x0)) / 2; x0 -= xe; x1 += xe
    H = max(560, int((y1 - y0) * s))
    ye = (H / s - (y1 - y0)) / 2; y0 -= ye; y1 += ye
    SS = 2; top = 70; bot = 70
    img = Image.new('RGB', (W * SS, (H + top + bot) * SS), BG)
    d = ImageDraw.Draw(img)
    def xy(k):
        x, y = P[k]; return ((x - x0) * s) * SS, ((y - y0) * s + top) * SS
    inview = [k for k in P if x0 - 200 <= P[k][0] <= x1 + 200 and y0 - 200 <= P[k][1] <= y1 + 200]
    def edge(k, o, col, w):
        v, u = N[k], N[o]
        if v['group'] == u['group'] and v.get('orbit') == u.get('orbit') and v.get('orbit', 0) > 0:
            g = G[v['group'] - 1]; r = R[v['orbit']] * s * SS
            cx, cy = (g['x'] - x0) * s * SS, ((g['y'] - y0) * s + top) * SS
            a1 = math.degrees(ANG[v['orbit']][v['orbitIndex']]) - 90; a2 = math.degrees(ANG[u['orbit']][u['orbitIndex']]) - 90
            if (a2 - a1) % 360 > 180: a1, a2 = a2, a1
            d.arc([cx - r, cy - r, cx + r, cy + r], a1, a2, fill=col, width=w)
        else:
            d.line([xy(k), xy(o)], fill=col, width=w)
    seen = set()
    for k in inview:
        for o in adj[k]:
            if (o, k) in seen: continue
            seen.add((k, o))
            if k in old and o in old: edge(k, o, OLD, 5 * SS)
            elif not ((k in num or k in old) and (o in num or o in old) and (parent.get(k) == o or parent.get(o) == k)):
                edge(k, o, DIM_L, 3 * SS)
    for k in new:
        edge(parent[k], k, NEW, 8 * SS)
    # direction chevrons on the new path
    for k in new:
        (ax, ay), (bx, by) = xy(parent[k]), xy(k)
        L = math.hypot(bx - ax, by - ay)
        v, u = N[k], N[parent[k]]
        if L < 60 * SS or (v['group'] == u['group'] and v.get('orbit') == u.get('orbit') and v.get('orbit', 0) > 0): continue
        ux, uy = (bx - ax) / L, (by - ay) / L; mx, my = (ax + bx) / 2, (ay + by) / 2
        h = 11 * SS
        d.polygon([(mx + ux * h, my + uy * h), (mx - ux * h - uy * h, my - uy * h + ux * h), (mx - ux * h + uy * h, my - uy * h - ux * h)], fill=(255, 236, 214))
    for k in inview:
        x, y = xy(k); r = size(k) * s * 3.2 * SS if False else size(k) * SS * 0.75
        if k in num: col, out = NEW, (255, 236, 214)
        elif k in old: col, out = OLD, (200, 188, 160)
        else: col, out = DIM_N, (95, 91, 85); r *= 0.7
        if N[k].get('classesStart'): r = 18 * SS; col = OLD if k in old else DIM_N
        d.ellipse([x - r, y - r, x + r, y + r], fill=col, outline=out, width=2 * SS)
    # point numbers, placed where they don't cover another label or a path node
    fn = F(21 * SS, True)
    taken = []
    def clear(r):
        if any(not (r[2] < o[0] or r[0] > o[2] or r[3] < o[1] or r[1] > o[3]) for o in taken): return False
        for o in new + [e for e in old if e in P]:
            ox, oy = xy(o); rr = size(o) * SS * 0.75 + 3 * SS
            if r[0] - rr < ox < r[2] + rr and r[1] - rr < oy < r[3] + rr: return False
        return True
    # entry markers: every place this stage branches off what you already have
    entries = []
    for k in new:
        if parent[k] in old and parent[k] not in entries: entries.append(parent[k])
    fb = F(21 * SS, True)
    for e in entries:
        ex_, ey_ = xy(e)
        lab = 'Start at your class start' if e == START else ('Start here' if len(entries) == 1 else 'Branch off here')
        if e != START and (N[e].get('isNotable') or N[e].get('isKeystone')):
            lab += ': ' + NAMES.get(N[e]['name'], N[e]['name'])
        bb = d.textbbox((0, 0), lab, font=fb); lw = bb[2] - bb[0]; lh = bb[3] - bb[1]
        def spot(cx, cy):
            return min(max(cx - lw / 2, 16 * SS), W * SS - lw - 16 * SS), cy - lh / 2
        def free(lx, ly):
            r = (lx - 14 * SS, ly - 12 * SS, lx + lw + 14 * SS, ly + lh + 14 * SS)
            if r[1] < top * SS or r[3] > img.height - bot * SS: return False
            return not any(r[0] < xy(o)[0] < r[2] and r[1] < xy(o)[1] < r[3] for o in new)
        opts = [spot(ex_, ey_ + 40 * SS), spot(ex_, ey_ - 40 * SS),
                spot(ex_ - lw / 2 - 40 * SS, ey_), spot(ex_ + lw / 2 + 40 * SS, ey_),
                spot(ex_, ey_ + 70 * SS), spot(ex_, ey_ - 70 * SS)]
        lx, ly = next((o for o in opts if free(*o)), opts[0])
        d.ellipse([ex_ - 26 * SS, ey_ - 26 * SS, ex_ + 26 * SS, ey_ + 26 * SS], outline=TXT, width=3 * SS)
        d.rounded_rectangle([lx - 8 * SS, ly - 6 * SS, lx + lw + 8 * SS, ly + lh + 8 * SS], 6 * SS, fill=(20, 19, 18), outline=TXT, width=2 * SS)
        d.text((lx, ly - bb[1]), lab, font=fb, fill=TXT)
        taken.append((lx - 8 * SS, ly - 6 * SS, lx + lw + 8 * SS, ly + lh + 8 * SS)); taken.append((ex_ - 20 * SS, ey_ - 20 * SS, ex_ + 20 * SS, ey_ + 20 * SS))
    for k in new:
        if k in targets: continue
        x, y = xy(k); t = lab_[k]
        bb = d.textbbox((0, 0), t, font=fn); tw, th = bb[2] - bb[0], bb[3] - bb[1]
        bw, bh = tw + 8 * SS, th + 8 * SS
        best = None
        for dist in (13, 20, 28):
            for ang in (-45, -135, 45, 135, 0, 180, -90, 90):
                cx = x + math.cos(math.radians(ang)) * (dist * SS + bw / 2); cy = y + math.sin(math.radians(ang)) * (dist * SS + bh / 2)
                r = (cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2)
                if clear(r): best = r; break
            if best: break
        r = best or (x + 12 * SS, y - 12 * SS - bh, x + 12 * SS + bw, y - 12 * SS)
        taken.append(r)
        d.rounded_rectangle(r, 5 * SS, fill=(20, 19, 18))
        d.text((r[0] + 4 * SS, r[1] + 4 * SS - bb[1]), t, font=fn, fill=TXT)
    # names of notables you already have, so you can find your way on the real tree
    fo = F(19 * SS)
    for k in inview:
        if k not in old or not (N[k].get('isNotable') or N[k].get('isKeystone')): continue
        x, y = xy(k); t = NAMES.get(N[k]['name'], N[k]['name'])
        bb = d.textbbox((0, 0), t, font=fo); tw, th = bb[2] - bb[0], bb[3] - bb[1]
        for oy in (size(k) * SS + 6 * SS, -size(k) * SS - th - 12 * SS):
            r = (x - tw / 2 - 5 * SS, y + oy, x + tw / 2 + 5 * SS, y + oy + th + 8 * SS)
            if r[0] > 0 and r[2] < W * SS and r[1] > top * SS and r[3] < img.height - bot * SS and clear(r): break
        else: continue
        taken.append(r)
        d.rounded_rectangle(r, 4 * SS, fill=(26, 25, 23))
        d.text((r[0] + 5 * SS, r[1] + 4 * SS - bb[1]), t, font=fo, fill=(190, 180, 158))
    # target callouts with arrows
    fl = F(27 * SS, True); fs = F(19 * SS)
    cx_all = sum(xy(k)[0] for k in new) / len(new); cy_all = sum(xy(k)[1] for k in new) / len(new)
    boxes = []
    for k in targets:
        x, y = xy(k)
        name = NAMES.get(N[k]['name'], N[k]['name'])
        sub = '%s %s · aim here' % (word, lab_[k])
        bb = d.textbbox((0, 0), name, font=fl); tw = bb[2] - bb[0]; th = bb[3] - bb[1]
        sb = d.textbbox((0, 0), sub, font=fs); bw = max(tw, sb[2] - sb[0]) + 20 * SS; bh = th + (sb[3] - sb[1]) + 26 * SS
        base = math.atan2(y - cy_all, x - cx_all)
        best = None
        for dist in (90, 120, 150, 190, 240):
            for j in range(16):
                ang = base + (j + 1) // 2 * (0.4 if j % 2 else -0.4)
                bx = x + math.cos(ang) * dist * SS - bw / 2; by = y + math.sin(ang) * dist * SS - bh / 2
                rect = (bx, by, bx + bw, by + bh)
                if rect[0] < 8 * SS or rect[2] > W * SS - 8 * SS or rect[1] < top * SS or rect[3] > img.height - bot * SS: continue
                if any(not (rect[2] < o[0] or rect[0] > o[2] or rect[3] < o[1] or rect[1] > o[3]) for o in boxes + taken): continue
                if any(rect[0] - 30*SS < xy(o)[0] < rect[2] + 30*SS and rect[1] - 22*SS < xy(o)[1] < rect[3] + 22*SS for o in new + list(old & set(inview))): continue
                bcx, bcy = bx + bw / 2, by + bh / 2
                def segd(px, py):
                    vx, vy = x - bcx, y - bcy; L2 = vx * vx + vy * vy or 1
                    t = max(0, min(1, ((px - bcx) * vx + (py - bcy) * vy) / L2))
                    return math.hypot(px - bcx - t * vx, py - bcy - t * vy)
                if any(segd(*xy(o)) < 16 * SS for o in new if o != k): continue
                best = rect; break
            if best: break
        rect = best or (8 * SS, top * SS, 8 * SS + bw, top * SS + bh)
        boxes.append(rect)
        # arrow from box edge to node
        bcx, bcy = (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2
        vx, vy = x - bcx, y - bcy; vl = math.hypot(vx, vy) or 1; ux, uy = vx / vl, vy / vl
        t0 = min(abs((bw / 2) / ux) if ux else 1e9, abs((bh / 2) / uy) if uy else 1e9)
        sx, sy = bcx + ux * t0, bcy + uy * t0
        nr = size(k) * SS * 0.75 + 6 * SS
        ex, ey = x - ux * nr, y - uy * nr
        d.line([(sx, sy), (ex - ux * 14 * SS, ey - uy * 14 * SS)], fill=GOLD, width=5 * SS)
        h = 16 * SS
        d.polygon([(ex, ey), (ex - ux * h - uy * h * 0.6, ey - uy * h + ux * h * 0.6), (ex - ux * h + uy * h * 0.6, ey - uy * h - ux * h * 0.6)], fill=GOLD)
        d.ellipse([x - nr, y - nr, x + nr, y + nr], outline=GOLD, width=4 * SS)
        d.rounded_rectangle(rect, 8 * SS, fill=(44, 40, 34), outline=GOLD, width=2 * SS)
        d.text((rect[0] + 10 * SS, rect[1] + 8 * SS - bb[1]), name, font=fl, fill=GOLD)
        d.text((rect[0] + 10 * SS, rect[1] + 14 * SS + th - sb[1]), sub, font=fs, fill=SUB)
    # title + legend
    d.rectangle([0, 0, W * SS, top * SS - 10 * SS], fill=BG)
    d.text((18 * SS, 16 * SS), title, font=F(32 * SS, True), fill=TXT)
    ly = img.height - 44 * SS; lx = 18 * SS
    d.rectangle([0, ly - 14 * SS, W * SS, img.height], fill=BG)
    for col, t in [(OLD, 'Already taken'), (NEW, 'Take now (number = point order, arrows show direction)'), (GOLD, 'Notable to aim for')]:
        d.ellipse([lx, ly, lx + 18 * SS, ly + 18 * SS], fill=col)
        d.text((lx + 26 * SS, ly - 2 * SS), t, font=F(21 * SS), fill=SUB)
        lx += (26 + 16) * SS + d.textlength(t, font=F(21 * SS))
    img = img.resize((W, H + top + bot), Image.LANCZOS)
    img = img.quantize(colors=96, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    img.save(f'{OUT}/{slug}.png')
    print(slug, img.size)

if len(sys.argv) > 4:
    # Extra stages from a JSON file: {"allocated": [node ids you already have],
    # "stages": [{"slug", "title", "nodes": [ids in click order], "labels": [..]}]}
    extra = json.load(open(sys.argv[4]))
    have = {str(k) for k in extra['allocated']} | {START}
    for st in extra['stages']:
        ids = [str(k) for k in st['nodes']]
        draw(st['slug'], ids, list(range(1, len(ids) + 1)), have, st['title'], None,
             st.get('labels'), st.get('word', 'Level'))
else:
    for st in STAGES: render(*st)
