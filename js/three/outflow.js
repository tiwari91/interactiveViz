// Water leaving every dam: an animated tailrace from the outlet down the canyon
// (always downhill, flat on the ground), an inflow river into each lake, foaming
// water down spillway chutes when a lake is above ~90% full, mist at the base,
// and small warm lights on the dam at night. Width, speed, foam and mist follow
// the same release value that drives the dam's sound (release.js).
import { riverBelow, riverShare } from "../waterFrom.js";
import { createRouter, stripGeometry, placeStrip, smoothCourse, KIND, ACROSS, CLIMB } from "./outflowPaths.js";
import { stemLines, STEM_DAM, STEM_REACH } from "./mainRivers.js";
import { BANK, riverMaterial, widthFor } from "./riverShader.js";
import { createRiverRocks } from "./riverRocks.js";

// Spray: thrown up low where falling water lands, then drifting off down the river as it thins.
const MIST_VERT = `
	attribute vec3 aBase;
	attribute vec2 aDam; // dam, 1 at the foot of its spillway (0 at the outlet)
	attribute vec3 aSeed;
	attribute vec3 aDown; // downstream (x, z), half width of the falling water
	uniform float uTime;
	uniform float uMist[DAMS];
	uniform float uSpray[DAMS];
	uniform float uPixel;
	varying float vA;
	varying vec3 vSeed;
	void main() {
		int k = int(aDam.x + 0.5);
		float m = aDam.y > 0.5 ? uSpray[k] : uMist[k] * 0.45;
		float t = fract(uTime * (0.09 + 0.07 * aSeed.z) + aSeed.x);
		vec2 side = vec2(-aDown.y, aDown.x);
		float out0 = 0.12 + t * (0.5 + 1.1 * m) * (0.5 + 0.8 * aSeed.z);
		vec3 p = aBase;
		p.xz += aDown.xy * out0 + side * (aSeed.y - 0.5) * 2.0 * aDown.z * (0.8 + 0.7 * t);
		p.y += 0.08 + (0.25 + 0.85 * m) * aSeed.z * (1.0 - (1.0 - t) * (1.0 - t));
		vec4 mv = modelViewMatrix * vec4(p, 1.0);
		vA = m * smoothstep(0.0, 0.12, t) * (1.0 - t) * smoothstep(0.02, 0.1, m) * (1.0 - smoothstep(60.0, 140.0, -mv.z));
		vSeed = aSeed;
		gl_PointSize = vA > 0.004 ? min(240.0, (0.28 + 0.75 * t) * (0.6 + 0.6 * m) / max(1e-6, uPixel * -mv.z)) : 0.0;
		gl_Position = projectionMatrix * mv;
	}`;

const MIST_FRAG = `
	uniform vec3 uColor;
	uniform sampler2D uNoise;
	uniform float uTime;
	varying float vA;
	varying vec3 vSeed;
	void main() {
		vec2 c = gl_PointCoord - 0.5;
		// A torn wisp rather than a ball: wider than high, eaten into by noise that keeps rolling over.
		c = vec2(c.x + 0.35 * c.y * (vSeed.y - 0.5), c.y * 1.6);
		float d = dot(c, c) * 4.0;
		if (d > 1.0 || vA < 0.004) discard;
		float n = texture2D(uNoise, gl_PointCoord * 0.23 + vSeed.xy * 7.0 + vec2(uTime * 0.02, uTime * 0.035)).r;
		float a = (1.0 - d) * smoothstep(0.32 + 0.3 * d, 0.85, n);
		gl_FragColor = vec4(uColor, a * vA * 0.42);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

const LIGHT_VERT = `
	attribute float aSeed;
	uniform float uTime;
	uniform float uOn;
	uniform float uPx;
	varying float vA;
	void main() {
		vec4 mv = modelViewMatrix * vec4(position, 1.0);
		vA = uOn * (0.8 + 0.2 * sin(uTime * 2.0 + aSeed * 40.0));
		gl_PointSize = uPx * clamp(260.0 / -mv.z, 2.0, 9.0);
		gl_Position = projectionMatrix * mv;
	}`;

const LIGHT_FRAG = `
	varying float vA;
	void main() {
		vec2 c = gl_PointCoord - 0.5;
		float d = length(c) * 2.0;
		if (d > 1.0 || vA < 0.01) discard;
		float core = smoothstep(1.0, 0.0, d);
		gl_FragColor = vec4(vec3(1.0, 0.82, 0.55) * (0.6 + core), core * core * vA);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

// At a dam's foot the canyon walls stand close, so the strip starts narrow and its banks open out.
const bankAt = (st, along) => {
	if (st.kind === KIND.CHUTE) return 1;
	const t = st.kind === KIND.OUTFLOW ? Math.min(1, along / 2.5) : 1;
	return 1.2 + (BANK - 1.2) * t;
};

// Joins between rivers. For every point of a strip near another river: how far it lies across that
// river's strip (0 its middle, 1 its edge), so the shader can tell how deep the other river is there
// for any month and draw the two as one sheet of water. The code holds the other river's dam and
// kind, plus 512 when this river is the one that joins (it ends there).
function joinRivers(strips, count) {
	const R = 3.2;
	const out = new Float32Array(count * 2);
	for (let v = 0; v < count; v++) out.set([ 9, -1 ], v * 2);
	const riv = strips.filter((st) => st.kind !== KIND.CHUTE);
	const cells = new Map();
	const key = (x, z) => Math.floor(x / R) * 100003 + Math.floor(z / R);
	riv.forEach((st, si) => st.centre.forEach((p, i) => {
		const k = key(p[0], p[2]);
		if (!cells.has(k)) cells.set(k, []);
		cells.get(k).push(si, i);
	}));
	// Points of other rivers in reach of a point, as [river, row, ...].
	const around = (x, z, self) => {
		const found = [];
		for (let a = -1; a <= 1; a++) {
			for (let b = -1; b <= 1; b++) {
				const c = cells.get(key(x + a * R, z + b * R));
				if (!c) continue;
				for (let n = 0; n < c.length; n += 2) if (c[n] !== self) found.push(c[n], c[n + 1]);
			}
		}
		return found;
	};
	// A river joins another when one of its ends lies on it.
	const touches = (a, b) => [ a.centre[0], a.centre[a.centre.length - 1] ].some((e) => b.centre.some((p) => Math.hypot(p[0] - e[0], p[2] - e[2]) < 0.9));
	const memo = new Map();
	const joinsInto = (a, b) => {
		const k = a * 1000 + b;
		if (!memo.has(k)) memo.set(k, touches(riv[a], riv[b]) && (!touches(riv[b], riv[a]) || a > b));
		return memo.get(k);
	};
	// Signed distance of a point across a river from its centre line, near one of its rows.
	const acrossOf = (o, j, x, z) => (x - o.centre[j][0]) * o.frames[j][0] + (z - o.centre[j][2]) * o.frames[j][1];
	// Which side of river b river a comes in from (1 or -1), judged a little way back from where they meet.
	const sides = new Map();
	const comesFrom = (a, b) => {
		const k = a * 1000 + b;
		if (!sides.has(k)) {
			const [ A, B ] = [ riv[a], riv[b] ];
			const nearest = (p) => {
				let best = [ 0, Infinity ];
				B.centre.forEach((q, j) => {
					const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
					if (d < best[1]) best = [ j, d ];
				});
				return best;
			};
			const last = A.centre.length - 1;
			const atEnd = nearest(A.centre[last])[1] < nearest(A.centre[0])[1];
			let sum = 0;
			for (let n = 3; n < Math.min(12, last); n++) {
				const p = A.centre[atEnd ? last - n : n];
				sum += acrossOf(B, nearest(p)[0], p[0], p[2]);
			}
			sides.set(k, sum < 0 ? -1 : 1);
		}
		return sides.get(k);
	};
	riv.forEach((st, si) => st.centre.forEach((p, i) => {
		const near = around(p[0], p[2], si);
		if (!near.length) return;
		const [ sx, sz ] = st.frames[i];
		ACROSS.forEach((c, ci) => {
			const x = p[0] + sx * st.halves[i] * c;
			const z = p[2] + sz * st.halves[i] * c;
			let best = null;
			for (let n = 0; n < near.length; n += 2) {
				const o = riv[near[n]];
				const j = near[n + 1];
				// (Two stretches of one river, laid end over end, are not a join.)
				if (o === st.after || st === o.after) continue;
				const q = o.centre[j];
				const [ nx, nz ] = o.frames[j];
				const along = (x - q[0]) * nz - (z - q[2]) * nx;
				// Past the other river's own end there is nothing to join.
				if ((j === 0 || j === o.centre.length - 1) && Math.abs(along) > 0.35) continue;
				const d = Math.hypot(x - q[0], z - q[2]);
				if (d < R && (!best || d < best.d)) best = { d, o, oi: near[n], j };
			}
			if (!best) return;
			const { o, oi, j } = best;
			let across = acrossOf(o, j, x, z);
			const trib = joinsInto(si, oi);
			// A river that joins gives way for good at the bigger one's middle (below 0 here), and the bigger
			// one's far bank knows nothing of it.
			if (trib) across *= comesFrom(si, oi);
			else if (joinsInto(oi, si) && acrossOf(st, i, x, z) * comesFrom(oi, si) < -0.05) return;
			out.set([ (trib ? across : Math.abs(across)) / o.halves[j], o.dam + 64 * o.kind + (trib ? 512 : 0) ], (st.start + i * ACROSS.length + ci) * 2);
		});
	}));
	return out;
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// What the shader needs to know about each row of a strip, worked out once: its half width, how
// sharply it bends (-1..1, + toward its +side), how fast it falls, where its deep thread runs, how
// much of a riffle it is, and how high the hills stand on either side.
function rowShapes(strips, count, surface) {
	const shape = new Float32Array(count * 3);
	const bed = new Float32Array(count * 4);
	const mean = (a, i, r) => {
		let sum = 0;
		for (let k = -r; k <= r; k++) sum += a[clamp(i + k, 0, a.length - 1)];
		return sum / (2 * r + 1);
	};
	for (const st of strips) {
		const c = st.centre;
		const last = c.length - 1;
		const raw = c.map((p, i) => {
			const a = c[Math.max(0, i - 4)];
			const b = c[Math.min(last, i + 4)];
			const [ ux, uz ] = [ p[0] - a[0], p[2] - a[2] ];
			const [ vx, vz ] = [ b[0] - p[0], b[2] - p[2] ];
			const l = Math.hypot(ux, uz) * Math.hypot(vx, vz);
			return l > 1e-6 ? clamp((ux * vz - uz * vx) / l * 1.6, -1, 1) : 0;
		});
		const fallAt = c.map((p, i) => {
			const a = Math.max(0, i - 3);
			const b = Math.min(last, i + 3);
			return Math.max(0, c[a][1] - c[b][1]) / Math.max(0.1, st.alongs[b] - st.alongs[a]);
		});
		const seed = st.start % 97;
		st.thread = [];
		st.riffle = [];
		st.fall = [];
		for (let i = 0; i <= last; i++) {
			const bend = mean(raw, i, 3);
			const half = st.halves[i];
			const d = st.alongs[i];
			// The thread swings outward on bends, a little after the bend itself, and wanders on straights.
			const thread = clamp(-0.55 * mean(raw, i - 2, 4) + 0.13 * Math.sin(d * 0.55 / Math.max(0.4, half) + seed) + 0.06 * Math.sin(d * 1.31 + seed * 2), -0.34, 0.34);
			// Riffles come every few river widths, between the bends, longer and stronger where it falls faster.
			const beat = Math.sin(d * 0.95 / Math.max(0.45, half) + seed * 1.7) + 0.5 * Math.sin(d * 0.41 + seed);
			const riffle = clamp((beat - 0.35) * 0.75 + mean(fallAt, i, 3) * 2.2, 0, 1) * (st.kind === KIND.MAIN ? 0.45 : st.calm ? 0.1 : 1) * (1 - 0.6 * Math.min(1, Math.abs(bend) * 2));
			// (The land's relief close up, where this is seen, is drawn at about a third of its overview height.)
			const hills = [ -1, 1 ].map((side) => {
				const [ sx, sz ] = st.frames[i];
				let h = 0;
				if (st.kind !== KIND.CHUTE) for (const r of [ 1.2, 2.6, 5 ]) h = Math.max(h, (surface(c[i][0] + sx * (half + r) * side, c[i][2] + sz * (half + r) * side) - c[i][1]) / (half + r));
				return Math.min(1.2, h * 0.35);
			});
			const fall = mean(fallAt, i, 2) * 0.35;
			st.thread.push(thread);
			st.riffle.push(riffle);
			st.fall.push(fall);
			for (let k = 0; k < ACROSS.length; k++) {
				const v = st.start + i * ACROSS.length + k;
				shape.set([ half, bend, fall ], v * 3);
				bed.set([ thread, riffle, ...hills ], v * 4);
			}
		}
	}
	return { shape, bed };
}

// Half width of a strip at every row. Where the course bends tightly the strip is no wider than the
// bend allows, so its inside edge never folds over itself.
function stripHalves(st) {
	const c = st.centre;
	const n = c.length;
	const full = widthFor(st.kind, 1);
	const want = c.map((_, i) => st.shape(i, st.alongs[i]) * full * bankAt(st, st.alongs[i]));
	if (st.kind === KIND.CHUTE) return want;
	const room = c.map((p, i) => {
		const a = c[Math.max(0, i - 3)];
		const b = c[Math.min(n - 1, i + 3)];
		const [ ux, uz, vx, vz ] = [ p[0] - a[0], p[2] - a[2], b[0] - p[0], b[2] - p[2] ];
		const turn = Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz));
		return turn > 1e-3 ? Math.max(0.3, 0.9 * (Math.hypot(ux, uz) + Math.hypot(vx, vz)) / 2 / turn) : 99;
	});
	const least = room.map((_, i) => Math.min(...room.slice(Math.max(0, i - 4), i + 5)));
	return want.map((w, i) => {
		let sum = 0;
		for (let k = -4; k <= 4; k++) sum += Math.min(want[clamp(i + k, 0, n - 1)], least[clamp(i + k, 0, n - 1)]) / want[clamp(i + k, 0, n - 1)];
		return w * sum / 9;
	});
}

// drawnGround(x, z): height of the ground as drawn near the lakes (its triangles), or null elsewhere;
// textures: from waterTextures.js.
// given: a real course for the river below the dam and for the rivers that show on the lake's bare bed, each
// a list of [x, z] ({ out, in: [...] }), where the land is surveyed (site.js); nothing is searched for then.
export function createOutflow(THREE, basins, dams, world, shared, quality, { textures, drawnGround = () => null, given = null } = {}) {
	const list = basins.basins;
	const n = list.length;
	const router = createRouter(basins, world);
	const out = { count: 0, side: [], along: [], meta: [], index: [], dir: [] };
	// Overview weight: the big reservoirs' rivers stay visible from far away.
	const weightOf = (b) => smooth(0.4e6, 1.2e6, b.r.capacity);
	const strips = [];
	const lengths = new Array(n).fill(0);
	// The downstream lake an outflow runs into, if any (e.g. Courtright -> Wishon).
	const into = new Array(n).fill(null);
	const scales = list.map((b) => Math.max(0.7, Math.min(1.6, dams.info.get(b.r.id).scale)));
	const smooth = (a, b, x) => {
		const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
		return t * t * (3 - 2 * t);
	};
	const ground = (x, z) => router.surface(x, z) + router.OFFSET;
	// The strips lie on whichever is higher, the ground or its triangles, so no hump pokes through them.
	const drawn = (x, z) => Math.max(router.surface(x, z), Math.min(router.surface(x, z) + 0.4, drawnGround(x, z) ?? -Infinity)) + router.OFFSET;

	// Outflow paths first, biggest rivers first: a smaller river that reaches one already
	// laid down ends at the confluence instead of crossing it.
	const outSeq = new Array(n).fill(null);
	const joins = new Array(n).fill(null);
	const JOIN = 1.1;
	const cell = (x, z) => `${Math.floor(x / JOIN)},${Math.floor(z / JOIN)}`;
	const trunk = new Map();
	const endings = [];

	// Main-stem rivers and Delta channels on a coarse grid. An outflow never stops dead on a
	// slope: it runs on down the valley floor to the main stem it really feeds, into a lake, or
	// (far from any main stem, e.g. the Kings and Kern sinking into the Tulare basin) out onto
	// flat valley ground, where it fades.
	const STEM_CELL = 4;
	const ONWARD_MAX = 140;
	const stemGrid = new Map();
	const stemPts = [];
	const stems = given ? [] : stemLines(world);
	for (const line of stems) {
		for (const p of line) {
			p.reach = STEM_REACH[line.name] ?? Infinity;
			stemPts.push(p);
			const key = `${Math.floor(p[0] / STEM_CELL)},${Math.floor(p[1] / STEM_CELL)}`;
			if (!stemGrid.has(key)) stemGrid.set(key, []);
			stemGrid.get(key).push(p);
		}
	}
	const nearStem = (x, z, r) => {
		const cx = Math.floor(x / STEM_CELL);
		const cz = Math.floor(z / STEM_CELL);
		let best = null;
		let bd = r;
		for (let i = -1; i <= 1; i++) {
			for (let j = -1; j <= 1; j++) {
				for (const p of stemGrid.get(`${cx + i},${cz + j}`) ?? []) {
					const d = Math.hypot(p[0] - x, p[1] - z);
					if (d < bd) {
						bd = d;
						best = p;
					}
				}
			}
		}
		return best;
	};
	const lakeAt = (x, z, own, s = 1.0) => list.find((o) => o !== own && Math.abs(x - o.cx) < o.reach && Math.abs(z - o.cz) < o.reach && o.sOf(...o.toLocal(x, z)) < s);
	const nearestStem = (x, z) => {
		let best = null;
		let bd = Infinity;
		for (const p of stemPts) {
			const d = Math.hypot(p[0] - x, p[1] - z);
			if (d < bd && d < p.reach) {
				bd = d;
				best = p;
			}
		}
		return [ best, bd ];
	};
	const ground2 = (x, z) => router.surface(x, z);
	// The open sea or a bay (west of the Delta, whose islands also sit below sea level).
	const atSea = (x, z) => {
		const [ lon, lat ] = world.unproject(x, z);
		return lon < -121.86 && world.metresAt(lon, lat) <= 0;
	};
	const slopeAt = (x, z) => Math.hypot(ground2(x + 1, z) - ground2(x - 1, z), ground2(x, z + 1) - ground2(x, z - 1)) / 2;
	// Lowest ground a little way round a point, relative to it: >= 0 means water there sits in a
	// hollow with nowhere lower to go.
	const dropAt = (x, z) => {
		let drop = Infinity;
		for (let k = 0; k < 16; k++) drop = Math.min(drop, ground2(x + Math.cos(k * Math.PI / 8) * 1.5, z + Math.sin(k * Math.PI / 8) * 1.5) - ground2(x, z));
		return drop;
	};
	const dangles = (x, z) => dropAt(x, z) < -0.2 && slopeAt(x, z) >= 0.1;
	// Carry a ground path on from where steepest descent gave up: down the valley floor
	// (lowest ground in a cone around the way to the nearest main stem), never climbing.
	function onward(pts, own) {
		// A river that reaches another lake ends at its shore.
		const enters = pts.findIndex(([ x, z ], i) => i > 2 && lakeAt(x, z, own));
		if (enters > 0) return pts.slice(0, enters + 1);
		// A river whose own descent already crosses a small coastal main stem ends where it meets it
		// (the Central Valley rivers' outflows run on down their canyons to where they join).
		const meets = pts.findIndex(([ x, z ], i) => i > 2 && nearStem(x, z, 1.2)?.reach < Infinity);
		if (meets > 0) return [ ...pts.slice(0, meets + 1), nearStem(...pts[meets], 1.2) ];
		const out = pts.slice();
		let [ px, pz ] = out[out.length - 1];
		if (nearStem(px, pz, 1.2) || lakeAt(px, pz, own)) return out;
		const prev = out[Math.max(0, out.length - 3)];
		let hx = px - prev[0];
		let hz = pz - prev[1];
		let [ tgt, td ] = nearestStem(px, pz);
		const reach = td < ONWARD_MAX;
		if (Math.hypot(hx, hz) < 1e-6) [ hx, hz ] = [ tgt[0] - px, tgt[1] - pz ];
		let l = Math.hypot(hx, hz) || 1;
		hx /= l;
		hz /= l;
		let low = ground2(px, pz);
		const STEP = router.STEP;
		const steps = Math.ceil((reach ? td * 2.5 : 90) / STEP);
		for (let s = 0; s < steps; s++) {
			// Far from any main stem: run on until the ground levels out onto a valley floor.
			if (!reach && s * STEP > 10) {
				const sl = Math.hypot(ground2(px + 1, pz) - ground2(px - 1, pz), ground2(px, pz + 1) - ground2(px, pz - 1)) / 2;
				if (sl < 0.08) break;
			}
			if (reach && s % 20 === 19) [ tgt ] = nearestStem(px, pz);
			let bx = hx;
			let bz = hz;
			if (reach) {
				const tl = Math.hypot(tgt[0] - px, tgt[1] - pz) || 1;
				bx = hx * 0.45 + ((tgt[0] - px) / tl) * 0.55;
				bz = hz * 0.45 + ((tgt[1] - pz) / tl) * 0.55;
				l = Math.hypot(bx, bz) || 1;
				bx /= l;
				bz /= l;
			}
			let best = null;
			for (let a = -1.4; a <= 1.4001; a += 0.2) {
				const dx = bx * Math.cos(a) - bz * Math.sin(a);
				const dz = bx * Math.sin(a) + bz * Math.cos(a);
				const q = [ px + dx * STEP, pz + dz * STEP ];
				const g = ground2(...q);
				const score = g + Math.abs(a) * (reach ? 0.05 : 0.02);
				if (!best || score < best.score) best = { q, g, score, dx, dz };
			}
			// Never back over the dam into its own lake.
			{
				const [ uq, vq ] = own.toLocal(...best.q);
				if (uq > own.dam.u - 0.3 && own.sOf(uq, vq) < 1.3) best.g = Infinity;
			}
			if (best.g > low + CLIMB * 0.8) {
				// Blocked ahead: any way round that does not climb, short of turning back on itself.
				for (let a = -2.6; a <= 2.6001; a += 0.2) {
					const dx = hx * Math.cos(a) - hz * Math.sin(a);
					const dz = hx * Math.sin(a) + hz * Math.cos(a);
					const q = [ px + dx * STEP, pz + dz * STEP ];
					const g = ground2(...q);
					const [ uq, vq ] = own.toLocal(...q);
					if (uq > own.dam.u - 0.3 && own.sOf(uq, vq) < 1.3) continue;
					if (g < best.g) best = { q, g, score: g, dx, dz };
				}
				if (best.g > low + CLIMB * 0.8) break;
			}
			[ px, pz ] = best.q;
			out.push(best.q);
			hx = hx * 0.5 + best.dx * 0.5;
			hz = hz * 0.5 + best.dz * 0.5;
			l = Math.hypot(hx, hz) || 1;
			hx /= l;
			hz /= l;
			low = Math.min(low, best.g);
			const hit = nearStem(px, pz, 1.2);
			if (hit) {
				out.push(hit);
				break;
			}
			if (lakeAt(px, pz, own) || atSea(px, pz)) break;
		}
		return out;
	}
	// Where a mapped main river starts at a dam (the American at Folsom, the Stanislaus at New
	// Melones, the Yuba a little below New Bullards Bar), the dam's outflow is that river: it eases
	// onto the mapped course and ends on it, instead of running down the valley beside it as a second one.
	function ontoOwnStem(toe, own, lead) {
		const line = stems.find((l) => STEM_DAM[l.name] === own.r.id);
		if (!line) return null;
		const start = lead ? lead[lead.length - 1] : toe;
		let at = 0;
		let bd = Infinity;
		line.forEach((p, i) => {
			const d = Math.hypot(p[0] - start[0], p[1] - start[1]);
			if (d < bd) [ bd, at ] = [ d, i ];
		});
		if (bd > (lead ? 6 : 3)) return null;
		const [ ox, oz ] = [ start[0] - line[at][0], start[1] - line[at][1] ];
		const pts = lead ? lead.slice() : [ toe ];
		let run = 0;
		for (let i = at + 1; i < line.length && run < 11; i++) {
			const seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
			for (let k = 1, m = Math.max(1, Math.round(seg / router.STEP)); k <= m; k++) {
				const t = k / m;
				const ease = 1 - smooth(0, 9, run + seg * t);
				const p = [ line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t + ox * ease, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t + oz * ease ];
				// Stays on the downstream side of its dam.
				if (own.toLocal(...p)[0] < own.dam.u - 0.6) pts.push(p);
			}
			run += seg;
		}
		return pts.length > 12 ? pts : null;
	}
	// The first reach of a dam's river lies on the floor of the canyon carved below the dam. Where a
	// route leaves that floor (the mapped river or the lowest ground of the coarse grid lies beside the
	// canyon) it would climb the canyon's side, so it is traced again from the canyon's lower end.
	function throughCanyon(toe, own, pts) {
		const from = own.u0 - own.toLocal(...toe)[0];
		const to = own.canyon * 0.72;
		if (to - from < 2) return pts;
		let off = 0;
		let low = Infinity;
		let climb = 0;
		let run = 0;
		for (let i = 0; i < pts.length && run < own.canyon * 1.5; i++) {
			if (i) run += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
			const [ u, v ] = own.toLocal(...pts[i]);
			const d = own.u0 - u;
			if (d > 0 && d < to) off = Math.max(off, Math.abs(v - own.midAt(d)));
			const g = ground2(...pts[i]);
			climb = Math.max(climb, g - low);
			low = Math.min(low, g);
		}
		if (off < own.floorHalf * 1.1 && climb < 0.3 && run >= Math.min(8, own.canyon * 0.7)) return pts;
		const lead = [];
		const v0 = own.toLocal(...toe)[1] - own.midAt(from);
		for (let d = from; d <= to; d += router.STEP) {
			const p = own.toWorld(own.u0 - d, own.midAt(d) + v0 * (1 - smooth(from, from + 2, d)));
			if (lakeAt(...p, own, 1.05)) {
				// (the next lake begins right below: the river keeps to the canyon until it is there)
				return d - from > 1.2 ? [ ...lead, p ] : pts;
			}
			lead.push(p);
		}
		const stem = ontoOwnStem(toe, own, lead);
		if (stem) return stem;
		const [ a, b ] = [ lead[lead.length - 4] ?? lead[0], lead[lead.length - 1] ];
		const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
		const rest = router.downhill(b, [ (b[0] - a[0]) / l, (b[1] - a[1]) / l ], 24 + own.Lu * 2.4, { avoid: own });
		return onward([ ...lead, ...rest.slice(1) ], own);
	}
	function upValley(own, maxLen) {
		let u = 0;
		while (u < own.Lu * 2 && own.sOf(u, 0) < 1) u += 0.2;
		let [ px, pz ] = own.toWorld(u + 0.3, 0);
		const path = [ [ px, pz ] ];
		let high = ground2(px, pz);
		let [ hx, hz ] = own.eu;
		const STEP = router.STEP;
		for (let walked = 0; walked < maxLen; walked += STEP) {
			let best = null;
			for (let a = -1.2; a <= 1.2001; a += 0.2) {
				const dx = hx * Math.cos(a) - hz * Math.sin(a);
				const dz = hx * Math.sin(a) + hz * Math.cos(a);
				const q = [ px + dx * STEP, pz + dz * STEP ];
				const g = ground2(...q);
				if (g < high - CLIMB * 0.8 || own.sOf(...own.toLocal(...q)) < 1) continue;
				const score = g + Math.abs(a) * 0.05;
				if (!best || score < best.score) best = { q, g, score, dx, dz };
			}
			if (!best) break;
			[ px, pz ] = best.q;
			path.push(best.q);
			high = Math.max(high, best.g);
			hx = hx * 0.55 + best.dx * 0.3 + own.eu[0] * 0.15;
			hz = hz * 0.55 + best.dz * 0.3 + own.eu[1] * 0.15;
			const l = Math.hypot(hx, hz) || 1;
			hx /= l;
			hz /= l;
		}
		return path.reverse();
	}
	// Carry an inflow on from the full-pool shore down the lake bed toward the dam, so it always
	// reaches the water however low the lake is (the part under water is hidden).
	// Carry an inflow on from the full-pool shore across the lake bed to its deepest point, so it
	// meets the water however low the lake is (the part under water is hidden). The route is the
	// one water itself would take: a priority flood from the shore (lowest pass first) to the bottom.
	function intoBed(pts, own) {
		const out = pts.slice();
		const H = 0.4;
		const [ ua, ub ] = [ own.u0 - 0.5, own.Lu * 1.4 ];
		const [ va, vb ] = [ -own.Lv * 1.4, own.Lv * 1.4 ];
		const nu = Math.ceil((ub - ua) / H) + 1;
		const nv = Math.ceil((vb - va) / H) + 1;
		const N = nu * nv;
		const hgt = new Float32Array(N).fill(Infinity);
		let bottom = -1;
		for (let i = 0; i < nu; i++) {
			for (let j = 0; j < nv; j++) {
				const u = ua + i * H;
				const v = va + j * H;
				const sv = own.sOf(u, v);
				if (sv > 1.1 || u < own.dam.u + 0.4) continue;
				const k = i * nv + j;
				hgt[k] = ground2(...own.toWorld(u, v));
				if (sv < 1 && (bottom < 0 || hgt[k] < hgt[bottom])) bottom = k;
			}
		}
		const [ sx, sz ] = out[out.length - 1];
		const [ su, sv ] = own.toLocal(sx, sz);
		let start = -1;
		let sd = Infinity;
		for (let k = 0; k < N; k++) {
			if (hgt[k] === Infinity) continue;
			const d = Math.hypot(ua + Math.floor(k / nv) * H - su, va + (k % nv) * H - sv);
			if (d < sd) {
				sd = d;
				start = k;
			}
		}
		if (start < 0 || bottom < 0) return out;
		const key = new Float32Array(N).fill(Infinity);
		const prev = new Int32Array(N).fill(-1);
		const done = new Uint8Array(N);
		const heap = [];
		const push = (k) => {
			heap.push(k);
			let c = heap.length - 1;
			while (c > 0) {
				const p = (c - 1) >> 1;
				if (key[heap[p]] <= key[heap[c]]) break;
				[ heap[p], heap[c] ] = [ heap[c], heap[p] ];
				c = p;
			}
		};
		const pop = () => {
			const top = heap[0];
			const last = heap.pop();
			if (heap.length) {
				heap[0] = last;
				let c = 0;
				for (;;) {
					const l = c * 2 + 1;
					const r = l + 1;
					let m = c;
					if (l < heap.length && key[heap[l]] < key[heap[m]]) m = l;
					if (r < heap.length && key[heap[r]] < key[heap[m]]) m = r;
					if (m === c) break;
					[ heap[m], heap[c] ] = [ heap[c], heap[m] ];
					c = m;
				}
			}
			return top;
		};
		key[start] = hgt[start];
		push(start);
		while (heap.length) {
			const k = pop();
			if (done[k]) continue;
			done[k] = 1;
			if (k === bottom) break;
			const i = Math.floor(k / nv);
			const j = k % nv;
			for (const [ di, dj ] of [ [ 1, 0 ], [ -1, 0 ], [ 0, 1 ], [ 0, -1 ], [ 1, 1 ], [ 1, -1 ], [ -1, 1 ], [ -1, -1 ] ]) {
				const ii = i + di;
				const jj = j + dj;
				if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
				const q = ii * nv + jj;
				if (done[q] || hgt[q] === Infinity) continue;
				// Lowest pass first; among equal passes, the lower ground.
				const kq = Math.max(key[k], hgt[q]) + hgt[q] * 1e-3;
				if (kq < key[q]) {
					key[q] = kq;
					prev[q] = k;
					push(q);
				}
			}
		}
		if (!done[bottom]) return out;
		const route = [];
		for (let k = bottom; k >= 0 && k !== start; k = prev[k]) route.push(own.toWorld(ua + Math.floor(k / nv) * H, va + (k % nv) * H));
		return out.concat(route.reverse());
	}
	// Where (well down the line) it turns by more than about 70 degrees over 1.5 units either side
	// just after its lowest point so far, i.e. it can only go on by climbing round a corner: the
	// last point on that low flat.
	function sharpLow(seq) {
		const al = [ 0 ];
		for (let i = 1; i < seq.length; i++) al.push(al[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][2] - seq[i - 1][2]));
		let low = Infinity;
		for (let i = 0, j = 0, k = 0; i < seq.length; i++) {
			low = Math.min(low, seq[i][1]);
			while (j < i && al[i] - al[j] > 1.5) j++;
			while (k < seq.length - 1 && al[k] - al[i] < 1.5) k++;
			if (j === i || k === i || al[i] < 12) continue;
			const ax = seq[i][0] - seq[j][0];
			const az = seq[i][2] - seq[j][2];
			const bx = seq[k][0] - seq[i][0];
			const bz = seq[k][2] - seq[i][2];
			const cos = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1);
			if (cos >= 0.34) continue;
			// Fade out on the flat just before the corner, if it climbs there from its low.
			for (let m = i; m >= j; m--) if (seq[m][1] < low + 0.08) return m;
		}
		return -1;
	}
	// Smoothing radius: about one cell of the elevation grid (finer grid at high quality).
	const SMOOTH = given ? 0.4 : quality === "low" ? 2.2 : 2;
	const order = list.map((_, i) => i).sort((a, b) => list[b].r.capacity - list[a].r.capacity);
	for (const di of order) {
		const b = list[di];
		if (!riverBelow(b.r.id)) {
			outSeq[di] = [];
			continue;
		}
		const info = dams.info.get(b.r.id);
		// From the downstream toe, along the canyon floor, then downhill.
		// Arch dams bulge upstream, so start below the dam line, never in the lake.
		// The search starts from the foot of the face's full run (info.routeFrom), which can lie
		// out beyond where the face goes under high ground downstream (Perris).
		const foot = [ info.toePoint[0], info.toePoint[2] ];
		const from = info.routeFrom ?? foot;
		const fromU = info.routeU ?? info.toeU;
		const toe = fromU <= b.dam.u - 0.6 ? from : b.toWorld(b.dam.u - 0.6, b.toLocal(...from)[1]);
		const search = () => throughCanyon(toe, b, ontoOwnStem(toe, b) ?? onward(router.downhill(toe, [ -b.eu[0], -b.eu[1] ], 24 + b.Lu * 2.4, { avoid: b }), b));
		let seq = given ? given.out.map(([ x, z ]) => [ x, ground(x, z), z ]) : router.drape(search());
		// The river itself leaves from the foot of the face as it shows, running straight (never
		// below where it starts) to where the search began.
		if (!given && Math.hypot(toe[0] - foot[0], toe[1] - foot[1]) > 0.005 && seq.length) {
			const steps = Math.ceil(Math.hypot(toe[0] - foot[0], toe[1] - foot[1]) / 0.3);
			for (let k = steps - 1; k >= 0; k--) {
				const x = foot[0] + (toe[0] - foot[0]) * k / steps;
				const z = foot[1] + (toe[1] - foot[1]) * k / steps;
				seq.unshift([ x, Math.max(seq[0][1], ground(x, z)), z ]);
			}
		}
		for (let k = 6; k < seq.length; k++) {
			const [ x, , z ] = seq[k];
			let hit = null;
			for (let i = -1; i <= 1 && !hit; i++) {
				for (let j = -1; j <= 1 && !hit; j++) {
					for (const t of trunk.get(`${Math.floor(x / JOIN) + i},${Math.floor(z / JOIN) + j}`) ?? []) {
						if (t.di !== di && Math.hypot(t.p[0] - x, t.p[2] - z) < JOIN) {
							hit = t;
							break;
						}
					}
				}
			}
			if (hit) {
				seq = seq.slice(0, k);
				const last = seq[seq.length - 1];
				// Run on into the bigger river, unless that point lies back the way it came.
				const prev = seq[Math.max(0, seq.length - 4)];
				const ax = last[0] - prev[0];
				const az = last[2] - prev[2];
				const bx = hit.p[0] - last[0];
				const bz = hit.p[2] - last[2];
				if ((ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1) > -0.34) seq.push([ hit.p[0], Math.min(last[1], hit.p[1]), hit.p[2] ]);
				joins[di] = list[hit.di].r.id;
				break;
			}
		}
		// The traced course follows the elevation grid cell by cell: smooth it at that scale (and blend
		// the lead-in from the dam into it), keeping both ends and never letting it climb.
		seq = smoothCourse(seq, ground, { radius: SMOOTH, climb: given ? null : CLIMB * 0.97 });
		outSeq[di] = seq;
		for (const p of seq) {
			const key = cell(p[0], p[2]);
			if (!trunk.has(key)) trunk.set(key, []);
			trunk.get(key).push({ p, di });
		}
	}

	// One that stops just short of another dam's river, below that dam, runs on into it.
	outSeq.forEach((seq, di) => {
		if (joins[di] || seq.length < 7) return;
		const [ ex, ey, ez ] = seq[seq.length - 1];
		const [ px, , pz ] = seq[seq.length - 5];
		let near = null;
		outSeq.forEach((other, oi) => {
			if (oi === di || joins[oi] === list[di].r.id || list[oi].toLocal(ex, ez)[0] > list[oi].dam.u) return;
			for (const p of other) {
				const d = Math.hypot(p[0] - ex, p[2] - ez);
				if (d > 6 || (p[0] - ex) * (ex - px) + (p[2] - ez) * (ez - pz) <= 0) continue;
				// (round a rise in the ground rather than over it)
				let rise = 0;
				for (let t = 0.1; t < 1; t += 0.1) rise = Math.max(rise, ground(ex + (p[0] - ex) * t, ez + (p[2] - ez) * t) - ey);
				const cost = d + 12 * Math.max(0, rise - 0.1);
				if (cost < 7 && (!near || cost < near.cost)) near = { p, d, oi, cost };
			}
		});
		if (!near) return;
		const n = Math.max(1, Math.round(near.d / 0.3));
		for (let k = 1; k <= n; k++) {
			const x = ex + (near.p[0] - ex) * k / n;
			const z = ez + (near.p[2] - ez) * k / n;
			seq.push([ x, Math.min(Math.max(ground(x, z), near.p[1]), ey + CLIMB * 0.9), z ]);
		}
		joins[di] = list[near.oi].r.id;
	});

	// Inflow of each lake: traced from its upstream shore up the valley floor (lowest ground that
	// never drops going upstream, so the river never climbs going down), then carried from the shore
	// across the lake bed toward the dam, so it meets the water at any level.
	// (none above a lake that pipes fill, see js/waterFrom.js)
	const inSeqs = given ? [ [] ] : list.map((b) => (riverShare(b.r.id) === 0 ? [] : smoothCourse(router.drape(intoBed(upValley(b, b.Lu * 1.6 + 12), b)), ground, { radius: SMOOTH, climb: CLIMB * 0.97 })));
	const fed = new Set(); // lakes whose inflow is the river of the dam above
	// A lake fed by the river of the dam just above it (Camanche by Pardee) has that river for its
	// inflow: a second one would have to come round the end of that dam.
	inSeqs.forEach((seq, i) => {
		const above = list.findIndex((o, oi) => {
			if (oi === i || !outSeq[oi]?.length || !seq.some((p) => o.holds(...o.toLocal(p[0], p[2])) > 0.5 && Math.hypot(p[0] - o.cx, p[2] - o.cz) < o.reach)) return false;
			const end = outSeq[oi][outSeq[oi].length - 1];
			return list[i].sOf(...list[i].toLocal(end[0], end[2])) < 1.6;
		});
		if (above < 0) return;
		fed.add(i);
		// (it carries on down the bare bed to the water, however low that is)
		const from = outSeq[above].slice(-4).map((p) => [ p[0], p[2] ]);
		seq.length = 0;
		seq.push(...smoothCourse(router.drape(intoBed(from, list[i])), ground, { radius: SMOOTH, climb: CLIMB * 0.97 }));
	});
	// A dam's river that ends in the next lake down runs on over that lake's bed to its deepest part,
	// so it still meets the water in a drought (what lies under water is hidden).
	outSeq.forEach((seq, di) => {
		if (joins[di] || seq.length < 7) return;
		const [ ex, , ez ] = seq[seq.length - 1];
		const lake = lakeAt(ex, ez, list[di], 1.12);
		if (!lake || lake.toLocal(ex, ez)[0] < lake.dam.u) return;
		const bed = router.drape(intoBed([ [ ex, ez ] ], lake)).slice(1);
		if (bed.length > 2) outSeq[di] = [ ...smoothCourse([ ...seq, ...bed ], ground, { radius: SMOOTH, climb: CLIMB * 0.97 }) ];
	});
	// Near a point of another line? (its bounding box first, so far-off lines cost nothing)
	const boxOf = (sq) => sq.reduce((o, p) => [ Math.min(o[0], p[0]), Math.min(o[1], p[2]), Math.max(o[2], p[0]), Math.max(o[3], p[2]) ], [ Infinity, Infinity, -Infinity, -Infinity ]);
	const MEET = 0.45;
	const meetAt = (sq, box, x, z) => (x < box[0] - MEET || z < box[1] - MEET || x > box[2] + MEET || z > box[3] + MEET ? undefined : sq.find((q) => Math.hypot(q[0] - x, q[2] - z) < MEET));
	// Two inflows that share a valley above their lakes (Courtright's and Wishon's) must not weave
	// over each other: one of them begins below the last place they meet on open ground.
	const lastMeet = (a, b) => {
		const box = boxOf(b);
		for (let k = a.length - 1; k >= 0; k--) {
			if (meetAt(b, box, a[k][0], a[k][2]) && !lakeAt(a[k][0], a[k][2], null, 1.0)) return k;
		}
		return -1;
	};
	for (let a = 0; a < n; a++) {
		for (let b = a + 1; b < n; b++) {
			if (Math.hypot(list[a].cx - list[b].cx, list[a].cz - list[b].cz) > list[a].Lu * 3 + list[b].Lu * 3) continue;
			const ka = lastMeet(inSeqs[a], inSeqs[b]);
			if (ka < 0) continue;
			const kb = lastMeet(inSeqs[b], inSeqs[a]);
			const [ seq, k ] = inSeqs[a].length - ka >= inSeqs[b].length - kb ? [ inSeqs[a], ka ] : [ inSeqs[b], kb ];
			if (seq.length - k > 8) seq.splice(0, k);
		}
	}
	// A river that runs into a lake and meets that lake's own inflow on the way ends there, as a
	// confluence, instead of crossing it.
	const inBoxes = inSeqs.map(boxOf);
	outSeq.forEach((seq, di) => {
		if (!seq || seq.length < 8 || joins[di]) return;
		let cut = null;
		for (let k = 6; k < seq.length && !cut; k++) {
			for (const [ oi, other ] of inSeqs.entries()) {
				if (oi === di || other.length <= 6) continue;
				const q = meetAt(other, inBoxes[oi], seq[k][0], seq[k][2]);
				if (q) cut = [ k, q ];
			}
		}
		// Another dam's river may already end further down this one.
		if (!cut || outSeq.some((o, oi) => joins[oi] === list[di].r.id && seq.findIndex((p) => Math.hypot(p[0] - o[o.length - 1][0], p[2] - o[o.length - 1][2]) < 1.2) >= cut[0])) return;
		seq.length = cut[0];
		const last = seq[seq.length - 1];
		// (its last step onto the other's middle only where that is not a sharp turn)
		const prev = seq[Math.max(0, seq.length - 5)];
		const [ ax, az, bx, bz ] = [ last[0] - prev[0], last[2] - prev[2], cut[1][0] - last[0], cut[1][2] - last[2] ];
		if (ax * bx + az * bz > 0.6 * Math.hypot(ax, az) * Math.hypot(bx, bz)) seq.push([ cut[1][0], Math.min(last[1], cut[1][1]), cut[1][2] ]);
	});

	list.forEach((b, di) => {
		const info = dams.info.get(b.r.id);
		const sc = scales[di];
		const seq = outSeq[di];
		if (seq.length > 2) {
			// A river that stops just short of a main stem runs on onto it, so the two ribbons meet:
			// from the point of its last stretch closest to the stem, and never turning back.
			let onto = null;
			if (!joins[di] && nearStem(seq[seq.length - 1][0], seq[seq.length - 1][2], 1.6)) {
				let bestK = seq.length - 1;
				let bestD = Infinity;
				// Over its last few units (the course is evenly spaced, about 0.3 apart).
				for (let k = seq.length - 1, d0 = 0; k >= 3 && d0 < 9; d0 += Math.hypot(seq[k][0] - seq[k - 1][0], seq[k][2] - seq[k - 1][2]), k--) {
					const q = nearStem(seq[k][0], seq[k][2], 2.5);
					const d = q ? Math.hypot(q[0] - seq[k][0], q[1] - seq[k][2]) : Infinity;
					if (d < bestD - 0.02) {
						bestD = d;
						bestK = k;
					}
				}
				seq.length = bestK + 1;
				const t = seq[bestK];
				const h = seq[bestK - 3];
				const q = nearStem(t[0], t[2], 2.5);
				const dx = t[0] - h[0];
				const dz = t[2] - h[2];
				if (q && (q[0] - t[0]) * dx + (q[1] - t[2]) * dz >= -0.26 * Math.hypot(q[0] - t[0], q[1] - t[2]) * Math.hypot(dx, dz)) onto = q;
				// Meet the stem at a slant, a little way down it, rather than square on to the nearest point.
				if (onto) {
					const hl = Math.hypot(dx, dz) || 1;
					let bestCos = -2;
					for (let i = -1; i <= 1; i++) {
						for (let j = -1; j <= 1; j++) {
							for (const p of stemGrid.get(`${Math.floor(t[0] / STEM_CELL) + i},${Math.floor(t[2] / STEM_CELL) + j}`) ?? []) {
								const d = Math.hypot(p[0] - t[0], p[1] - t[2]);
								if (d < 0.5 || d > 3) continue;
								const cos = ((p[0] - t[0]) * dx + (p[1] - t[2]) * dz) / (d * hl);
								if (cos > bestCos + 0.02) {
									bestCos = cos;
									onto = p;
								}
							}
						}
					}
				}
			}
			const tail = seq[seq.length - 1];
			if (onto && Math.hypot(onto[0] - tail[0], onto[1] - tail[2]) > 0.3) {
				const n = Math.ceil(Math.hypot(onto[0] - tail[0], onto[1] - tail[2]) / 0.4);
				for (let k = 1; k <= n; k++) {
					const x = tail[0] + (onto[0] - tail[0]) * k / n;
					const z = tail[2] + (onto[1] - tail[2]) * k / n;
					seq.push([ x, ground(x, z), z ]);
				}
				// Curve into that last reach rather than turning onto it at a corner (only the tail moves:
				// other rivers may already end on the line further up).
				const m = seq.length - n - 1;
				const a0 = seq.map((_, i) => smooth(m - 20, m - 4, i));
				const s2 = [ ...smoothCourse(seq, ground, { radius: SMOOTH, climb: given ? null : CLIMB * 0.97, alpha0: a0 }) ]; // (a copy: a very short river comes back as the same array)
				seq.length = 0;
				seq.push(...s2);
			}
			// A river that would fade out anyway, and whose only way on from a flat low turns sharply
			// back up over a rise (the grid's ridges are too coarse to show where it really goes), fades
			// out on that flat instead of climbing round a square corner.
			if (!joins[di] && !nearStem(seq[seq.length - 1][0], seq[seq.length - 1][2], 1.6) && !lakeAt(seq[seq.length - 1][0], seq[seq.length - 1][2], b, 1.4) && !atSea(seq[seq.length - 1][0], seq[seq.length - 1][2])) {
				const cut = given ? -1 : sharpLow(seq);
				// Rivers that join this one must all join above the cut.
				const joinAt = (sq) => {
					const e = sq[sq.length - 1];
					let bi = 0;
					seq.forEach((p, i) => {
						if (Math.hypot(p[0] - e[0], p[2] - e[2]) < Math.hypot(seq[bi][0] - e[0], seq[bi][2] - e[2])) bi = i;
					});
					return bi;
				};
				if (cut > 0 && list.every((o, oi) => joins[oi] !== b.r.id || (outSeq[oi] && joinAt(outSeq[oi]) < cut - 3))) seq.length = cut + 1;
			}
			// One that would still fade out on a slope with lower ground beside it stops a little sooner,
			// at the last place the ground levels out or holds the water.
			if (!given && !joins[di] && !list.some((o, oi) => joins[oi] === b.r.id)) {
				const [ x, , z ] = seq[seq.length - 1];
				if (!nearStem(x, z, 1.6) && !lakeAt(x, z, b, 1.4) && !atSea(x, z)) {
					let k = seq.length - 1;
					while (k > seq.length * 0.7 && dangles(seq[k][0], seq[k][2])) k--;
					if (k > seq.length * 0.7) seq.length = k + 1;
				}
			}
			// How the river ends: at another dam's river, a main stem, a lake, or fading out on
			// flat valley ground. Only the last fades; the others run on into what they meet.
			const [ ex, , ez ] = seq[seq.length - 1];
			const ending = joins[di] ? "river" : nearStem(ex, ez, 1.6) ? "stem" : lakeAt(ex, ez, b, 1.4) ? "lake" : atSea(ex, ez) ? "sea" : "fade";
			const slope = slopeAt(ex, ez);
			const drop = dropAt(ex, ez);
			endings.push({ id: b.r.id, ending, x: +ex.toFixed(2), z: +ez.toFixed(2), slope: +slope.toFixed(3), drop: +drop.toFixed(3), length: 0 });
			const st = stripGeometry(seq, out, { dam: di, kind: KIND.OUTFLOW, joins: ending !== "fade", weight: weightOf(b) });
			endings[endings.length - 1].length = +st.length.toFixed(1);
			// Narrow at the outlet, wide tailrace, then a natural river width.
			// A river that fades out (sinking into the valley floor) dwindles over its last stretch.
			const total = st.length;
			const dwindle = ending === "fade" ? (d) => 0.06 + 0.94 * smooth(0, 14, total - d) : () => 1;
			// (at least as wide as the water that falls over a concrete dam's crest)
			const foot = Math.max(0.55, Math.min(1.2, (info.sheetHalf ?? 0) / sc));
			const shape = given ? (i, d) => 0.47 * dwindle(d) : (i, d) => sc * (foot + (1 - foot) * smooth(0, 3, d)) * (1 - 0.5 * smooth(5, 16, d)) * dwindle(d);
			const [ ax, az ] = [ seq[4][0] - seq[0][0], seq[4][2] - seq[0][2] ];
			const out0 = [ ax / Math.hypot(ax, az), az / Math.hypot(ax, az) ];
			strips.push({ ...st, calm: Boolean(given), kind: KIND.OUTFLOW, dam: di, taper: [ false, ending === "fade" ], centre: seq, shape, sample: (x, z, y) => {
				// At the foot of the dam the water is level from bank to bank and lies on the true ground,
				// where the wall's toe was set.
				const own = router.surface(x, z) + router.OFFSET;
				const down = Math.max(0, (x - seq[0][0]) * out0[0] + (z - seq[0][2]) * out0[1]);
				const level = Math.min(own, y + 0.01);
				return level + (drawn(x, z) - level) * smooth(0.2, 2, down);
			} });
			lengths[di] = st.length;
			const end = seq[seq.length - 1];
			const next = list.find((o) => o !== b && o.sOf(...o.toLocal(end[0], end[2])) < 1.4);
			if (next) into[di] = next.r.id;
		}

		for (const line of given?.in ?? []) {
			const seq = smoothCourse(line.map(([ x, z ]) => [ x, ground(x, z), z ]), ground, { radius: SMOOTH });
			strips.push({ ...stripGeometry(seq, out, { dam: di, kind: KIND.INFLOW, weight: 0 }), kind: KIND.INFLOW, dam: di, centre: seq, shape: () => 0.8, sample: drawn });
		}
		// The same river again below a lake that lies on its way.
		for (const line of given?.on ?? []) {
			const seq = smoothCourse(line.map(([ x, z ]) => [ x, ground(x, z), z ]), ground, { radius: SMOOTH });
			strips.push({ ...stripGeometry(seq, out, { dam: di, kind: KIND.OUTFLOW, joins: true, weight: weightOf(b) }), calm: true, kind: KIND.OUTFLOW, dam: di, centre: seq, shape: () => 0.47, sample: drawn });
		}
		const inSeq = inSeqs[di];
		if (inSeq.length > 6) {
			const st = stripGeometry(inSeq, out, { dam: di, kind: KIND.INFLOW, weight: weightOf(b), joins: fed.has(di) });
			// It starts as a thread and grows down the valley, so it has no end that stands out on a hillside.
			const share = riverShare(b.r.id);
			const young = Math.min(16, st.length * 0.55);
			const shape = (i, d) => sc * share * (0.6 + 0.4 * (i / inSeq.length)) * (fed.has(di) ? 1 : 0.1 + 0.9 * smooth(0, young, d));
			strips.push({ ...st, kind: KIND.INFLOW, dam: di, centre: inSeq, shape, sample: drawn });
		}

		// Spillway chute (embankment dams): white water on the chute floor itself.
		// The chute's water runs on from the stilling basin over the ground to the dam's own river
		// (or the nearest river below), so it never ends in a field.
		if (info.chute) {
			// (dams.js carries its line over the bucket and on to the middle of the river.)
			const line = info.chute.slice();
			info.chuteLine = line;
			const st = stripGeometry(line, out, { dam: di, kind: KIND.CHUTE, weight: 1e6 });
			// On the concrete the floor height stands; past it the water lies on the ground.
			strips.push({ ...st, kind: KIND.CHUTE, dam: di, centre: line, shape: () => info.chuteWidth, sample: (x, z, y) => Math.max(y, drawn(x, z)) });
		}
	});

	// Main stems and Delta channels as the same ribbon, so close up a river below a dam runs on
	// into the Sacramento or San Joaquin instead of meeting a line that has faded out. Each
	// carries the release of the big dam above it; on the valley floor it never fades.
	const damIndex = new Map(list.map((b, i) => [ b.r.id, i ]));
	const mainRuns = [];
	for (const line of stems) {
		const di = damIndex.get(STEM_DAM[line.name] ?? "SHA");
		if (di === undefined) continue;
		// Only on the valley floor and away from the reservoirs' carved ground: in the foothill
		// canyons and around the lakes the outflow ribbons already run.
		// Start where the first dam's river joins it, so a dam's outflow and the main stem do not
		// run side by side below the dam.
		let from = 0;
		const joinsHere = endings.filter((e) => e.ending === "stem").map((e) => line.findIndex(([ x, z ]) => Math.hypot(x - e.x, z - e.z) < 1.7)).filter((i) => i >= 0);
		if (joinsHere.length) from = Math.min(...joinsHere);
		const runs = [];
		let run = [];
		for (const [ x, z ] of line.slice(from)) {
			if (!lakeAt(x, z, null, 1.0)) run.push([ x, ground2(x, z) + router.OFFSET, z ]);
			else if (run.length) {
				runs.push(run);
				run = [];
			}
		}
		if (run.length) runs.push(run);
		const wide = line.name in STEM_DAM ? 0.85 : 0.6;
		for (const seq of runs) if (seq.length >= 3) mainRuns.push({ line, di, wide, seq, taper: [ false, false ] });
	}
	// The waypoints are approximate, so a tributary can end (or a Delta channel start) a few
	// kilometres short of the river it meets. Close any such gap with a short reach to the nearest
	// point of the other ribbon; an end with no ribbon near it (a river whose dam is not drawn)
	// narrows to nothing instead of stopping square.
	const REACH = 9;
	// Rivers join rivers (or a dam's outflow); a Delta channel joins those first and another
	// channel only when no river is near, so two channels that start at one junction never
	// just hook onto each other, adrift from the river they leave.
	const outflowLines = strips.filter((st) => st.kind === KIND.OUTFLOW).map((st) => st.centre);
	const isRiver = (r) => r.line.name in STEM_DAM;
	const others = (self, any) => [ ...mainRuns.filter((r) => r !== self && (any || isRiver(r))).map((r) => r.seq), ...outflowLines ];
	for (const r of mainRuns) {
		for (const atEnd of [ false, true ]) {
			const end = atEnd ? r.seq[r.seq.length - 1] : r.seq[0];
			// (a main stem that starts beside its own dam runs out of that dam's river, below)
			const lake = lakeAt(end[0], end[2], null, 1.6);
			if ((lake && (atEnd || STEM_DAM[r.line.name] !== lake.r.id)) || atSea(end[0], end[2])) continue;
			let pool = others(r, false);
			// Nearest point of another river that the line can reach without turning back on itself
			// (the reach leaves within about 105 degrees of the line's own heading at that point).
			const nearest = (p, i) => {
				const j = Math.max(0, Math.min(r.seq.length - 1, i + (atEnd ? -3 : 3)));
				const hx = p[0] - r.seq[j][0];
				const hz = p[2] - r.seq[j][2];
				const hl = Math.hypot(hx, hz) || 1;
				let best = null;
				let bd = Infinity;
				for (const seq of pool) {
					for (const q of seq) {
						const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
						if (d > 0.5 && ((q[0] - p[0]) * hx + (q[2] - p[2]) * hz) / (d * hl) < 0.34) continue;
						if (d < bd) {
							bd = d;
							best = q;
						}
					}
				}
				return [ bd, best ];
			};
			// Where along its last (or first) stretch the line comes closest to another river: a
			// waypoint end that overshoots past the junction is cut back there, so the join never
			// doubles back into a hook.
			const span = Math.min(40, Math.floor(r.seq.length / 3));
			let pick = { i: atEnd ? r.seq.length - 1 : 0, d: Infinity, q: null };
			for (let k = 0; k <= span; k++) {
				const i = atEnd ? r.seq.length - 1 - k : k;
				const [ d, q ] = nearest(r.seq[i], i);
				if (d < pick.d - 0.05) pick = { i, d, q };
			}
			if (pick.d > REACH && !isRiver(r)) {
				pool = others(r, true);
				pick = { i: atEnd ? r.seq.length - 1 : 0, d: Infinity, q: null };
				for (let k = 0; k <= span; k++) {
					const i = atEnd ? r.seq.length - 1 - k : k;
					const [ d, q ] = nearest(r.seq[i], i);
					if (d < pick.d - 0.05) pick = { i, d, q };
				}
			}
			if (pick.d > REACH) {
				r.taper[atEnd ? 1 : 0] = true;
				continue;
			}
			if (atEnd) r.seq.length = pick.i + 1;
			else r.seq.splice(0, pick.i);
			if (pick.d <= 0.5) continue;
			const p = r.seq[atEnd ? r.seq.length - 1 : 0];
			const n = Math.ceil(pick.d / 0.5);
			const link = [];
			for (let k = 1; k <= n; k++) {
				const x = p[0] + (pick.q[0] - p[0]) * k / n;
				const z = p[2] + (pick.q[2] - p[2]) * k / n;
				link.push([ x, ground2(x, z) + router.OFFSET, z ]);
			}
			if (atEnd) r.seq.push(...link);
			else r.seq.unshift(...link.reverse());
		}
	}
	// Gap links are straight reaches: let each main stem curve into them.
	// A main river that starts where an outflow ends is that river, going on: the two are laid over each
	// other for a few units, so one fades into the other along one course.
	const LAP = 3.6;
	for (const r of mainRuns) {
		const [ x, , z ] = r.seq[0];
		const ahead = r.seq[Math.min(6, r.seq.length - 1)];
		let best = null;
		for (const st of strips) {
			if (st.kind !== KIND.OUTFLOW || st.length < LAP * 2) continue;
			const c = st.centre;
			const e = c[c.length - 1];
			if (Math.hypot(e[0] - x, e[2] - z) > 0.6) continue;
			const b = c[c.length - 8];
			const [ ux, uz, vx, vz ] = [ e[0] - b[0], e[2] - b[2], ahead[0] - x, ahead[2] - z ];
			const cos = (ux * vx + uz * vz) / ((Math.hypot(ux, uz) * Math.hypot(vx, vz)) || 1);
			if (cos > 0.5 && (!best || cos > best.cos)) best = { cos, st };
		}
		if (!best) continue;
		const { st } = best;
		r.after = st;
		r.seq = [ ...st.centre.filter((_, i) => st.length - st.alongs[i] < LAP && i < st.centre.length - 1), ...r.seq.slice(1) ];
	}
	for (const r of mainRuns) {
		const smoothed = (radius) => smoothCourse(r.seq, (x, z) => ground2(x, z) + router.OFFSET, { radius, spacing: 0.5 });
		// (Not so smooth that it cuts the corner where it takes over from the outflow.)
		const e = r.after?.centre[r.after.rows - 1];
		const off = (seq) => e ? Math.min(...seq.map((p) => Math.hypot(p[0] - e[0], p[2] - e[2]))) : 0;
		r.seq = [ 1.5, 0.9, 0.5 ].map((k) => () => smoothed(SMOOTH * k)).reduce((seq, next) => seq && off(seq) < 0.6 ? seq : next(), null);
	}
	for (const { line, di, wide, seq, taper, after } of mainRuns) {
		{
			// The ribbon carries the main stem from close up to the state view (where a cheap line
			// takes over), so a river below a dam always has the main stem it runs into. Narrower where the ground slopes
			// steeply across it, so it never bridges a valley side.
			const st = stripGeometry(seq, out, { dam: di, kind: KIND.MAIN, joins: true, weight: after ? 1 : 0 });
			const narrow = seq.map((p, i) => {
				const [ sx, sz ] = st.frames[i];
				const cross = Math.abs(ground2(p[0] + sx * 1.5, p[2] + sz * 1.5) - ground2(p[0] - sx * 1.5, p[2] - sz * 1.5)) / 3;
				return Math.max(0.45, 1 - cross * 1.6);
			});
			const along = [ 0 ];
			for (let i = 1; i < seq.length; i++) along.push(along[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][2] - seq[i - 1][2]));
			const total = along[along.length - 1];
			const ends = (i) => (taper[0] ? smooth(0, 6, along[i]) : 1) * (taper[1] ? smooth(0, 6, total - along[i]) : 1);
			let shape = (i) => wide * narrow[i] * (0.04 + 0.96 * ends(i));
			if (after) {
				// As wide as the outflow where it takes over, easing to its own width.
				const from = after.shape(after.rows - 1, after.length) * widthFor(KIND.OUTFLOW, 1) / widthFor(KIND.MAIN, 1);
				const own = shape;
				shape = (i) => from + (own(i) - from) * smooth(LAP, LAP + 9, along[i]);
				for (let v = after.start; v < after.start + after.rows * ACROSS.length; v++) out.meta[v * 4 + 2] = after.length + 2000;
			}
			strips.push({ ...st, kind: KIND.MAIN, dam: di, name: line.name, taper, centre: seq, shape, after, sample: drawn });
		}
	}

	// How far a drawn row stands off the ground at its worst, between its points too.
	const hangs = (st, i, P) => {
		let worst = 0;
		for (let c = 0; c < ACROSS.length; c++) {
			const v = (st.start + i * ACROSS.length + c) * 3;
			const w = c < ACROSS.length - 1 ? v + 3 : v;
			worst = Math.max(worst, Math.abs(P[v + 1] - ground(P[v], P[v + 2])));
			worst = Math.max(worst, Math.abs((P[v + 1] + P[w + 1]) / 2 - ground((P[v] + P[w]) / 2, (P[v + 2] + P[w + 2]) / 2)));
		}
		return worst;
	};
	const positions = new Float32Array(out.count * 3);
	for (const st of strips) {
		st.halves = stripHalves(st);
		placeStrip(st, st.centre, (i) => st.halves[i], st.sample, positions);
		if (st.kind === KIND.CHUTE) continue;
		// Where a wide row would hang over a dip in the ground, it is drawn in until it lies on it.
		for (let round = 0, moved = true; moved && round < 6; round++) {
			moved = false;
			for (let i = 0; i < st.rows; i++) {
				if (hangs(st, i, positions) < 0.3) continue;
				for (let k = Math.max(0, i - 1); k <= Math.min(st.rows - 1, i + 1); k++) st.halves[k] *= 0.88;
				moved = true;
			}
			if (moved) placeStrip(st, st.centre, (i) => st.halves[i], st.sample, positions);
		}
	}
	const rows = rowShapes(strips, out.count, ground2);
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	geom.setAttribute("aSide", new THREE.Float32BufferAttribute(out.side, 1));
	geom.setAttribute("aAlong", new THREE.Float32BufferAttribute(out.along, 1));
	geom.setAttribute("aMeta", new THREE.Float32BufferAttribute(out.meta, 4));
	geom.setAttribute("aDir", new THREE.Float32BufferAttribute(out.dir, 2));
	geom.setAttribute("aShape", new THREE.BufferAttribute(rows.shape, 3));
	geom.setAttribute("aBed", new THREE.BufferAttribute(rows.bed, 4));
	geom.setAttribute("aJoin", new THREE.BufferAttribute(joinRivers(strips, out.count), 2));
	geom.setIndex(out.index);
	geom.computeBoundingSphere();
	const release = new Array(n).fill(0);
	const levelU = new Array(n).fill(-100);
	const spill = new Array(n).fill(0);
	const night = { value: 0 };
	const ribbonMat = riverMaterial(THREE, { brim: given ? 0.88 : 0, dams: n, high: quality === "high", shared, textures, release, spill, level: levelU, night, real: Boolean(given) });
	const ribbon = new THREE.Mesh(geom, ribbonMat);
	ribbon.renderOrder = 4;
	ribbon.frustumCulled = false;
	ribbon.receiveShadow = quality === "high";

	// Low spray where the outlet and the spillway water land.
	const perDam = quality === "high" ? 40 : 12;
	const mBase = [];
	const mDam = [];
	const mSeed = [];
	const mDown = [];
	list.forEach((b, di) => {
		const info = dams.info.get(b.r.id);
		for (let k = 0; k < perDam; k++) {
			const spillway = k % 5 < 3 && Boolean(info.spillBottom);
			const at = spillway ? info.spillBottom : info.toePoint;
			mBase.push(at[0], Math.max(at[1], ground2(at[0], at[2])), at[2]);
			mDam.push(di, spillway ? 1 : 0);
			mSeed.push(Math.random(), Math.random(), Math.random());
			mDown.push(-b.eu[0], -b.eu[1], spillway ? 0.12 * info.halfWidth : 0.3 * scales[di]);
		}
	});
	const mGeom = new THREE.BufferGeometry();
	mGeom.setAttribute("position", new THREE.Float32BufferAttribute(mBase, 3));
	mGeom.setAttribute("aBase", new THREE.Float32BufferAttribute(mBase, 3));
	mGeom.setAttribute("aDam", new THREE.Float32BufferAttribute(mDam, 2));
	mGeom.setAttribute("aSeed", new THREE.Float32BufferAttribute(mSeed, 3));
	mGeom.setAttribute("aDown", new THREE.Float32BufferAttribute(mDown, 3));
	const mist = new Array(n).fill(0);
	const spray = new Array(n).fill(0);
	const px = { value: Math.min(window.devicePixelRatio || 1, 2) };
	const mistMat = new THREE.ShaderMaterial({
		vertexShader: MIST_VERT.replace(/DAMS/g, String(n)),
		fragmentShader: MIST_FRAG,
		uniforms: { uTime: shared.uTime, uMist: { value: mist }, uSpray: { value: spray }, uColor: { value: new THREE.Color(0xdfe8ec) }, uPixel: shared.uPixel, uNoise: textures.uNoise },
		transparent: true,
		depthWrite: false,
	});
	const mistPoints = new THREE.Points(mGeom, mistMat);
	mistPoints.frustumCulled = false;
	mistPoints.renderOrder = 5;

	// Warm lights on crests and powerhouses, visible at night.
	const lPos = [];
	const lSeed = [];
	list.forEach((b) => {
		for (const p of dams.info.get(b.r.id).lights) {
			lPos.push(...p);
			lSeed.push(Math.random());
		}
	});
	const lGeom = new THREE.BufferGeometry();
	lGeom.setAttribute("position", new THREE.Float32BufferAttribute(lPos, 3));
	lGeom.setAttribute("aSeed", new THREE.Float32BufferAttribute(lSeed, 1));
	const lightOn = { value: 0 };
	const lights = new THREE.Points(lGeom, new THREE.ShaderMaterial({
		vertexShader: LIGHT_VERT,
		fragmentShader: LIGHT_FRAG,
		uniforms: { uTime: shared.uTime, uOn: lightOn, uPx: px },
		transparent: true,
		depthWrite: false,
		blending: THREE.AdditiveBlending,
	}));
	lights.frustumCulled = false;
	lights.renderOrder = 6;

	const group = new THREE.Group();
	group.add(ribbon, mistPoints, lights);
	const inLake = (x, z) => list.some((b) => {
		if (Math.abs(x - b.cx) > b.reach || Math.abs(z - b.cz) > b.reach) return false;
		const [ u, v ] = b.toLocal(x, z);
		return u > b.dam.u && b.sOf(u, v) < 1.02;
	});
	const boulders = quality === "high" ? createRiverRocks(THREE, strips, { dams: n, release, shared, textures, night, inLake }) : null;
	if (boulders) group.add(boulders.mesh);

	// The strips stand still whatever the month: the shader fills the channel to the month's release.
	let compareOutlet = null;
	let comparing = false;

	// Points along both banks of every river, for riparian trees and boulders (`main` adds the
	// valley main stems, which carry no groves of their own).
	function bankPoints(step = 1.1, main = false) {
		const pts = [];
		for (const st of strips) {
			if (st.kind === KIND.CHUTE || (st.kind === KIND.MAIN && !main)) continue;
			for (let i = 0; i < st.centre.length; i++) {
				const d = st.alongs[i];
				if (Math.floor(d / step) === Math.floor((st.alongs[i - 1] ?? -1) / step)) continue;
				// (A main stem's ends taper out over ground its water still covers when it joins another.)
				const half = st.kind === KIND.MAIN ? Math.max(st.halves[i], 1.6) : st.halves[i];
				const [ sx, sz ] = st.frames[i];
				pts.push({ x: st.centre[i][0], z: st.centre[i][2], sx, sz, half, kind: st.kind, along: d });
			}
		}
		return pts;
	}

	// True when a point is on or beside a spillway chute.
	// Trees and wildlife ask this for every candidate point, so each chute keeps a bounding box of
	// its centreline and is skipped unless the point is inside it (plus the width and pad).
	let chuteBoxes = null;
	function nearChute(x, z, pad = 0.8) {
		if (!chuteBoxes) {
			chuteBoxes = strips.filter((st) => st.kind === KIND.CHUTE).map((st) => {
				let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
				for (const p of st.centre) {
					x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
					z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
				}
				return { st, half: st.shape(), x0, x1, z0, z1 };
			});
		}
		for (const c of chuteBoxes) {
			const w = c.half + pad;
			if (x < c.x0 - w || x > c.x1 + w || z < c.z0 - w || z > c.z1 + w) continue;
			const w2 = w * w;
			for (const p of c.st.centre) {
				const dx = p[0] - x;
				const dz = p[2] - z;
				if (dx * dx + dz * dz < w2) return true;
			}
		}
		return false;
	}

	return {
		group,
		lengths,
		// For tests: how each dam's river ends (river, stem, lake or fade) and the ground slope there.
		endings,
		// For tests: each strip's dam, kind, first and last centre point, lowest point and the
		// biggest step between neighbouring centre points (a gap in the line).
		// For tests: centre points of the main-stem ribbons.
		// Points on the water of every river ([x, z, height just under it]): the drawn ground stays below.
		waterPoints() {
			const pts = [];
			for (const st of strips) {
				if (st.kind === KIND.CHUTE) continue;
				for (let i = 0; i < st.rows; i++) {
					for (let c = 1; c < ACROSS.length - 1; c++) {
						const v = (st.start + i * ACROSS.length + c) * 3;
						pts.push([ positions[v], positions[v + 2], positions[v + 1] - 0.05 ]);
					}
				}
			}
			return pts;
		},
		// Each dam's outflow centreline (for the flow pulses).
		centreOf: (di) => outSeq[di],
		outflowLines: () => strips.filter((st) => st.kind === KIND.OUTFLOW).map((st) => ({ dam: st.dam, pts: st.centre })),
		// For tests: how wide each inflow is drawn at its upper end and at its widest, and whether another dam feeds it.
		inflowWidths: () => strips.filter((st) => st.kind === KIND.INFLOW).map((st) => ({ id: list[st.dam].r.id, start: st.halves[0], widest: Math.max(...st.halves), fed: fed.has(st.dam) })),
		inflowLines: () => strips.filter((st) => st.kind === KIND.INFLOW).map((st) => ({ dam: st.dam, pts: st.centre })),
		stemPoints: () => strips.filter((st) => st.kind === KIND.MAIN).flatMap((st) => st.centre.map((p) => [ p[0], p[2] ])),
		links: () => strips.filter((st) => st.kind !== KIND.CHUTE && st.kind !== KIND.MAIN).map((st) => {
			let gap = 0;
			let minY = Infinity;
			st.centre.forEach((p, i) => {
				if (i) gap = Math.max(gap, Math.hypot(p[0] - st.centre[i - 1][0], p[2] - st.centre[i - 1][2]));
				minY = Math.min(minY, p[1]);
			});
			// Lowest point of the line inside its own lake outline (Infinity if it never gets there).
			const own = list[st.dam];
			let inLake = Infinity;
			for (const p of st.centre) if (own.sOf(...own.toLocal(p[0], p[2])) < 1.05) inLake = Math.min(inLake, p[1]);
			// Sharpest turn along the line, between headings about 1.5 units apart (a hook or U-turn
			// shows as a turn near 180 degrees).
			let turn = 0;
			const c = st.centre;
			for (let i = 0, j = 0, k = 0; i < c.length; i++) {
				while (j < i && st.alongs[i] - st.alongs[j] > 1.5) j++;
				while (k < c.length - 1 && st.alongs[k] - st.alongs[i] < 1.5) k++;
				if (j === i || k === i) continue;
				const a = [ c[i][0] - c[j][0], c[i][2] - c[j][2] ];
				const b = [ c[k][0] - c[i][0], c[k][2] - c[i][2] ];
				const cos = (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
				turn = Math.max(turn, Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI);
			}
			// First cross-section row as drawn (mean of its vertices in the position buffer).
			const cols = ACROSS.length;
			const drawn = [ 0, 0, 0 ];
			for (let c = 0; c < cols; c++) for (let a = 0; a < 3; a++) drawn[a] += positions[(st.start + c) * 3 + a] / cols;
			return { drawn, dam: st.dam, kind: st.kind, start: st.centre[0], end: st.centre[st.centre.length - 1], gap, minY, inLake, turn, weight: weightOf(own) };
		}),
		// For tests: the sharpest turn along each outflow, main-stem and chute run-out line, between
		// headings over a window of win units either side, and where it is.
		turns(win = 1.5) {
			return strips.filter((st) => st.kind !== KIND.INFLOW).map((st) => {
				const c = st.centre;
				const al = st.alongs;
				let turn = 0;
				let at = null;
				for (let i = 0, j = 0, k = 0; i < c.length; i++) {
					while (j < i && al[i] - al[j] > win) j++;
					while (k < c.length - 1 && al[k] - al[i] < win) k++;
					if (j === i || k === i) continue;
					const a = [ c[i][0] - c[j][0], c[i][2] - c[j][2] ];
					const b = [ c[k][0] - c[i][0], c[k][2] - c[i][2] ];
					const cos = (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
					const t = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
					if (t > turn) {
						turn = t;
						at = [ +c[i][0].toFixed(2), +c[i][2].toFixed(2), +al[i].toFixed(2) ];
					}
				}
				return { kind: [ "outflow", "inflow", "chute", "main" ][st.kind], name: st.name ?? list[st.dam].r.id, turn: +turn.toFixed(1), at, length: +st.length.toFixed(1) };
			});
		},
		bankPoints,
		// Boulders in the rivers, for riparian.js to draw.
		boulders: boulders?.rocks ?? [],
		nearChute,
		router,
		// For tests: each end of every outflow and main-stem ribbon, and how far it is from any
		// other ribbon (a free end far from everything, not in a lake or at sea, looks cut off).
		ribbonEnds() {
			const rib = strips.filter((st) => st.kind === KIND.OUTFLOW || st.kind === KIND.MAIN);
			const res = [];
			rib.forEach((st, si) => {
				for (const [ which, p, tapered ] of [ [ "start", st.centre[0], st.taper[0] ], [ "end", st.centre[st.centre.length - 1], st.taper[1] ] ]) {
					let near = Infinity;
					let to = null;
					rib.forEach((o, oi) => {
						if (oi === si) return;
						for (const q of o.centre) {
							const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
							if (d < near) {
								near = d;
								to = o.name ?? list[o.dam].r.id;
							}
						}
					});
					res.push({ kind: st.kind === KIND.MAIN ? "main" : "outflow", name: st.name ?? list[st.dam].r.id, which, x: +p[0].toFixed(2), y: +p[1].toFixed(2), z: +p[2].toFixed(2), near: +near.toFixed(2), to, tapered, lake: Boolean(lakeAt(p[0], p[2], null, 1.6)), sea: atSea(p[0], p[2]) });
				}
			});
			return res;
		},
		// For tests: places where two river lines cut across each other and both run on past the
		// crossing (a plus shape), instead of one ending in the other as a confluence.
		crossings(past = 1.5) {
			const rib = strips.filter((st) => st.kind === KIND.OUTFLOW || st.kind === KIND.INFLOW);
			const cross = (ax, az, bx, bz) => ax * bz - az * bx;
			const res = [];
			for (let a = 0; a < rib.length; a++) {
				for (let b = a + 1; b < rib.length; b++) {
					const [ A, B ] = [ rib[a], rib[b] ];
					for (let i = 1; i < A.centre.length; i++) {
						const [ p, q ] = [ A.centre[i - 1], A.centre[i] ];
						for (let j = 1; j < B.centre.length; j++) {
							const [ u, v ] = [ B.centre[j - 1], B.centre[j] ];
							if (Math.abs(p[0] - u[0]) > 1 || Math.abs(p[2] - u[2]) > 1) continue;
							const d1 = cross(q[0] - p[0], q[2] - p[2], u[0] - p[0], u[2] - p[2]);
							const d2 = cross(q[0] - p[0], q[2] - p[2], v[0] - p[0], v[2] - p[2]);
							const d3 = cross(v[0] - u[0], v[2] - u[2], p[0] - u[0], p[2] - u[2]);
							const d4 = cross(v[0] - u[0], v[2] - u[2], q[0] - u[0], q[2] - u[2]);
							if (d1 * d2 >= 0 || d3 * d4 >= 0) continue;
							// (Wishon's inflow and Courtright's share a stretch down on Courtright's bed.)
							if (lakeAt(p[0], p[2], null, 1.0)) continue;
							const rest = Math.min(A.alongs[i], A.length - A.alongs[i], B.alongs[j], B.length - B.alongs[j]);
							if (rest > past) res.push({ a: `${list[A.dam].r.id}/${A.kind}`, b: `${list[B.dam].r.id}/${B.kind}`, x: +p[0].toFixed(1), z: +p[2].toFixed(1), rest: +rest.toFixed(1) });
						}
					}
				}
			}
			return res;
		},
		// The drawn river below a dam as world [x, z] points from the dam toe, followed on into
		// the river it joins (another dam's outflow line), as far as the drawn lines go.
		riverPath(di) {
			const pts = [];
			const via = [];
			const seen = new Set();
			let i = di;
			let from = 0;
			while (i >= 0 && !seen.has(i) && outSeq[i] && outSeq[i].length > 2) {
				seen.add(i);
				if (i !== di) via.push(list[i].r.id);
				const seq = outSeq[i];
				for (let k = from; k < seq.length; k++) pts.push([ seq[k][0], seq[k][2] ]);
				const j = joins[i] ? list.findIndex((b) => b.r.id === joins[i]) : -1;
				if (j < 0 || !outSeq[j]) break;
				const [ ex, ez ] = pts[pts.length - 1];
				let best = 0;
				let bd = Infinity;
				outSeq[j].forEach((p, k) => {
					const d = Math.hypot(p[0] - ex, p[2] - ez);
					if (d < bd) {
						bd = d;
						best = k;
					}
				});
				i = j;
				from = best + 1;
			}
			const lastId = list[seen.size ? [ ...seen ].pop() : di].r.id;
			const last = endings.find((e) => e.id === lastId);
			// Where the last dam's outflow ends on the main river that starts below it, follow that river on.
			const own = last?.ending === "stem" ? strips.find((st) => st.kind === KIND.MAIN && STEM_DAM[st.name] === lastId) : null;
			if (own) {
				const k = own.centre.findIndex((p) => Math.hypot(p[0] - last.x, p[2] - last.z) < 1.7);
				if (k >= 0) for (const p of own.centre.slice(k + 1)) pts.push([ p[0], p[2] ]);
			}
			return { pts, via, ending: last ? last.ending : null };
		},
		// For tests: a month change never samples the terrain, and the strips are ready from the start.
		groundSamples: () => 0,
		levelsReady: () => true,
		// Compare: the left month's release (outlet array) is on while its half is drawn, or null for the
		// page's own month. (The release itself comes in through apply().)
		useCompare(outlet) {
			comparing = Boolean(outlet);
			if (outlet) compareOutlet = outlet;
		},
		compareState: () => ({ placed: compareOutlet !== null, mainBound: !comparing }),
		// Current water surface per lake: inflows show only above it.
		setLevels(levels) {
			for (let i = 0; i < n; i++) levelU[i] = levels[i];
		},
		apply(outlet, spillNow) {
			for (let i = 0; i < n; i++) {
				release[i] = outlet[i];
				spill[i] = spillNow[i];
				mist[i] = Math.min(1, outlet[i] * 0.75 + spillNow[i] * 0.9);
				spray[i] = spillNow[i];
			}
		},
		// How cured the land is this month (0 green, 1 golden): the banks' grass follows it part way.
		setGold(v) {
			ribbonMat.uniforms.uDryG.value = v;
		},
		setNight(v) {
			night.value = v;
			lightOn.value = v;
			mistMat.uniforms.uColor.value.set(v > 0.5 ? 0x4a5870 : 0xdfe8ec);
			ribbonMat.uniforms.uWater.value.set(v > 0.5 ? 0x3f8fb8 : 0x2f7186);
		},
		state: () => list.map((b, i) => ({
			id: b.r.id,
			width: release[i] > 0.001 && lengths[i] > 0 ? 2 * widthFor(KIND.OUTFLOW, release[i]) * scales[i] : 0, // bank to bank (widthFor is half of it)
			length: lengths[i],
			into: into[i],
			joins: joins[i],
			mist: mist[i],
			chuteSpill: strips.some((s) => s.dam === i && s.kind === KIND.CHUTE) ? spill[i] : null,
		})),
		// For tests: worst gap between drawn water and the ground, and worst climb along a path.
		verify() {
			let maxGap = 0;
			let maxClimb = 0;
			let worst = null;
			let climbAt = null;
			const P = positions;
			const cols = ACROSS.length;
			for (const st of strips) {
				if (st.kind === KIND.CHUTE) continue;
				for (let r = 0; r < st.rows; r++) {
					for (let c = 0; c < cols; c++) {
						const v = st.start + r * cols + c;
						const pts = [ [ P[v * 3], P[v * 3 + 1], P[v * 3 + 2] ] ];
						if (c < cols - 1) {
							// Midpoint of each cross-section segment, as the GPU draws it.
							const w = v + 1;
							pts.push([ (P[v * 3] + P[w * 3]) / 2, (P[v * 3 + 1] + P[w * 3 + 1]) / 2, (P[v * 3 + 2] + P[w * 3 + 2]) / 2 ]);
						}
						for (const [ x, y, z ] of pts) {
							const gap = Math.abs(y - (router.surface(x, z) + router.OFFSET));
							if (gap > maxGap) {
								maxGap = gap;
								worst = `${list[st.dam].r.id} ${[ "outflow", "inflow", "chute", "main stem" ][st.kind]} at ${x.toFixed(0)},${z.toFixed(0)}`;
							}
						}
					}
				}
				// Main stems follow mapped courses across the flat valley floor, not a computed descent.
				if (st.kind === KIND.MAIN) continue;
				let low = Infinity;
				for (const p of st.centre) {
					if (p[1] - low > maxClimb) {
						maxClimb = p[1] - low;
						climbAt = `${list[st.dam].r.id} ${[ "outflow", "inflow", "chute", "main stem" ][st.kind]} at ${p[0].toFixed(0)},${p[2].toFixed(0)}`;
					}
					low = Math.min(low, p[1]);
				}
			}
			return { maxGap: +maxGap.toFixed(3), maxClimb: +Math.max(0, maxClimb).toFixed(3), worst, climbAt, strips: strips.length };
		},
	};
}
