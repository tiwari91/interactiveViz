#!/usr/bin/env python3
"""Prepares the real land round Shasta and Folsom for the 3D view: data/land/<ID>.bin.gz and <ID>.json.

    python3 tools/land/build_land.py [folder with the source files]      (needs numpy and Pillow)

Source files (US Geological Survey, public domain):
  shasta-w-dem.tif, shasta-e-dem.tif, folsom-dem.tif   3DEP elevation, float32 GeoTIFF in lon / lat
  shasta-lakes.geojson, folsom-lakes.geojson           National Hydrography Dataset lake polygons
The elevation service widens the box it is asked for, so every file is placed by its own position tags
(33550 cell size, 33922 corner), never by the box that was requested.
  level-storage.json (beside this script)              pairs of lake level and storage read from CDEC
                                                       (sensors 6 and 15, daily, 2011-2026)

What is measured: the land, and the lake bed that stood dry when it was surveyed (Shasta's water was at
311.6 m that day, Folsom's at 121.0 m). What is ESTIMATED: the bed under that water. Its shape comes from the
slope of the nearest shore and the distance down each arm to the dam; its depths are then set so that the
lake covers the same area at each level as CDEC's level and storage readings say. No survey of the
bottom is used.

Each .bin.gz holds three square-celled grids centred on the dam, finest first, as int16 in units of
`unit` metres: left + up - upleft residuals, low bytes then high bytes (as data/elevation-*.bin), gzipped.
"""
import gzip, heapq, json, os, sys
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/viz-geo-src")
OUT = os.path.join(HERE, "..", "..", "data", "land")

SITES = {
	"SHA": dict(
		name="Shasta", dem=["shasta-w-dem.tif", "shasta-e-dem.tif"], lakes="shasta-lakes.geojson",
		# The two ends of the dam's crest, read off the survey (lon, lat).
		ends=[(-122.42353, 40.72039), (-122.41618, 40.71585)],
		bulge=0.237, pool=325.2, crest=328.6, river=177.5, water=311.6, base=174.0, cell=30, near=1440, mid=8100, steps=(15, 45, 90),
		ponds=[dict(level=366.4, name="Whiskeytown Lake")],
	),
	"FOL": dict(
		name="Folsom", dem=["folsom-dem.tif"], lakes="folsom-lakes.geojson",
		ends=[(-121.15844, 38.70867), (-121.15482, 38.70696)],
		pool=142.0, crest=146.3, river=38.6, water=121.0, base=46.0, cell=15, near=1440, mid=5400, steps=(15, 30, 60),
		ponds=[dict(level=37.4, name="Lake Natoma")],
	),
}


def read_dem(files):
	parts = []
	for f in files:
		im = Image.open(os.path.join(SRC, f))
		s, p = im.tag_v2[33550], im.tag_v2[33922]
		parts.append((np.array(im).astype("f4"), p[3], p[4], s[0], s[1]))
	z = np.hstack([p[0] for p in parts])  # files that sit side by side, west to east
	_, w, n, sx, sy = parts[0]
	assert all(abs(p[2] - n) < 1e-9 and abs(p[4] - sy) < 1e-12 for p in parts)
	return z, w, n, sx, sy


def bilinear(z, c, r):
	c0 = np.clip(np.floor(c).astype(int), 0, z.shape[1] - 2)
	r0 = np.clip(np.floor(r).astype(int), 0, z.shape[0] - 2)
	a, b = np.clip(c - c0, 0, 1), np.clip(r - r0, 0, 1)
	return (z[r0, c0] * (1 - a) + z[r0, c0 + 1] * a) * (1 - b) + (z[r0 + 1, c0] * (1 - a) + z[r0 + 1, c0 + 1] * a) * b


def blur(a, r):
	"""Box blur, edge values repeated."""
	for ax in (0, 1):
		p = np.pad(a, [(r + 1, r) if k == ax else (0, 0) for k in (0, 1)], mode="edge")
		s = np.cumsum(p, axis=ax, dtype="f8")
		n = a.shape[ax]
		a = (np.take(s, np.arange(2 * r + 1, n + 2 * r + 1), ax) - np.take(s, np.arange(0, n), ax)) / (2 * r + 1)
	return a


def nearest(mask):
	"""For every cell, the row and column of the nearest set cell (jump flooding)."""
	h, w = mask.shape
	R, C = np.mgrid[0:h, 0:w]
	br, bc = np.where(mask, R, -99999), np.where(mask, C, -99999)
	step = 1 << (max(h, w).bit_length() - 1)
	while step:
		for dr in (-step, 0, step):
			for dc in (-step, 0, step):
				if not dr and not dc:
					continue
				rr, cc = np.clip(R + dr, 0, h - 1), np.clip(C + dc, 0, w - 1)
				qr, qc = br[rr, cc], bc[rr, cc]
				better = (qr - R) ** 2 + (qc - C) ** 2 < (br - R) ** 2 + (bc - C) ** 2
				br, bc = np.where(better, qr, br), np.where(better, qc, bc)
		step >>= 1
	return br, bc, np.hypot(br - R, bc - C)


def spread(max_, a, r):
	"""Largest (or smallest) value within r cells."""
	f = np.maximum if max_ else np.minimum
	for ax in (0, 1):
		out = a
		for k in range(1, r + 1):
			for s in (-k, k):
				out = f(out, np.roll(a, s, ax))
		a = out
	return a


def dijkstra(starts, cost, free):
	"""Cheapest way from the start cells through the free cells: cost so far and the previous cell."""
	h, w = cost.shape
	best = np.full(h * w, np.inf)
	prev = np.full(h * w, -1, dtype=np.int64)
	c, f = cost.ravel(), free.ravel()
	heap = []
	for r0, c0 in starts:
		k = r0 * w + c0
		best[k] = 0
		heap.append((0.0, k))
	heapq.heapify(heap)
	around = [(dr, dc, np.hypot(dr, dc)) for dr in (-1, 0, 1) for dc in (-1, 0, 1) if dr or dc]
	while heap:
		d, k = heapq.heappop(heap)
		if d > best[k]:
			continue
		r0, c0 = divmod(k, w)
		for dr, dc, l in around:
			r1, c1 = r0 + dr, c0 + dc
			if 0 <= r1 < h and 0 <= c1 < w:
				q = r1 * w + c1
				if f[q] and d + l * (c[k] + c[q]) / 2 < best[q]:
					best[q] = d + l * (c[k] + c[q]) / 2
					prev[q] = k
					heapq.heappush(heap, (best[q], q))
	return best.reshape(h, w), prev


def simplify(p, tol):
	"""Douglas-Peucker."""
	keep = np.zeros(len(p), bool)
	keep[[0, -1]] = True
	todo = [(0, len(p) - 1)]
	while todo:
		a, b = todo.pop()
		if b - a < 2:
			continue
		d = p[b] - p[a]
		l = np.hypot(*d)
		q = p[a + 1:b] - p[a]
		off = np.abs(q[:, 0] * d[1] - q[:, 1] * d[0]) / l if l > 1e-6 else np.hypot(q[:, 0], q[:, 1])
		k = int(off.argmax())
		if off[k] > tol:
			keep[a + 1 + k] = True
			todo += [(a, a + 1 + k), (a + 1 + k, b)]
	return p[keep]


def encode(a):
	a = a.astype(np.int32)
	res = a.copy()
	res[1:, 1:] = a[1:, 1:] - (a[1:, :-1] + a[:-1, 1:] - a[:-1, :-1])
	res[0, 1:] = a[0, 1:] - a[0, :-1]
	res[1:, 0] = a[1:, 0] - a[:-1, 0]
	u = (res & 0xFFFF).astype(np.uint16).ravel()
	return (u & 255).astype(np.uint8).tobytes() + (u >> 8).astype(np.uint8).tobytes()


def build(sid, S, rating):
	z0, west, north, sx, sy = read_dem(S["dem"])
	(lo0, la0), (lo1, la1) = S["ends"]
	lon0, lat0 = (lo0 + lo1) / 2, (la0 + la1) / 2
	f = np.radians(lat0)
	kx = 111412.84 * np.cos(f) - 93.5 * np.cos(3 * f)
	ky = 111132.92 - 559.82 * np.cos(2 * f)
	local = lambda lon, lat: ((np.asarray(lon) - lon0) * kx, (np.asarray(lat) - lat0) * ky)
	g = S["cell"]
	big = S["steps"][2]
	# The working grid: x east, y north, in metres from the dam, on whole multiples of the far grid's step.
	x0, y1 = local(west, north)
	x1, y0 = local(west + sx * z0.shape[1], north - sy * z0.shape[0])
	X = np.arange(np.ceil(x0 / big) * big, np.floor(x1 / big) * big + 1, g)
	Y = np.arange(np.floor(y1 / big) * big, np.ceil(y0 / big) * big - 1, -g)
	xx, yy = np.meshgrid(X, Y)
	z = bilinear(z0, (xx / kx + lon0 - west) / sx - 0.5, (north - (yy / ky + lat0)) / sy - 0.5).astype("f8")

	# The lake's outline.
	rings = []
	for feat in json.load(open(os.path.join(SRC, S["lakes"])))["features"]:
		for k, ring in enumerate(feat["geometry"]["coordinates"]):
			p = np.array([q[:2] for q in ring])
			rings.append((k > 0, np.stack(local(p[:, 0], p[:, 1]), 1)))
	def raster(xs, ys, step):
		SS = 4
		im = Image.new("L", (len(xs) * SS, len(ys) * SS))
		d = ImageDraw.Draw(im)
		for hole, p in sorted(rings, key=lambda q: q[0]):
			d.polygon([tuple(q) for q in np.stack([(p[:, 0] - xs[0]) / step + 0.5, (ys[0] - p[:, 1]) / step + 0.5], 1) * SS], fill=0 if hole else 255)
		return np.asarray(im.resize((len(xs), len(ys)), Image.BOX)) / 255
	lake = raster(X, Y, g) > 0.45
	area = lake.sum() * g * g

	# ---- The bed under the surveyed water: an estimate. ----
	pool, water, base = S["pool"], S["water"], S["base"]
	ax, ay = local(lo0, la0)
	bx, by = local(lo1, la1)
	hw = np.hypot(bx - ax, by - ay) / 2
	dirv = np.array([bx - ax, by - ay]) / (2 * hw)
	up = np.array([-dirv[1], dirv[0]])  # to the lake (north-east for both dams)
	wet = lake & (z < water + 0.8)
	z[lake] = np.minimum(z[lake], pool - 0.4)
	gy, gx = np.gradient(blur(z, 2), g)
	steep = np.hypot(gx, gy)
	dry = (~wet).astype("f8")
	shoreSlope = blur(steep * dry, 4) / np.maximum(blur(dry, 4), 1e-3)
	br, bc, dist = nearest(~wet)
	slope = np.clip(shoreSlope[br, bc], 0.05, 0.7)
	off = dist * g
	# How far down the lake each cell lies from the dam, on a coarser grid.
	q = max(1, round(60 / g))
	wc = wet[::q, ::q]
	xc, yc = X[::q], Y[::q]
	oc = off[::q, ::q]
	dam = np.hypot(xc[None, :] - up[0] * 150, yc[:, None] - up[1] * 150)
	start = np.unravel_index(np.where(wc, dam, 1e9).argmin(), wc.shape)
	along, prev = dijkstra([start], np.full(wc.shape, 60.0) * (1 + 150 / (oc + 40)), wc)
	reach = np.where(np.isfinite(along), along, 0)
	far = reach.ravel().copy()
	for k in np.argsort(-reach.ravel()):
		if prev[k] >= 0:
			far[prev[k]] = max(far[prev[k]], far[k])
	# (a side cove is judged by the arm it opens on, not by its own short length)
	frac = np.where(wc, reach / np.maximum(far.reshape(wc.shape), 3000), 0)
	fm = blur(wc.astype("f8"), 5)
	frac = blur(frac, 5) / np.maximum(fm, 1e-3)
	deep = water - base
	cap = deep * np.clip(1 - np.clip(frac, 0, 1), 0, 1) ** 0.85 + 3
	want = cap * (1 - np.exp(-1.15 * oc * slope[::q, ::q] / cap))
	# The old river beds: down the middle of every arm, always falling toward the dam.
	taken = np.full(wc.shape, False)
	arms = []
	for _ in range(60):
		_, _, dt = nearest(taken) if taken.any() else (0, 0, np.full(wc.shape, 1e9))
		cand = np.where(wc & (dt * 60 > 900) & np.isfinite(along), reach, -1)
		k = int(cand.argmax())
		if cand.ravel()[k] < 0:
			break
		path = []
		while k >= 0:
			path.append(k)
			k = prev[k]
		fresh = [k for k in path if not taken.ravel()[k]]
		if len(fresh) * 60 > 3600 and len(arms) < 5:
			# A main arm: its river shows on the bare bed when the lake is low.
			line = np.array([(xc[k % wc.shape[1]], yc[k // wc.shape[1]]) for k in path[:len(fresh) + 1]], float)
			for _k in range(4):
				line[1:-1] = (line[:-2] + 2 * line[1:-1] + line[2:]) / 4
			arms.append(line[::2])
		low = 0.0
		for k in path:
			r, c = divmod(k, wc.shape[1])
			low = max(low + 0.02, want[r, c])
			want[r, c] = low
			taken[r, c] = True
	br2, bc2, d2 = nearest(taken)
	want = np.maximum(want, want[br2, bc2] - d2 * 60 * 0.12 - 0.05 * d2 ** 2)
	want = np.where(wc, want, 0)
	cells = (np.arange(len(X)) / q, np.arange(len(Y)) / q)
	score = bilinear(want, *np.meshgrid(*cells))
	score = np.minimum(score, 0.35 * off + 60 * (off > 2 * g))  # shallow right at the shore
	# Depths: the same water area at every level as the readings give (area = change of storage per metre).
	lv = np.array([p[0] for p in rating])
	st = np.array([p[1] for p in rating])
	n0 = 3
	a0 = (st[n0] - st[0]) / (lv[n0] - lv[0])
	power = a0 * (lv[0] - base) / st[0]
	levels = np.arange(base, pool + 0.01, 0.5)
	store = np.where(levels < lv[0], st[0] * (np.clip(levels - base, 0, None) / (lv[0] - base)) ** power, np.interp(levels, lv, st))
	areaAt = blur(np.gradient(store, levels)[None, :], 3)[0]
	share = np.maximum.accumulate(areaAt) / np.interp(water, levels, areaAt)
	order = np.argsort(-score[wet], kind="stable")
	rank = np.empty(len(order))
	rank[order] = (np.arange(len(order)) + 0.5) / len(order)
	bed = np.interp(rank, share, levels)
	z[wet] = np.minimum(bed, water - 0.3)
	sm = blur(z, 1)
	z = np.where(wet & (dist > 1.5), sm, z)

	# ---- Land beside the water never lies under it (dikes thinner than a cell included), but for the gorge below the dam.
	ub = xx * up[0] + yy * up[1]
	vb = xx * dirv[0] + yy * dirv[1]
	gorge = (np.abs(vb) < hw) & (ub < 60) & (ub > -900)
	_, _, toLake = nearest(lake)
	rim = ~lake & (toLake * g <= big * 1.45) & ~gorge
	z[rim] = np.maximum(z[rim], pool + 1.2)

	# ---- The river below the dam: along the lowest ground to the edge of the map. ----
	q = max(1, round(60 / g))
	zr = spread(False, z, q // 2)[::q, ::q] if q > 1 else z
	lk = lake[::q, ::q]
	valley = spread(False, np.where(lk, 1e4, zr), 8)
	cost = 1 + (np.clip(zr - valley, 0, None) / 4) ** 1.5 + np.clip(zr - S["river"] - 1.5, 0, None) ** 1.2
	toe = np.array([0.0, 0.0]) - up * (0.8 * (S["crest"] - S["river"]) + 40)
	st0 = (int(round((Y[0] - toe[1]) / (g * q))), int(round((toe[0] - X[0]) / (g * q))))
	wall = (np.abs(vb[::q, ::q]) < hw * 3) & (ub[::q, ::q] > 0)
	total, back = dijkstra([st0], cost, ~lk & ~wall)
	edge = np.full(zr.shape, np.inf)
	edge[-3, 3:-3] = total[-3, 3:-3]
	edge[3:-3, 3] = total[3:-3, 3]
	k = int(np.where(zr < S["river"] + 3, edge, np.inf).argmin())
	course = []
	while k >= 0:
		r, c = divmod(k, zr.shape[1])
		course.append((X[0] + c * g * q, Y[0] - r * g * q, zr[r, c]))
		k = back[k]
	course = np.array(course[::-1])
	course[:, 2] = np.minimum.accumulate(np.minimum(course[:, 2], S["river"]))
	line = course[:, :2].copy()
	for _ in range(3):
		line[1:-1] = (line[:-2] + 2 * line[1:-1] + line[2:]) / 4
	course[:, :2] = line

	# ---- Other water on the map lies flat in the survey: dig it out a little, so that it can be drawn as water. ----
	ponds = []
	for p in S["ponds"]:
		flat = np.abs(z - p["level"]) < 0.16
		flat &= blur(flat.astype("f8"), 2) > 0.5
		if flat.sum() * g * g < 2e5:
			continue
		_, _, inside = nearest(~flat)
		z = np.where(flat, z - np.minimum(14, 1.6 + 0.12 * inside * g), z)
		k = np.unravel_index(inside.argmax(), inside.shape)
		r, c = np.nonzero(flat)
		ponds.append(dict(name=p["name"], level=p["level"], seed=[int(X[k[1]]), int(Y[k[0]])], box=[int(X[c.min()]), int(Y[r.max()]), int(X[c.max()]), int(Y[r.min()])]))

	# ---- The three grids. ----
	unit = 0.25
	grids, blobs = [], []
	halves = [S["near"], S["mid"], None]
	for step, half in zip(S["steps"], halves):
		xs = X[0] + np.arange(0, int((X[-1] - X[0]) // step) + 1) * step if half is None else np.arange(-half, half + 1, step)
		ys = Y[0] - np.arange(0, int((Y[0] - Y[-1]) // step) + 1) * step if half is None else np.arange(half, -half - 1, -step)
		if half:
			xs, ys = xs[(xs >= X[0]) & (xs <= X[-1])], ys[(ys <= Y[0]) & (ys >= Y[-1])]
		mx, my = np.meshgrid(xs, ys)
		src = blur(z, 1) if step >= 3 * g else z
		src = np.where(lake | (toLake * g <= big * 1.45), z, src)
		h = bilinear(src, (mx - X[0]) / g, (Y[0] - my) / g)
		# On the coarser grids each corner takes the outline's own side of the waterline.
		inn = raster(xs, ys, step)
		h = np.where((inn > 0.6) & (h > pool - 1), pool - 1, h)
		near = spread(True, inn, 1) > 0.15
		g2 = (np.abs(mx * dirv[0] + my * dirv[1]) < hw) & (mx * up[0] + my * up[1] < 60) & (mx * up[0] + my * up[1] > -900)
		h = np.where((inn < 0.4) & near & ~g2, np.maximum(h, pool + 1.5), h)
		a = np.round(h / unit).astype(np.int32)
		blobs.append(encode(a))
		grids.append(dict(step=step, cols=len(xs), rows=len(ys), west=int(xs[0]), north=int(ys[0])))
	raw = b"".join(blobs)
	os.makedirs(OUT, exist_ok=True)
	with open(os.path.join(OUT, f"{sid}.bin.gz"), "wb") as fh:
		fh.write(gzip.compress(raw, 9, mtime=0))
	outline = []
	for hole, p in rings:
		s = simplify(p, 9)
		s = np.round(s / 2).astype(int)
		s = s[np.r_[True, np.abs(np.diff(s, axis=0)).sum(1) > 0]]
		if len(s) > 3:
			outline.append(dict(hole=bool(hole), d=np.vstack([s[:1], np.diff(s, axis=0)]).ravel().tolist()))
	# Storage (as a share of what the lake holds at its full level) at each level.
	full = float(np.interp(pool, lv, st)) if lv[-1] >= pool else st[-1] + (pool - lv[-1]) * (st[-1] - st[-3]) / (lv[-1] - lv[-3])
	store = np.where(levels > lv[-1], st[-1] + (levels - lv[-1]) * (full - st[-1]) / max(0.1, pool - lv[-1]), store)
	pick = list(range(0, len(levels), 12)) + [len(levels) - 1]
	meta = dict(
		id=sid, name=S["name"], source="USGS 3DEP elevation and National Hydrography Dataset (public domain)",
		estimated="lake bed below %.1f m" % water, lon=round(lon0, 6), lat=round(lat0, 6), unit=unit,
		pool=pool, crest=S["crest"], river=S["river"], surveyedWater=water, halfCrest=round(float(hw), 1), **({"bulge": S["bulge"]} if "bulge" in S else {}),
		up=[round(float(v), 5) for v in up], areaKm2=round(area / 1e6, 1), grids=grids,
		levels=[[round(float(levels[k]), 1), round(float(store[k] / full), 5)] for k in dict.fromkeys(pick) if levels[k] < pool - 1] + [[pool, 1]],
		course=[[int(round(v)) for v in p[:2]] + [round(float(p[2]), 1)] for p in course[::2]], arms=[np.round(a).astype(int).ravel().tolist() for a in arms], ponds=ponds, outline=outline, outlineUnit=2,
	)
	with open(os.path.join(OUT, f"{sid}.json"), "w") as fh:
		json.dump(meta, fh, separators=(",", ":"))
	modelled = [(l, round(float((lake & (z < l)).sum() * g * g / 1e6), 1), round(float(np.interp(l, levels, areaAt)) / 1e6, 1)) for l in np.linspace(lv[0], pool, 6)]
	vol = float(np.clip(pool - z[lake], 0, None).sum() * g * g / 1e9)
	print(sid, "half crest %.0f m" % hw, "lake %.1f km2" % (area / 1e6), "volume %.2f km3 (stored %.2f)" % (vol, full / 1e9),
		"bin", os.path.getsize(os.path.join(OUT, f"{sid}.bin.gz")), "json", os.path.getsize(os.path.join(OUT, f"{sid}.json")), "ponds", ponds, "course", len(course))
	print("  area km2 at level (m, here, from readings):", [(round(float(a), 1), b, c) for a, b, c in modelled])
	return X, Y, z, lake, course


if __name__ == "__main__":
	table = json.load(open(os.path.join(HERE, "level-storage.json")))
	for sid, site in SITES.items():
		res = build(sid, site, table[sid])
		if os.environ.get("PREVIEW"):
			X, Y, z, lake, course = res
			g = site["cell"]
			gy, gx = np.gradient(z, g)
			sh = np.clip(0.62 + (-gx + gy) * 0.6, 0.08, 1)
			img = np.dstack([sh * 200, sh * 190, sh * 150])
			for lvl, col in zip(np.linspace(site["base"], site["pool"], 7)[1:], [(20, 30, 90), (30, 60, 130), (40, 90, 160), (70, 130, 190), (120, 170, 210), (190, 180, 150)]):
				m = lake & (z < lvl) & (z >= lvl - (site["pool"] - site["base"]) / 6)
				img[m] = np.array(col) * (0.6 + 0.4 * sh[m][:, None])
			im = Image.fromarray(img.astype("u1"))
			d = ImageDraw.Draw(im)
			d.line([((x - X[0]) / g, (Y[0] - y) / g) for x, y, _ in course], fill=(255, 0, 0), width=4)
			im.thumbnail((1500, 1500))
			im.save(os.path.join(os.environ["PREVIEW"], f"prep-{sid}.png"))
