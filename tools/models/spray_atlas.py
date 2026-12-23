# The trees' leaf atlas: foliage sprays laid out from photo-scanned leaves (docs/vegetation-realism.md).
#
#   python tools/models/spray_atlas.py <scans_dir> tools/models/leaf-src/oak-birch-2026-11.webp data/textures      (numpy, scipy, Pillow)
#
# scans_dir holds Poly Haven maps (CC0) by asset id: shrub_01 and shrub_03 {Diffuse,Alpha,nor_gl}_2k, pine_tree_01
# {twig_diff,twig_alpha,twig_nor_gl}_4k. The oak leaves are cut out of the earlier atlas (tools/models/leaf_atlas.py, from ambientCG LeafSet016, CC0).
#
# 4 × 4 cells of 1024: rows pine, oak, birch, hazel; four sprays each. A spray is a real-size piece of branch: a
# woody stem, side shoots, leaves along them, each leaf turned and tilted on its own and shading the ones behind it.
#   leaf-sprays.webp          albedo (sRGB) + cut-out
#   ground-ferns.webp         three fern fronds of 512 (green, young, dead) for render/groundAtlas.js: scanned fronds
#                             (Poly Haven fern_02 {Diffuse,Alpha}_2k) set as the leaflets of a woodland fern
#   leaf-sprays-surface.webp  rg = normal xy in card space, b = thickness (veins, twigs)
# Card frame (world/trees/generator.js spray()): u right, v up, the stem comes in at (0.5, 0.04).

import sys, os, math
import numpy as np
from PIL import Image
from scipy import ndimage as nd

SRC, OLD, OUT = sys.argv[1:4]      # (a fourth argument, ferns, stops after the ferns)
CELL, SS = 1024, 2
N = CELL * SS
rng = np.random.default_rng(20261223)
U = lambda a, b: float(rng.uniform(a, b))

s2l = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
l2s = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 1e-9) ** (1 / 2.4) - 0.055)
load = lambda p, m: np.asarray(Image.open(p).convert(m), np.float32) / 255

def cut(col, alpha, nor, boxmin, keep, up=None):
    """The separate leaves of a scan sheet, each turned stem down, tip up: dicts of linear colour, alpha, normal."""
    lab, n = nd.label(alpha > 0.5); out = []
    for i, sl in enumerate(nd.find_objects(lab)):
        h, w = sl[0].stop - sl[0].start, sl[1].stop - sl[1].start
        if h * w < boxmin: continue
        y, x = np.nonzero(lab[sl] == i + 1)
        c = col[sl][y, x].mean(0)
        if not keep(c, h, w, len(y)): continue
        a = np.where(lab[sl] == i + 1, alpha[sl], 0)
        L = {'col': col[sl], 'a': a, 'nor': nor[sl] if nor is not None else None}
        if up is None:
            # Long axis upright; the stem's end is the narrower one.
            p = np.stack([x - x.mean(), y - y.mean()]); ev, V = np.linalg.eigh(p @ p.T); ax = V[:, 1]
            ang = math.degrees(math.atan2(ax[0], ax[1]))
            rot = lambda im, cv: nd.rotate(im, -ang, reshape=True, order=1, cval=cv, axes=(0, 1))
            L['a'] = rot(L['a'], 0); L['col'] = rot(L['col'], 0)
            if L['nor'] is not None:                                       # (the map turns, and so do its vectors)
                q = rot(L['nor'], 0); t = math.radians(ang); L['nor'] = np.dstack([q[..., 0] * math.cos(t) - q[..., 1] * math.sin(t), q[..., 0] * math.sin(t) + q[..., 1] * math.cos(t), q[..., 2]])
            yy, xx = np.nonzero(L['a'] > 0.5); b = (slice(yy.min(), yy.max() + 1), slice(xx.min(), xx.max() + 1))
            L['a'], L['col'] = L['a'][b], L['col'][b]; L['nor'] = L['nor'][b] if L['nor'] is not None else None; m = L['a'] > 0.5; q = max(2, m.shape[0] // 5)
            if m[:q].sum() < m[-q:].sum():
                L['a'], L['col'] = L['a'][::-1, ::-1], L['col'][::-1, ::-1]
                if L['nor'] is not None: L['nor'] = L['nor'][::-1, ::-1] * np.array([-1, -1, 1], np.float32)
        m = L['a'] > 0.6; m &= L['col'].sum(-1) > 0.4 * L['col'][m].sum(-1).mean()        # (dark remnants of twig aren't leaf)
        # Colour bled outwards, so no dark or background fringe is sampled at the edge.
        idx = nd.distance_transform_edt(~nd.binary_erosion(m, iterations=2), return_distances=False, return_indices=True)
        L['col'] = L['col'][tuple(idx)]; L['mean'] = L['col'][m].mean(0); out.append(L)
    return out

def sheet(d, c, a, n, res):
    p = lambda k, e: f'{SRC}/{d}/{k}_{res}.{e}'
    return s2l(load(p(c, 'jpg'), 'RGB')), load(p(a, 'png'), 'L'), load(p(n, 'jpg'), 'RGB') * 2 - 1

def traced(d, polys):
    """Leaves cut from a sheet along hand-drawn outlines (0..1024 sheet px): the sheet's own cut-out has stray scraps joined on."""
    from PIL import ImageDraw
    col, alpha, nor = sheet(d, 'Diffuse', 'Alpha', 'nor_gl', '2k'); L = []
    for P in polys:
        m = Image.new('L', (2048, 2048)); ImageDraw.Draw(m).polygon([(x * 2, y * 2) for x, y in P], fill=255); a = np.where(np.asarray(m) > 0, alpha, 0)
        lab, _ = nd.label(a > 0.5); big = np.argmax(np.bincount(lab.ravel())[1:]) + 1; a = np.where(nd.binary_dilation(lab == big, iterations=2), a, 0)
        L += cut(col, a, nor, 20000, lambda c, h, w, n: n > 9000, up=True)
    return L
S1 = traced('shrub_01', [
    [(585, 15), (640, 55), (694, 175), (706, 285), (652, 332), (608, 360), (596, 364), (582, 358), (500, 324), (446, 275), (450, 235), (478, 165), (540, 55)],
    [(805, 126), (852, 162), (907, 262), (892, 292), (848, 336), (836, 336), (788, 295), (760, 265), (766, 200)],
    [(343, 415), (398, 480), (443, 560), (487, 655), (472, 682), (380, 772), (362, 772), (222, 692), (203, 650), (212, 600), (243, 530), (288, 480)],
    [(880, 400), (908, 450), (938, 540), (950, 625), (928, 657), (844, 717), (830, 717), (742, 660), (725, 610), (743, 570), (808, 480)],
    [(650, 722), (678, 780), (685, 830), (667, 892), (640, 895), (588, 882), (590, 820)]])
S3 = traced('shrub_03', [
    [(388, 118), (470, 165), (525, 250), (518, 308), (482, 338), (438, 336), (430, 338), (385, 358), (330, 315), (322, 240), (350, 180)],
    [(170, 314), (260, 390), (320, 520), (318, 560), (268, 598), (196, 618), (180, 618), (100, 622), (34, 570), (28, 510), (70, 410)],
    [(538, 385), (590, 440), (606, 520), (596, 552), (556, 566), (540, 562), (492, 552), (470, 520), (480, 450)],
    [(603, 614), (690, 670), (768, 790), (766, 840), (725, 890), (645, 900), (625, 908), (540, 912), (488, 850), (492, 770), (550, 680)]])
old = np.asarray(Image.open(OLD).convert('RGBA'), np.float32) / 255
OAK = []
for k in range(4):
    c = old[:1024, k * 1024:(k + 1) * 1024]; big = np.asarray(Image.fromarray((c * 255).astype(np.uint8), 'RGBA').resize((3072, 3072), Image.LANCZOS), np.float32) / 255
    a = big[..., 3]; body = nd.binary_opening(a > 0.5, iterations=7)          # the thin twigs fall away
    a = np.where(nd.binary_dilation(body, iterations=5), np.clip((a - 0.5) * 3 + 0.5, 0, 1), 0)
    OAK += cut(s2l(big[..., :3]), a, None, 12000, lambda c, h, w, n: 9000 < n < 48000 and 0.38 < n / (h * w) and max(h, w) < 480)
PINE = cut(*sheet('pine_tree_01', 'twig_diff', 'twig_alpha', 'twig_nor_gl', '4k'), 200000, lambda c, h, w, n: 0.12 < n / (h * w) < 0.62 and max(h, w) < 2400 and min(h, w) > 500, up=None)
print('leaves cut:', 'birch', len(S1), 'hazel', len(S3), 'oak', len(OAK), 'pine shoots', len(PINE))
assert S1 and S3 and len(OAK) >= 3 and PINE

def bil(im, y, x):
    h, w = im.shape[:2]; x = np.clip(x, 0, w - 1.001); y = np.clip(y, 0, h - 1.001); x0 = x.astype(int); y0 = y.astype(int); fx, fy = x - x0, y - y0
    if im.ndim == 3: fx, fy = fx[..., None], fy[..., None]
    return (im[y0, x0] * (1 - fx) + im[y0, x0 + 1] * fx) * (1 - fy) + (im[y0 + 1, x0] * (1 - fx) + im[y0 + 1, x0 + 1] * fx) * fy

class Canvas:
    def __init__(s):
        s.c = np.zeros((N, N, 3), np.float32); s.a = np.zeros((N, N), np.float32); s.n = np.zeros((N, N, 3), np.float32); s.n[..., 2] = 1; s.t = np.zeros((N, N), np.float32)
    def over(s, sl, col, a, nor, th, shade=0.0, soft=7):
        if shade > 0:
            # The leaf's own shade on what lies behind it, soft and a little below.
            g = nd.gaussian_filter(np.pad(a, 24), soft); y0, x0 = sl[0].start - 24 + 8, sl[1].start - 24
            Y = slice(max(y0, 0), min(y0 + g.shape[0], N)); X = slice(max(x0, 0), min(x0 + g.shape[1], N))
            if Y.stop > Y.start and X.stop > X.start: s.c[Y, X] *= 1 - shade * g[Y.start - y0:Y.stop - y0, X.start - x0:X.stop - x0, None]
        A = a[..., None]
        s.c[sl] = s.c[sl] * (1 - A) + col * A; s.n[sl] = s.n[sl] * (1 - A) + nor * A; s.t[sl] = s.t[sl] * (1 - a) + th * a; s.a[sl] = s.a[sl] + (1 - s.a[sl]) * a
    def leaf(s, L, x, y, ang, length, tint, roll=0.0, pitch=0.0, shade=0.48, keep=0.6, thick=0.25):
        """Paste a leaf: stem at (x, y) in 0..1 (v up), pointing along ang (0 = up, + to the right), foreshortened by its tilt."""
        h, w = L['a'].shape; ln = length * N * math.cos(pitch); wd = length * N * w / h * math.cos(roll)
        px, py = x * N, (1 - y) * N; d = np.array([math.sin(ang), -math.cos(ang)]); r = np.array([math.cos(ang), math.sin(ang)])
        pts = [np.array([px, py]) + d * ln * f + r * wd * (g - 0.5) for f in (0, 1) for g in (0, 1)]
        x0, y0 = [int(max(0, math.floor(min(p[i] for p in pts)) - 1)) for i in (0, 1)]; x1, y1 = [int(min(N, math.ceil(max(p[i] for p in pts)) + 2)) for i in (0, 1)]
        if x1 - x0 < 3 or y1 - y0 < 3: return
        X, Y = np.meshgrid(np.arange(x0, x1) + 0.5 - px, np.arange(y0, y1) + 0.5 - py)
        f = (X * d[0] + Y * d[1]) / ln; g = (X * r[0] + Y * r[1]) / wd + 0.5
        g = g + 0.10 * math.sin(roll * 3 + 1) * f * f                                  # the blade curves a little to one side
        ins = (f >= 0) & (f <= 1) & (g >= 0) & (g <= 1)
        # (minified: sample the source blurred to its new size)
        k = max(1, int(h / max(ln, 1) / 1.4)); src = L.setdefault('mips', {})
        if k not in src:
            z = lambda im: im[:h // k * k, :w // k * k].reshape(h // k, k, w // k, k, -1).mean((1, 3)) if k > 1 else im.reshape(h, w, -1)
            src[k] = (z(L['col']), z(L['a'])[..., 0], z(L['nor']) if L['nor'] is not None else None)
        C, A, Nm = src[k]; hh, ww = A.shape; sy, sx = (1 - f) * (hh - 1), g * (ww - 1)
        a = np.where(ins, bil(A, sy, sx), 0); rel = bil(C, sy, sx) / L['mean']; lum = rel @ np.array([0.25, 0.65, 0.10], np.float32)
        col = np.clip((lum[..., None] * (1 - keep) + rel * keep) * np.asarray(tint, np.float32), 0.001, 0.7)
        nt = bil(Nm, sy, sx) if Nm is not None else np.zeros(a.shape + (3,), np.float32)
        side = (g - 0.5) * 2
        nx = nt[..., 0] * 0.8 + math.sin(roll) + side * 0.30; nup = nt[..., 1] * 0.8 + math.sin(pitch) * (0.3 + f)
        n3 = np.stack([nx * r[0] + nup * d[0], -(nx * r[1] + nup * d[1]), np.ones_like(nx)], -1); n3 /= np.linalg.norm(n3, axis=-1, keepdims=True)
        rib = np.exp(-(side / 0.10) ** 2)
        s.over((slice(y0, y1), slice(x0, x1)), col, a.astype(np.float32), n3, np.clip(thick + 0.45 * rib, 0, 1), shade)
    def twig(s, P, r0, r1, tint):
        """A woody shoot along points P (0..1, v up), radius r0 → r1 (0..1)."""
        P = np.array(P); q = [np.array([p[0] * N, (1 - p[1]) * N]) for p in P]
        lo = np.floor(np.min(q, 0) - r0 * N - 3).astype(int).clip(0, N - 1); hi = np.ceil(np.max(q, 0) + r0 * N + 3).astype(int).clip(1, N)
        X, Y = np.meshgrid(np.arange(lo[0], hi[0]) + 0.5, np.arange(lo[1], hi[1]) + 0.5); best = np.full(X.shape, 1e9); off = np.zeros(X.shape); T = np.zeros(X.shape); rad = np.ones(X.shape)
        for i in range(len(q) - 1):
            e = q[i + 1] - q[i]; L2 = max(e @ e, 1e-6); t = np.clip(((X - q[i][0]) * e[0] + (Y - q[i][1]) * e[1]) / L2, 0, 1)
            dx, dy = X - q[i][0] - t * e[0], Y - q[i][1] - t * e[1]; ds = np.hypot(dx, dy); m = ds < best
            sg = np.sign(e[0] * dy - e[1] * dx); best[m] = ds[m]; off[m] = (ds * sg)[m]; T[m] = ((i + t) / (len(q) - 1))[m]
        rad = np.maximum((r0 + (r1 - r0) * T) * N, 1.1); a = np.clip(rad - best + 0.5, 0, 1); k = np.clip(off / rad, -1, 1)
        nz = nd.gaussian_filter(rng.normal(size=X.shape), (3, 3)); nz /= nz.std() + 1e-6
        col = np.asarray(tint, np.float32) * (0.95 - 0.35 * k * k + 0.10 * nz)[..., None]
        e = q[-1] - q[0]; e = e / (np.linalg.norm(e) + 1e-6); n3 = np.stack([-e[1] * k, -e[0] * k, np.sqrt(1.05 - k * k)], -1)
        s.over((slice(lo[1], hi[1]), slice(lo[0], hi[0])), np.clip(col, 0.002, 0.6), a.astype(np.float32), n3, np.ones_like(a), 0.0)
    def done(s):
        d = lambda im: im.reshape(CELL, SS, CELL, SS, -1).mean((1, 3)); A = d(s.a[..., None]); w = np.maximum(A, 1e-4)
        c, n, t = d(s.c * s.a[..., None]) / w, d(s.n * s.a[..., None]) / w, d((s.t * s.a)[..., None]) / w
        m = A[..., 0] > 0.25; i = nd.distance_transform_edt(~m, return_distances=False, return_indices=True)   # bleed under the cut-out
        c, n, t = c[tuple(i)], n[tuple(i)], t[tuple(i)]; n /= np.linalg.norm(n, axis=-1, keepdims=True) + 1e-6
        return c, A[..., 0], n, t[..., 0]

pick = lambda l: l[int(rng.integers(len(l)))]
def curve(x, y, ang, length, bend, n=9):
    P = [(x, y)]
    for i in range(n): x += math.sin(ang) * length / n; y += math.cos(ang) * length / n; P.append((x, y)); ang += bend / n
    return P, ang
def along(P, t):
    f = t * (len(P) - 1); i = min(int(f), len(P) - 2); a, b = P[i], P[i + 1]; k = f - i
    return a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, math.atan2(b[0] - a[0], b[1] - a[1])

def broad(leaves, tone, wood, shoots, slen, ll, gap, rosette, droop, spread, yellow=0.035):
    """A broadleaf spray. Everything is planned first, then painted from the back layer to the front."""
    cv = Canvas(); stem, _ = curve(0.5, 0.03, U(-0.10, 0.10), 0.80, U(-0.25, 0.25)); S = [(stem, 0.0070, 0.0020, 1.0)]
    n = int(rng.integers(shoots[0], shoots[1] + 1)); sd = 1 if U(0, 1) < 0.5 else -1
    for k in range(n):
        t = 0.12 + 0.82 * (k + U(-0.2, 0.2)) / n; x, y, a = along(stem, max(0.05, t)); sd = -sd
        l = slen * (1.12 - 0.62 * abs(t - 0.36)) * U(0.82, 1.15); a2 = a + sd * spread * U(0.8, 1.25) * (1.15 - 0.5 * t)
        P, e = curve(x, y, a2, l, sd * droop * U(0.5, 1.3)); S.append((P, 0.0040, 0.0014, l / slen))
        if l > slen * 0.75:
            for q in range(2):
                x, y, a = along(P, 0.35 + 0.3 * q + U(-0.05, 0.05)); P2, _ = curve(x, y, a + (1 if q else -1) * U(0.6, 0.95), l * U(0.38, 0.55), sd * droop * 0.6); S.append((P2, 0.0026, 0.0011, 0.5))
    L = []
    for P, _, _, ln in S:
        plen = sum(math.dist(P[i], P[i + 1]) for i in range(len(P) - 1)); m = max(2, int(plen / gap)); s2 = 1
        for k in range(m):
            t = 0.16 + 0.84 * (k + U(0, 0.6)) / m; x, y, a = along(P, min(t, 0.999)); s2 = -s2
            L.append((x, y, a + s2 * U(0.55, 1.25), U(*ll) * (0.82 + 0.25 * t)))
        x, y, a = along(P, 0.999)
        for k in range(rosette): L.append((x, y, a + (k - (rosette - 1) / 2) * U(0.45, 0.75) + U(-0.2, 0.2), U(*ll) * U(0.8, 1.08)))
    Z = rng.permutation(len(L)); back = int(len(L) * 0.55)
    def paint(i, z):
        x, y, a, l = L[i]
        # Keep inside the cell: a leaf that would cross the edge is turned back in.
        for _ in range(6):
            ex, ey = x + math.sin(a) * l, y + math.cos(a) * l
            if 0.03 < ex < 0.97 and 0.03 < ey < 0.975: break
            a += (0.5 if (ex < 0.03) == (math.cos(a) > 0) else -0.5); l *= 0.92
        ex, ey = x + math.sin(a) * l, y + math.cos(a) * l
        if not (0.012 < ex < 0.988 and 0.012 < ey < 0.988): return
        c = np.array(tone) * U(0.74, 1.26) * (0.46 + 0.68 * z) * np.array([U(0.90, 1.14), 1, U(0.85, 1.12)])
        if U(0, 1) < yellow: c = c * np.array([2.1, 1.35, 0.75])
        cv.leaf(pick(leaves), x, y, a, l, c, roll=U(-1.05, 1.05), pitch=U(-0.75, 0.85))
    for j, i in enumerate(Z[:back]): paint(i, j / len(Z))
    for P, r0, r1, _ in S: cv.twig(P, r0, r1, wood)
    for j, i in enumerate(Z[back:]): paint(i, (back + j) / len(Z))
    return cv.done()

def pine():
    """A pine spray: a rough branchlet, shoots of paired needles (whole scanned shoots) thickest toward the light."""
    cv = Canvas(); stem, _ = curve(0.5, 0.02, U(-0.12, 0.12), 0.66, U(-0.3, 0.3)); S = [(stem, 0.0105, 0.0060)]; sh = []
    n = int(rng.integers(10, 13)); sd = 1
    for k in range(n):
        t = 0.10 + 0.84 * (k + U(-0.15, 0.15)) / n; x, y, a = along(stem, max(0.05, t)); sd = -sd
        P, _ = curve(x, y, a + sd * U(0.75, 1.1) * (1.1 - 0.45 * t), U(0.15, 0.27) * (1.15 - 0.4 * t), -sd * U(0.4, 0.9)); S.append((P, 0.0060, 0.0040)); x, y, a = along(P, 0.7)
        for q in range(3): sh.append((x, y, a + (q * 0.62 - 0.55) * sd + U(-0.2, 0.2), U(0.22, 0.32)))
    x, y, a = along(stem, 0.94)
    for q in (-0.55, 0.0, 0.5): sh.append((x, y, a + q + U(-0.12, 0.12), U(0.28, 0.38)))
    for P, r0, r1 in S: cv.twig(P, r0, r1, (0.085, 0.058, 0.040))
    for j, i in enumerate(rng.permutation(len(sh))):
        x, y, a, l = sh[i]; z = j / len(sh)
        for _ in range(8):
            ex, ey = x + math.sin(a) * l, y + math.cos(a) * l
            if 0.07 < ex < 0.93 and 0.05 < ey < 0.98: break
            l *= 0.93; a *= 0.93
        cv.leaf(pick(PINE), x, y, a, l, np.array([0.040, 0.055, 0.030]) * U(0.85, 1.2) * (0.52 + 0.62 * z), roll=U(-0.5, 0.5), pitch=U(-0.4, 0.5), shade=0.3, keep=0.75, thick=0.45)
    return cv.done()

# Tones: linear albedo of a leaf's upper side. Photographs of living leaves sit near 0.04–0.06 red, 0.07–0.10 green, 0.025–0.035 blue.
ROWS = [
    ('pine', pine),
    ('oak', lambda: broad(OAK, (0.047, 0.076, 0.026), (0.10, 0.082, 0.062), (6, 8), 0.34, (0.115, 0.158), 0.062, 4, 0.55, 0.92)),
    ('birch', lambda: broad(S1, (0.057, 0.089, 0.029), (0.075, 0.045, 0.034), (10, 12), 0.36, (0.074, 0.104), 0.038, 3, 1.05, 0.95)),
    ('hazel', lambda: broad(S3, (0.050, 0.080, 0.028), (0.105, 0.080, 0.058), (5, 7), 0.32, (0.135, 0.195), 0.085, 2, 0.45, 0.95)),
]
def row(r):
    global rng
    rng = np.random.default_rng(20261223 + r); name, make = ROWS[r]; C, F, A = [], [], []
    for k in range(4):
        c, a, n, t = make(); C.append(np.dstack([l2s(c), a])); F.append(np.dstack([n[..., :2] * 0.5 + 0.5, t])); A.append(a)
    # The alpha scale that would keep each mip's cut-out as open as mip 0's: near 1 all the way down, so the shaders
    # use one constant (LEAF_UV, shaders/trees.wgsl.js). A sparse spray needs far more, and turns to lumps.
    A = np.stack(A); base = (A > 0.5).mean(); solid = A > 0.5; mean = np.stack([s2l(c[..., :3]) for c in C])[solid].mean(0).round(3); ks = [1.0]
    for m in range(1, 8):
        A = A.reshape(4, A.shape[1] // 2, 2, A.shape[2] // 2, 2).mean((2, 4)); lo, hi = 0.3, 4.0
        big = np.stack([np.asarray(Image.fromarray(x).resize((512, 512), Image.BILINEAR)) for x in A.astype(np.float32)])   # as the GPU reads it, between texels
        for _ in range(24):
            mid = (lo + hi) / 2
            if (big * mid > 0.5).mean() > base: hi = mid
            else: lo = mid
        ks.append(round((lo + hi) / 2, 3))
    print(name, 'covers %.3f' % base, 'mean albedo', mean, 'alpha by mip', ks, flush=True)
    return np.concatenate(C, 1), np.concatenate(F, 1)

def ferns():
    col, alpha = s2l(load(f'{SRC}/fern_02/Diffuse_2k.jpg', 'RGB')), load(f'{SRC}/fern_02/Alpha_2k.png', 'L'); F = []
    for x0, y0, x1, y1 in [(180, 200, 440, 1960), (650, 30, 940, 1570), (1100, 30, 1350, 1030), (1470, 210, 1712, 1840), (1050, 1030, 1290, 1990)]:
        c, a = col[y0:y1, x0:x1], alpha[y0:y1, x0:x1]; lab, _ = nd.label(a > 0.5); big = np.argmax(np.bincount(lab.ravel())[1:]) + 1
        F += cut(c, np.where(nd.binary_dilation(lab == big, iterations=2), a, 0), None, 20000, lambda c, h, w, n: n > 8000, up=True)
    out = []
    for tone, pairs, bend, seed in (((0.046, 0.072, 0.024), 21, 0.14, 1), ((0.062, 0.092, 0.028), 17, 0.28, 2), ((0.115, 0.066, 0.036), 19, 0.12, 3)):
        global rng
        rng = np.random.default_rng(seed); cv = Canvas(); rach, _ = curve(0.5, 0.005, -bend * 0.4, 0.93, bend, 24); P = []
        for k in range(pairs):
            t = 0.13 + 0.85 * k / pairs; l = 0.42 * math.sin(math.pi * min(1, t * 1.02 + 0.10)) ** 0.8 * (1.12 - 0.42 * t) + 0.02
            for sd in (-1, 1): x, y, a = along(rach, min(0.995, t + sd * 0.006)); P.append((x, y, a + sd * (1.25 - 0.55 * t) + U(-0.06, 0.06), min(l * U(0.92, 1.05), (0.985 - (x if sd > 0 else 1 - x)) / 0.98)))
        for i, (x, y, a, l) in enumerate(P[::-1]): cv.leaf(pick(F), x, y, a, l, np.array(tone) * U(0.80, 1.18) * (0.72 + 0.4 * (1 - y)), roll=U(-0.45, 0.45), pitch=U(-0.2, 0.3), shade=0.3, keep=0.55)
        cv.twig(rach, 0.0065, 0.002, np.array(tone) * np.array([1.6, 1.0, 1.0])); c, a, _, _ = cv.done(); out.append(np.asarray(Image.fromarray((np.dstack([l2s(c), a]) * 255).clip(0, 255).astype(np.uint8), 'RGBA').resize((512, 512), Image.BOX)))
    os.makedirs(OUT, exist_ok=True); Image.fromarray(np.concatenate(out, 1), 'RGBA').save(f'{OUT}/ground-ferns.webp', quality=88, method=5, exact=True)
ferns()
if len(sys.argv) > 4 and sys.argv[4] == 'ferns': sys.exit()

import multiprocessing as mp
with mp.get_context('fork').Pool(4) as pool: R = pool.map(row, range(4))
C = np.concatenate([r[0] for r in R]); F = np.concatenate([r[1] for r in R])
os.makedirs(OUT, exist_ok=True)
Image.fromarray((np.clip(C, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA').save(f'{OUT}/leaf-sprays.webp', quality=88, method=5, exact=True)
Image.fromarray((np.clip(F, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGB').save(f'{OUT}/leaf-sprays-surface.webp', quality=86, method=5)
