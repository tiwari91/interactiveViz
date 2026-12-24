#!/usr/bin/env python3
"""Prepares the roads and built-up places on the surveyed land of the 3D view: data/land/<ID>-towns.json.gz.

    sh tools/land/get_tiger.sh <folder>             fetches the source files
    python3 tools/land/build_towns.py <folder>          (needs numpy and Pillow; run build_land.py first)

Source (US Census Bureau, public domain): TIGERweb road lines (primary, secondary, local) and the 2020 census
blocks with their number of housing units (HU100).

Roads are the real lines, thinned to a few metres. HOUSES ARE NOT REAL SINGLE HOUSES: every census block gets
marks along its own streets, at even spacing on both sides, as many as it has housing units (a flat in a big
building counts as well, so a block with more units than room gets fewer, larger marks). Places with more than MOST
marks are thinned evenly.

The file: roads [class (0 motorway, 1 main road, 2 street), then dx, dy ...] and houses as four lists (dx, dy, the
way they face in 16ths of a turn, large or not), all in steps of UNIT metres from the dam, each from the one before.
"""
import gzip, json, os, sys
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/viz-geo-src2/tiger")
OUT = os.path.join(HERE, "..", "..", "data", "land")
UNIT, MOST = 3, 15000
NEAR = {"SHA": 13000, "FOL": 8500, "ORO": 13000, "CLE": 16000, "NML": 13000, "DNP": 15000, "BER": 16000}


def simplify(p, tol):
	keep = np.zeros(len(p), bool)
	keep[[0, -1]] = True
	todo = [(0, len(p) - 1)]
	while todo:
		a, b = todo.pop()
		if b - a < 2:
			continue
		d, q = p[b] - p[a], p[a + 1:b] - p[a]
		l = np.hypot(*d)
		off = np.abs(q[:, 0] * d[1] - q[:, 1] * d[0]) / l if l > 1e-6 else np.hypot(q[:, 0], q[:, 1])
		k = int(off.argmax())
		if off[k] > tol:
			keep[a + 1 + k] = True
			todo += [(a, a + 1 + k), (a + 1 + k, b)]
	return p[keep]


def joined(parts):
	"""Lines of one kind put end to end wherever just two of them meet (a bridge needs both its banks)."""
	parts = [p for p in parts]
	key = lambda q: tuple(np.round(q / 4).astype(int))
	while True:
		ends = {}
		for i, p in enumerate(parts):
			for e in (0, -1):
				ends.setdefault(key(p[e]), []).append((i, e))
		done, used = [], set()
		for at in ends.values():
			if len(at) != 2 or at[0][0] == at[1][0] or at[0][0] in used or at[1][0] in used:
				continue
			(i, a), (j, b) = at
			first = parts[i] if a == -1 else parts[i][::-1]
			second = parts[j] if b == 0 else parts[j][::-1]
			done.append(np.vstack([first, second[1:]]))
			used |= {i, j}
		if not done:
			return parts
		parts = [p for i, p in enumerate(parts) if i not in used] + done


for sid in sys.argv[2].split(",") if len(sys.argv) > 2 else NEAR:
	land = json.load(open(os.path.join(OUT, f"{sid}.json")))
	f = np.radians(land["lat"])
	kx = 111412.84 * np.cos(f) - 93.5 * np.cos(3 * f)
	ky = 111132.92 - 559.82 * np.cos(2 * f)
	local = lambda q: np.stack([(np.array(q)[:, 0] - land["lon"]) * kx, (np.array(q)[:, 1] - land["lat"]) * ky], 1)
	g = land["grids"][2]
	x0, y1 = g["west"], g["north"]
	x1, y0 = x0 + (g["cols"] - 1) * g["step"], y1 - (g["rows"] - 1) * g["step"]
	near = NEAR[sid]

	def lines(kind):
		for feat in json.load(open(os.path.join(SRC, f"{sid}-{kind}.geojson")))["features"]:
			geo = feat["geometry"]
			if not geo:
				continue
			for part in geo["coordinates"] if geo["type"] == "MultiLineString" else [geo["coordinates"]]:
				p = local([q[:2] for q in part])
				# Only the stretches on the map.
				ok = (p[:, 0] > x0 + 60) & (p[:, 0] < x1 - 60) & (p[:, 1] > y0 + 60) & (p[:, 1] < y1 - 60)
				for run in np.split(np.arange(len(p)), np.nonzero(~ok)[0]):
					run = run[ok[run]]
					if len(run) > 1:
						yield feat["properties"], p[run]

	roads, slots = [], []
	seen = set()
	for cls, kind in enumerate(("prim", "sec", "loc")):
		found = [p for props, p in lines(kind) if cls < 2 or props["MTFCC"] == "S1400"]
		if cls < 2:
			once = {}
			for p in found:
				once.setdefault(tuple(sorted([tuple(np.round(p[0] / 4)), tuple(np.round(p[-1] / 4))])) + (len(p),), p)
			found = joined(once.values())
		for p in found:
			mid = p[len(p) // 2]
			if cls == 2 and np.hypot(*mid) > near:
				continue
			s = np.round(simplify(p, 5 if cls < 2 else 6) / UNIT).astype(int)
			s = s[np.r_[True, np.abs(np.diff(s, axis=0)).sum(1) > 0]]
			key = (tuple(s[0]), tuple(s[-1]), len(s))
			if len(s) < 2 or key in seen:
				continue
			seen.add(key)
			roads.append([cls] + np.vstack([s[:1], np.diff(s, axis=0)]).ravel().tolist())
			if cls:
				# House plots along it: every 24 m, on both sides.
				d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
				t = np.arange(14, d[-1] - 8, 24)
				if not len(t):
					continue
				c = np.stack([np.interp(t, d, p[:, k]) for k in (0, 1)], 1)
				e = np.stack([np.interp(np.minimum(t + 2, d[-1]), d, p[:, k]) - np.interp(t - 2, d, p[:, k]) for k in (0, 1)], 1)
				e /= np.hypot(e[:, 0], e[:, 1])[:, None] + 1e-9
				for side in (-1, 1):
					o = c + np.stack([-e[:, 1], e[:, 0]], 1) * side * (21 if cls == 2 else 34)
					slots.append(np.column_stack([o, np.degrees(np.arctan2(e[:, 1], e[:, 0]))]))
	slots = np.vstack(slots)
	# Which census block each plot lies in.
	cell = 12
	img = Image.new("I", (int((x1 - x0) / cell) + 1, int((y1 - y0) / cell) + 1))
	dr = ImageDraw.Draw(img)
	units = [0]
	for feat in json.load(open(os.path.join(SRC, f"{sid}-blk.geojson")))["features"]:
		geo = feat["geometry"]
		units.append(feat["properties"]["HU100"])
		for part in geo["coordinates"] if geo["type"] == "MultiPolygon" else [geo["coordinates"]]:
			for k, ring in enumerate(part):
				q = local([a[:2] for a in ring])
				dr.polygon([((x - x0) / cell, (y1 - y) / cell) for x, y in q], fill=0 if k else len(units) - 1)
	ids = np.asarray(img)
	c, r = ((slots[:, 0] - x0) / cell).astype(int), ((y1 - slots[:, 1]) / cell).astype(int)
	ok = (c >= 0) & (r >= 0) & (c < ids.shape[1]) & (r < ids.shape[0])
	slots, c, r = slots[ok], c[ok], r[ok]
	# Two plots on one spot (corners, crossing streets) are one.
	_, first = np.unique(np.round(slots[:, :2] / 15).astype(int), axis=0, return_index=True)
	slots, blk = slots[first], ids[r[first], c[first]]
	rng = np.random.default_rng(7)
	out = []
	for b in np.unique(blk[blk > 0]):
		k = np.nonzero(blk == b)[0]
		n = units[b]
		pick = k if n >= len(k) else rng.permutation(k)[:n]
		large = n > 2.2 * len(k)
		out.append(np.column_stack([slots[pick], np.full(len(pick), large)]))
	h = np.vstack(out)
	total = len(h)
	if total > MOST:
		# The nearest stay; further off they are thinned.
		d = np.hypot(h[:, 0], h[:, 1])
		w = rng.random(total) ** (np.maximum(0.25, 1.4 - d / near))
		h = h[np.argsort(-w)[:MOST]]
	q = np.round(h[:, :2] / UNIT).astype(int)
	order = np.lexsort((q[:, 1], q[:, 0] // 40, ))
	h, q = h[order], q[order]
	delta = np.vstack([q[:1], np.diff(q, axis=0)])
	face = np.round(h[:, 2] / 22.5).astype(int) % 8  # (a house looks the same turned half round)
	data = dict(source="US Census Bureau, TIGER roads and 2020 census blocks (public domain)", unit=UNIT, inBlocks=int(sum(units)), roads=roads,
		houses=[delta[:, 0].tolist(), delta[:, 1].tolist(), "".join("%x" % v for v in face), "".join("%d" % v for v in h[:, 3])])
	path = os.path.join(OUT, f"{sid}-towns.json.gz")
	with open(path, "wb") as fh:
		fh.write(gzip.compress(json.dumps(data, separators=(",", ":")).encode(), 9, mtime=0))
	km = [round(sum(np.hypot(*np.array(r[3:]).reshape(-1, 2).T).sum() for r in roads if r[0] == k) * UNIT / 1000) for k in (0, 1, 2)]
	print(sid, "roads km", km, "housing units in blocks", sum(units), "marks", total, "kept", len(h), "large", int(h[:, 3].sum()), "KB", os.path.getsize(path) // 1024)
