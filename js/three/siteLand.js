// The real land round one dam (seven of them): the height grids and the lake's outline that
// tools/land/build_land.py prepares from USGS surveys, read into one ground whose triangles fit each
// other from the dam's foot out to the edge of the map.
// Two frames: metres east and north of the dam (e, n) for the data, and the scene's x and z. One scale
// for everything, the dam included: UNIT scene units to a metre, upright as well as flat.
import { CLOSE_V } from "./basins.js";
import { fbm } from "./world.js";

export const REAL_LAND = [ "SHA", "FOL", "ORO", "CLE", "NML", "DNP", "BER" ];
// Where a real dam differs from the state map's drawing of it (damTypes.js).
//   upK: slope of the lake side, run over rise, read off the survey where it stood dry.
//   under: the powerhouse lies inside the hill (Oroville's Hyatt plant), so none is drawn.
//   spill "none": New Melones' spillway is an unlined channel over a kilometre away, part of the ground itself.
//   glory: the round intake: [metres to the lake, metres along the crest], radius (Monticello's is 72 ft across).
const REAL_SPEC = {
	ORO: { upK: 3.1, under: true },
	CLE: { upK: 2.5, bank: -1, glory: { at: [ 150, 170 ], r: 11 } },
	NML: { upK: 2, spill: "none", bank: -1 },
	DNP: { upK: 2.5, bank: 1 },
	BER: { bank: 1, glory: { at: [ 128, -48 ], r: 11 } },
};
export const PER_KM = 8;
export const UNIT = PER_KM / 1000;
// Heights are kept as everywhere in the 3D view, to be drawn at the close view's vertical scale.
export const UP = UNIT / CLOSE_V;

const smooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

export async function unzip(buf) {
	const b = new Uint8Array(buf);
	// (some servers unpack .gz files on the way)
	if (b[0] !== 0x1f || b[1] !== 0x8b) return b;
	const s = new Blob([ b ]).stream().pipeThrough(new DecompressionStream("gzip"));
	return new Uint8Array(await new Response(s).arrayBuffer());
}

export async function fetchLand(id) {
	const base = new URL("../../data/land/", import.meta.url).href;
	const get = async (f) => {
		const r = await fetch(base + f);
		if (!r.ok) throw new Error(`${f}: ${r.status}`);
		return r;
	};
	const [ meta, bin ] = await Promise.all([ get(`${id}.json`).then((r) => r.json()), get(`${id}.bin.gz`).then((r) => r.arrayBuffer()).then(unzip) ]);
	let at = 0;
	const grids = meta.grids.map((g) => {
		const n = g.rows * g.cols;
		const z = new Int32Array(n);
		for (let i = 0; i < n; i++) z[i] = ((bin[at + i] | (bin[at + n + i] << 8)) << 16) >> 16;
		at += n * 2;
		const h = new Float32Array(n);
		for (let r = 0, i = 0; r < g.rows; r++) {
			for (let c = 0; c < g.cols; c++, i++) {
				if (r && c) z[i] += z[i - 1] + z[i - g.cols] - z[i - g.cols - 1];
				else if (c) z[i] += z[i - 1];
				else if (r) z[i] += z[i - g.cols];
				h[i] = z[i] * meta.unit;
			}
		}
		return { ...g, h };
	});
	const rings = meta.outline.map(({ hole, d }) => {
		const pts = [];
		let [ x, y ] = [ 0, 0 ];
		for (let i = 0; i < d.length; i += 2) pts.push([ (x += d[i]) * meta.outlineUnit, (y += d[i + 1]) * meta.outlineUnit ]);
		return { hole, pts };
	});
	return { ...meta, grids, rings };
}

// The month's water level (metres) for a share of what the lake holds, from its level and storage readings.
export function levelOf(levels, share) {
	if (share <= 0) return levels[0][0];
	for (let i = 1; i < levels.length; i++) {
		const [ [ l0, s0 ], [ l1, s1 ] ] = [ levels[i - 1], levels[i] ];
		if (share <= s1) return l0 + (l1 - l0) * (share - s0) / Math.max(1e-9, s1 - s0);
	}
	return levels[levels.length - 1][0];
}

const inside = (g, e, n) => e >= g.west && n <= g.north && e <= g.west + (g.cols - 1) * g.step && n >= g.north - (g.rows - 1) * g.step;

// Height on a grid's triangles (each cell is split from its north-east to its south-west corner).
function onGrid(g, e, n) {
	const x = (e - g.west) / g.step;
	const y = (g.north - n) / g.step;
	const c = Math.min(g.cols - 2, Math.max(0, Math.floor(x)));
	const r = Math.min(g.rows - 2, Math.max(0, Math.floor(y)));
	const [ fx, fy ] = [ x - c, y - r ];
	const i = r * g.cols + c;
	const { h } = g;
	return fx + fy <= 1
		? h[i] + fx * (h[i + 1] - h[i]) + fy * (h[i + g.cols] - h[i])
		: h[i + g.cols + 1] + (1 - fx) * (h[i + g.cols] - h[i + g.cols + 1]) + (1 - fy) * (h[i + 1] - h[i + g.cols + 1]);
}

const cubic = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
function smoothOn(g, e, n) {
	const x = (e - g.west) / g.step;
	const y = (g.north - n) / g.step;
	const c = Math.min(g.cols - 3, Math.max(1, Math.floor(x)));
	const r = Math.min(g.rows - 3, Math.max(1, Math.floor(y)));
	const row = (k) => {
		const i = (r + k) * g.cols + c;
		return cubic(g.h[i - 1], g.h[i], g.h[i + 1], g.h[i + 2], x - c);
	};
	return cubic(row(-1), row(0), row(1), row(2), y - r);
}

// Runs in short turns, so the page keeps drawing while the land is made.
export async function inTurns(n, work, ms = 7) {
	for (let i = 0; i < n;) {
		const t0 = performance.now();
		while (i < n && performance.now() - t0 < ms) work(i++);
		if (i < n) await new Promise((r) => setTimeout(r, 0));
	}
}

// b: the dam's basin as basins.js makes it (its record, structure and place in the scene).
export async function createLand(land, b, quality) {
	const high = quality === "high";
	const [ ox, oz ] = b.toWorld(b.u0, 0);
	const toXZ = (e, n) => [ ox + e * UNIT, oz - n * UNIT ];
	const toEN = (x, z) => [ (x - ox) / UNIT, (oz - z) / UNIT ];

	// The dam's own frame: u toward the lake from the line between the crest's ends, v along the crest.
	const eu = [ land.up[0], -land.up[1] ];
	const ev = [ -eu[1], eu[0] ];
	const toLocal = (x, z) => [ (x - ox) * eu[0] + (z - oz) * eu[1], (x - ox) * ev[0] + (z - oz) * ev[1] ];
	const toWorld = (u, v) => [ ox + eu[0] * u + ev[0] * v, oz + eu[1] * u + ev[1] * v ];
	const hw = land.halfCrest * UNIT + 0.02;
	const crest = land.crest * UP;
	const P = land.pool * UP;
	const riverY = land.river * UP;
	const bulge = land.bulge ?? b.dam.bulge;
	const damU = (v) => bulge * hw * Math.max(0, 1 - (v / hw) ** 2);
	const floorHalf = Math.min(0.5, hw * 0.27);
	const spec = { ...b.spec, ...REAL_SPEC[land.id] };
	const tall = (crest - riverY) * CLOSE_V;
	const run = land.run ? land.run * UNIT : 0.8 * tall + 0.1;
	const canyon = land.run ? Math.max(5, run + 3.5) : 5;
	// How far the dam's own lake side reaches under the water (a concrete wall's: hardly at all).
	const upRun = spec.upK ? spec.upK * tall * 0.92 : 0.5;

	// The river below the dam, as the survey shows it: [x, z, height of its water].
	const course = land.course.map(([ e, n, m ]) => [ ...toXZ(e, n), m * UP ]);
	course.unshift([ ...toWorld(-0.6 * run, 0), course[0][2] ]); // it starts at the dam's own foot
	const local = course.map(([ x, z ]) => toLocal(x, z));
	const midAt = (d) => {
		if (d <= -local[0][0]) return local[0][1] * smooth(0, 1, d / Math.max(0.1, -local[0][0]));
		for (let i = 1; i < local.length; i++) {
			const [ a, c ] = [ -local[i - 1][0], -local[i][0] ];
			if (d <= c) return local[i - 1][1] + (local[i][1] - local[i - 1][1]) * (d - a) / Math.max(1e-6, c - a);
			if (c > canyon) break;
		}
		return local[Math.min(local.length - 1, 8)][1];
	};
	const floorAt = () => riverY;
	const bank = spec.bank ?? -1;
	const pad = { d0: run + 0.06, d1: run + 1.15, w: 0.46, side: bank, y: riverY + 0.2 };
	// (clear of the river where it bends toward the powerhouse's bank)
	pad.v = (d) => bank * (Math.max(bank * midAt(d), bank * midAt(d + 0.3), bank * midAt(d + 0.6)) + floorHalf + 0.14 + pad.w / 2 + pad.off);
	pad.off = 0;

	// The spillway's concrete line where the survey shows one, from its gates down: [u, v, height of its floor].
	let spill = null;
	if (land.chute) {
		const local3 = (p) => p.map(([ e, n, m ]) => [ ...toLocal(...toXZ(e, n)), m * UP ]);
		const raw = local3(land.chute.pts);
		const pts = [];
		for (let i = 1; i < raw.length; i++) {
			const [ p, q ] = [ raw[i - 1], raw[i] ];
			const k = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.25));
			for (let j = i > 1 ? 1 : 0; j <= k; j++) pts.push(p.map((a, m) => a + (q[m] - a) * j / k));
		}
		for (let k = 0; k < 6; k++) for (let i = 1; i < pts.length - 1; i++) pts[i][2] = (pts[i - 1][2] + 2 * pts[i][2] + pts[i + 1][2]) / 4;
		spill = { pts, head: 0, side: Math.sign(raw[0][1]), width: land.chute.half * UNIT, tail: land.chute.tail ? local3(land.chute.tail) : null };
	}
	// The ground under and beside the chute: just below its floor, its sides cut back.
	const cutChute = (x, z, h, wide = 0) => {
		if (!spill) return h;
		const [ u, v ] = toLocal(x, z);
		let [ best, y ] = [ 9, 0 ];
		const { pts, width } = spill;
		for (let i = 1; i < pts.length; i++) {
			const [ p, q ] = [ pts[i - 1], pts[i] ];
			const [ du, dv ] = [ q[0] - p[0], q[1] - p[1] ];
			const t = Math.min(1, Math.max(0, ((u - p[0]) * du + (v - p[1]) * dv) / (du * du + dv * dv || 1)));
			const d = Math.hypot(u - p[0] - du * t, v - p[1] - dv * t);
			if (d < best) [ best, y ] = [ d, p[2] + (q[2] - p[2]) * t ];
		}
		const out = Math.max(0, best - width - 0.05 - wide);
		if (out > 0.8) return h;
		return Math.min(Math.max(h, y - 0.12 - out * 4), y - 0.05 + out * 3);
	};

	// Distance to the river's middle, and its water's height there.
	const CELL = 2;
	const near = new Map();
	course.forEach(([ x, z ], i) => {
		for (let a = -1; a <= 1; a++) {
			for (let c = -1; c <= 1; c++) {
				const k = `${Math.floor(x / CELL) + a},${Math.floor(z / CELL) + c}`;
				if (!near.has(k)) near.set(k, []);
				near.get(k).push(i);
			}
		}
	});
	function river(x, z) {
		let best = 9;
		let y = 0;
		for (const i of near.get(`${Math.floor(x / CELL)},${Math.floor(z / CELL)}`) ?? []) {
			if (!i) continue;
			const [ ax, az, ay ] = course[i - 1];
			const [ bx, bz, by ] = course[i];
			const [ dx, dz ] = [ bx - ax, bz - az ];
			const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
			const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
			if (d < best) [ best, y ] = [ d, ay + (by - ay) * t ];
		}
		return [ best, y ];
	}

	// The powerhouse stands on the bank, however the river bends beside it.
	for (; pad.off < 1.5; pad.off += 0.05) if ([ 0, 0.5, 1 ].every((k) => river(...toWorld(-pad.d0 - k * (pad.d1 - pad.d0), pad.v(pad.d0 + k * (pad.d1 - pad.d0))))[0] > 0.83)) break;

	// The survey shows the dam itself as a bank across the valley. Here that bank is cut down to the
	// valley's own shape, for the dam's model to stand in, and the river keeps an open bed.
	function carve(x, z, h0) {
		let h = h0;
		const [ u, v ] = toLocal(x, z);
		const d = -u;
		const av = Math.abs(v);
		if (av < hw + 2.4 && u < hw * bulge + upRun + 1.5 && d < run + 3) {
			const vc = Math.abs(v - midAt(Math.max(0, d)));
			const open = hw + 0.16 * Math.max(0, d) + (v - midAt(Math.max(0, d)) > 0 ? -1 : 1) * midAt(Math.max(0, d));
			const t = Math.max(0, (vc - floorHalf) / Math.max(0.2, open - floorHalf));
			const rib = (fbm(u * 1.5 + 40, v * 1.5 + 40, 4) - 0.47) * 0.5 * smooth(0, 0.5, t);
			const valley = riverY - 0.06 + (crest - riverY) * Math.pow(t, 0.92) * (1 + 0.35 * Math.max(0, t - 1)) + rib * smooth(0.2, 1.2, Math.abs(d - run / 2));
			// (all of it under the dam, easing out past its foot and a little way into the lake)
			// (a thin arch is no bank: only the wall itself is taken out of the ground)
			const k = (land.thin ? 1 - smooth(0.1, 0.4, u - damU(v)) : 1 - smooth(damU(v) + upRun, damU(v) + upRun + 1.2, u)) * (land.thin ? smooth(-run - 0.45, -run - 0.12, u - damU(v)) : 1 - smooth(run + 0.6, run + 2.6, d)) * (1 - smooth(hw - 0.02, hw + 0.25, av));
			if (valley < h) h += (valley - h) * k;
			// The hillside the crest runs into, just behind and beside its ends.
			const end = crest - 0.03 - Math.max(0, Math.abs(u) - 0.16) * 2 - Math.max(0, av - hw - 0.5) * 1.6;
			if (av > hw - 0.05 && end > h) h += (end - h) * smooth(hw - 0.05, hw + 0.04, av);
		}
		if (u < damU(v) - 0.02) {
			const [ rd, ry ] = river(x, z);
			if (rd < 2) h = Math.min(h, ry + Math.max(0, rd - 0.84) * 2.6);
			if (d > pad.d0 - 0.4 && d < pad.d1 + 0.4) {
				const e = Math.hypot(Math.max(0, pad.d0 - d, d - pad.d1), Math.max(0, Math.abs(v - pad.v(d)) - pad.w / 2));
				if (rd > 0.8) h = Math.min(Math.max(h, pad.y - e * 3), pad.y + e * 3.4);
			}
		}
		return cutChute(x, z, h);
	}

	// Heights in scene units from here on; every grid's edge lies on the next coarser grid's lines.
	const grids = land.grids;
	for (const g of grids) for (let i = 0; i < g.h.length; i++) g.h[i] *= UP;
	const [ g0, g1, g2 ] = grids;
	// (Oroville is two kilometres of dam and spillway: a wider square in the same number of triangles)
	const span = land.span ?? 720;
	const step = (high ? 5 : 7.5) * span / 720;
	const n = Math.round(2 * span / step) + 1;
	const core = { step, cols: n, rows: n, west: -span, north: span, h: new Float32Array(n * n) };
	await inTurns(n, (r) => {
		for (let c = 0; c < n; c++) {
			const [ e, nn ] = [ -span + c * step, span - r * step ];
			const [ x, z ] = toXZ(e, nn);
			const h = smoothOn(g0, e, nn);
			// (the ground between the survey's points is given back its small lumps)
			const lumps = h < P + 0.02 && h > P - 0.03 ? 0 : (fbm(x * 2.1, z * 2.1, 4) - 0.47) * 0.09 * (1 - smooth(span - 60, span - 5, Math.max(Math.abs(e), Math.abs(nn))));
			core.h[r * n + c] = carve(x, z, h + lumps);
		}
	});
	for (const g of [ g0, g1, g2 ]) {
		await inTurns(g.rows, (r) => {
			for (let c = 0; c < g.cols; c++) {
				const [ x, z ] = toXZ(g.west + c * g.step, g.north - r * g.step);
				const [ rd, ry ] = river(x, z);
				if (rd < 2 && toLocal(x, z)[0] < -run - 1) g.h[r * g.cols + c] = Math.min(g.h[r * g.cols + c], ry + Math.max(0, rd - 0.84 - g.step * UNIT * 0.5) * 2.6);
				if (spill && g === g0) g.h[r * g.cols + c] = cutChute(x, z, g.h[r * g.cols + c], g.step * UNIT * 0.7);
			}
		});
	}
	const all = [ core, g0, g1, g2 ];
	for (let k = 2; k >= 0; k--) {
		const g = all[k];
		for (let r = 0; r < g.rows; r++) {
			for (let c = 0; c < g.cols; c++) {
				if (r && c && r < g.rows - 1 && c < g.cols - 1) continue;
				g.h[r * g.cols + c] = onGrid(all[k + 1], g.west + c * g.step, g.north - r * g.step);
			}
		}
	}

	// Which corners lie in the lake: the surveyed outline, and the strip of water at the dam's face.
	const holes = land.rings.filter((q) => q.hole);
	for (const g of all) {
		const cv = document.createElement("canvas");
		[ cv.width, cv.height ] = [ g.cols, g.rows ];
		const x2 = cv.getContext("2d", { willReadFrequently: true });
		const draw = (rings, how) => {
			x2.beginPath();
			for (const { pts } of rings) pts.forEach(([ e, nn ], i) => x2[i ? "lineTo" : "moveTo"]((e - g.west) / g.step + 0.5, (g.north - nn) / g.step + 0.5));
			x2.fillStyle = how;
			x2.fill();
		};
		draw(land.rings.filter((q) => !q.hole), "#fff");
		draw(holes, "#000");
		const px = x2.getImageData(0, 0, g.cols, g.rows).data;
		g.lake = new Uint8Array(g.cols * g.rows);
		for (let i = 0; i < g.lake.length; i++) {
			const [ e, nn ] = [ g.west + (i % g.cols) * g.step, g.north - Math.floor(i / g.cols) * g.step ];
			let wet = px[i * 4] > 40 && px[i * 4 + 3] > 40;
			if (Math.abs(e) < 1000 && Math.abs(nn) < 1000) {
				const [ u, v ] = toLocal(...toXZ(e, nn));
				if (Math.abs(v) < hw + 0.3) wet = u < damU(v) - 0.08 ? false : wet || (u < damU(v) + 0.7 && Math.abs(v) < hw);
			}
			g.lake[i] = wet && g.h[i] < P ? 1 : 0;
		}
	}
	const gridAt = (e, nn) => all.find((g) => inside(g, e, nn)) ?? null;
	const box = [ g2.west, g2.north - (g2.rows - 1) * g2.step, g2.west + (g2.cols - 1) * g2.step, g2.north ];
	const clampEN = (e, nn) => [ Math.min(box[2], Math.max(box[0], e)), Math.min(box[3], Math.max(box[1], nn)) ];
	const groundY = (x, z) => {
		const [ e, nn ] = clampEN(...toEN(x, z));
		return onGrid(gridAt(e, nn), e, nn);
	};
	const inLake = (x, z) => {
		const [ e, nn ] = toEN(x, z);
		const g = gridAt(e, nn);
		if (!g) return false;
		return g.lake[Math.round((g.north - nn) / g.step) * g.cols + Math.round((e - g.west) / g.step)] === 1;
	};

	const levels = land.levels;
	const basin = {
		r: b.r, spec, cx: ox + eu[0] * 6, cz: oz + eu[1] * 6, eu, ev, Lu: 16, Lv: 9, D: (land.pool - levels[0][0]) * UP, P, u0: 0, reach: 900,
		toLocal, toWorld, run, pad, floorAt, floorHalf, midAt, canyon, damU, spill, weirs: (land.weirs ?? []).map((w) => ({ top: w.top * UP, pts: w.pts.map(([ e, n ]) => toLocal(...toXZ(e, n))) })), damPoint: [ ox, oz ],
		sOf: (u, v) => (inLake(...toWorld(u, v)) ? 0.5 : 1.5),
		levelFor: (share) => (share === null ? levels[0][0] - 20 : levelOf(levels, share)) * UP,
		minFloor: levels[0][0] * UP,
		dam: { u: 0, halfWidth: hw, crest, bulge },
	};
	const surfaceAt = (x, z) => {
		const [ u, v ] = toLocal(x, z);
		const wall = u < damU(v) && u > -run && Math.abs(v) < hw;
		return { h: groundY(x, z), zone: wall ? "shore" : inLake(x, z) ? "bowl" : "outside", basinId: b.r.id, bare: 0, w: 1 };
	};
	const onChute = (x, z) => {
		if (!spill) return false;
		const [ u, v ] = toLocal(x, z);
		return spill.pts.some((p) => Math.hypot(u - p[0], v - p[1]) < spill.width + 0.35) || basin.weirs.some((w) => w.pts.some((p, i) => {
			const q = w.pts[i + 1];
			if (!q) return false;
			const t = Math.min(1, Math.max(0, ((u - p[0]) * (q[0] - p[0]) + (v - p[1]) * (q[1] - p[1])) / ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2)));
			return Math.hypot(u - p[0] - (q[0] - p[0]) * t, v - p[1] - (q[1] - p[1]) * t) < 0.4;
		}));
	};
	return {
		onChute, meta: land, all, box, basin, course, river, toXZ, toEN, groundY, inLake, surfaceAt,
		basins: { basins: [ basin ], byId: new Map([ [ b.r.id, basin ] ]), surfaceAt },
	};
}
