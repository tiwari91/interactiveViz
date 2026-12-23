// Reservoir basins carved into the terrain. Each reservoir gets an elongated,
// lobed bowl that runs uphill from its dam, a raised rim, and a canyon below the
// dam. The bowl's volume table turns "% of capacity" into a water level, so a
// low reservoir shows a shrunken lake and an exposed shoreline.
import { fbm, hash2 } from "./world.js";
import { bulgeOf, isConcrete, damTypeOf, specOf, structureOf } from "./damTypes.js";

const LAKE_DIRECTION = { ISB: [ 0.05, 0.04 ], COY: [ 0.02, 0.03 ], WSN: [ 0.05, 0.03 ], FOL: [ 0.05, 0.044 ], NML: [ 0.02, 0.06 ] };
// Where the canyon below a dam ends (length, sideways), for the few whose best-looking end by the
// search in makeBasin leaves the river in a hollow a little further on.
const CANYON_END = {
	SHA: [ 12, 2 ], CLE: [ 8, 3 ], DNP: [ 12, 1 ], NML: [ 12, -1.5 ], ALM: [ 12, 1 ], MIL: [ 12, -2 ], UNV: [ 12, 0 ], CHV: [ 12, -1 ],
	INV: [ 10.5, 3 ], TRM: [ 9, 0 ], ISB: [ 12, -3 ], BLB: [ 12, -4 ], SLS: [ 12, 2 ], COY: [ 12, 3 ], CTG: [ 6.5, 4 ],
};
// The lowest a canyon's floor may lie, where it opens onto another lake: Courtright's river runs into
// Wishon and Clear Lake's into the one below Indian Valley, so those dams
// stand above it (and their own lakes higher still).
const CANYON_FLOOR = { CTG: 14.95, CLA: 3.75 };
const DAM_U = 0.82; // dam sits this many half-lengths downstream of the lake centre
// The vertical scale of the close view (view3d.js) the dams are proportioned for: at that scale a
// dam's drawn length over its height matches the real one's.
export const CLOSE_V = 0.42;
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function seedOf(id) {
	let h = 7;
	for (let i = 0; i < id.length; i++) h = h * 31 + id.charCodeAt(i);
	return h;
}

export function createBasins(data, world) {
	const maxCap = Math.max(...data.reservoirs.map((r) => r.capacity));
	const basins = data.reservoirs.map((r) => makeBasin(r, maxCap, world));
	const byId = new Map(basins.map((b) => [ b.r.id, b ]));

	// Height of the carved surface at a world point, or null if no basin touches it.
	// Overlapping basins combine continuously: the deepest cut and the highest raise
	// (rim/abutment) win, so there are no steps where they meet.
	// Terrain, water, dams, trees and wildlife ask this for hundreds of thousands of points, so
	// the basins are bucketed on a coarse grid by their reach box: each query looks at the one or
	// two basins near the point instead of all of them (same order, so the same result).
	const CELL = 2;
	let gx0 = Infinity;
	let gz0 = Infinity;
	let gx1 = -Infinity;
	let gz1 = -Infinity;
	for (const b of basins) {
		gx0 = Math.min(gx0, b.cx - b.reach);
		gz0 = Math.min(gz0, b.cz - b.reach);
		gx1 = Math.max(gx1, b.cx + b.reach);
		gz1 = Math.max(gz1, b.cz + b.reach);
	}
	const cols = basins.length ? Math.floor((gx1 - gx0) / CELL) + 1 : 0;
	const rows = basins.length ? Math.floor((gz1 - gz0) / CELL) + 1 : 0;
	const grid = Array.from({ length: cols * rows }, () => []);
	for (const b of basins) {
		const c0 = Math.floor((b.cx - b.reach - gx0) / CELL);
		const c1 = Math.floor((b.cx + b.reach - gx0) / CELL);
		const r0 = Math.floor((b.cz - b.reach - gz0) / CELL);
		const r1 = Math.floor((b.cz + b.reach - gz0) / CELL);
		for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) grid[rr * cols + cc].push(b);
	}
	const near = (x, z) => {
		const cc = Math.floor((x - gx0) / CELL);
		const rr = Math.floor((z - gz0) / CELL);
		// (a point that is not a number yet, as during some camera moves, is in no basin, as before)
		return cc >= 0 && rr >= 0 && cc < cols && rr < rows ? grid[rr * cols + cc] : [];
	};

	function surfaceAt(x, z) {
		const cand = near(x, z);
		if (!cand.length) return null;
		let orig = null;
		let cut = 0;
		let lead = null;
		let leadDelta = 0;
		let w = 0;
		const parts = [];
		for (const b of cand) {
			if (Math.abs(x - b.cx) > b.reach || Math.abs(z - b.cz) > b.reach) continue;
			const [ u, v ] = b.toLocal(x, z);
			if (u < b.extent.u[0] || u > b.extent.u[1] || v < b.extent.v[0] || v > b.extent.v[1]) continue;
			if (orig === null) orig = world.groundY(x, z);
			const s = b.heightAtLocal(u, v, orig);
			if (!s) continue;
			parts.push({ b, s, delta: s.h - orig, u, v });
		}
		if (!parts.length) return null;
		let raise = 0;
		for (const p of parts) {
			let { delta } = p;
			const { s } = p;
			// The hills one dam stands between never fill in another lake or its canyon.
			if (delta > 0) for (const o of parts) if (o !== p) delta *= 1 - o.b.claim(o.u, o.v);
			if (delta < 0) cut = Math.min(cut, delta);
			else raise = Math.max(raise, delta);
			w = Math.max(w, s.w);
			// The basin that changes this point most names the zone (for colouring).
			if (!lead || Math.abs(delta) > Math.abs(leadDelta) || (Math.abs(delta) < 1e-6 && s.w > lead.w)) {
				lead = { ...s, basinId: p.b.r.id };
				leadDelta = delta;
			}
		}
		let h = orig + cut + raise;
		// Where two reservoirs lie close together, one's cut never lets the other's water out: the
		// ground round a lake and beside its dam stays at least as high as its own full level.
		if (parts.length > 1) {
			for (const p of parts) {
				const own = Math.min(orig + p.delta, p.b.P + 0.12);
				if (own > h) h += (own - h) * p.b.holds(p.u, p.v);
			}
		}
		return { ...lead, h, w };
	}

	return { basins, byId, surfaceAt };
}

function makeBasin(r, maxCap, world) {
	const [ dx, dz ] = world.project([ r.lon, r.lat ]);
	const k = Math.sqrt(r.capacity / maxCap);
	const Lu = 3.2 + 13 * k;
	const Lv = Lu * 0.48;
	const Dmax = 0.3 * Lu + 0.8;
	let D = Dmax; // set once the full-pool level is known
	const seed = seedOf(r.id);

	// Downstream = the direction from the dam whose ground falls lowest over the
	// next few kilometres; the lake extends the opposite way (uphill).
	const h0 = world.groundY(dx, dz);
	let ux = 0;
	let uz = 0;
	{
		let best = null;
		for (let k = 0; k < 48; k++) {
			const a = (k / 48) * Math.PI * 2;
			const cx = Math.cos(a);
			const cz = Math.sin(a);
			let down = 0;
			let up = 0;
			for (const f of [ 0.6, 1, 1.5, 2, 2.6 ]) {
				down += world.groundY(dx + cx * f * Lu, dz + cz * f * Lu);
				up += world.groundY(dx - cx * f * Lu, dz - cz * f * Lu);
			}
			// Prefer low ground downstream, and some rise upstream for the lake.
			const score = down - 0.35 * up;
			if (!best || score < best.score) best = { score, cx, cz };
		}
		ux = -best.cx;
		uz = -best.cz;
	}
	// Where the guess is wrong, the lake's real direction from the dam (lon, lat offsets):
	// Isabella's main dam sits at the south-west end, the lake runs north-east up the Kern; Wishon's
	// lake keeps clear of Courtright's dam, whose river runs into it.
	const real = LAKE_DIRECTION[r.id];
	if (real) {
		const [ px, pz ] = world.project([ r.lon + real[0], r.lat + real[1] ]);
		ux = px - dx;
		uz = pz - dz;
	}
	let len = Math.hypot(ux, uz);
	if (len < 1e-3) {
		const a = hash2(seed, 3) * Math.PI * 2;
		ux = Math.cos(a);
		uz = Math.sin(a);
		len = 1;
	}
	// Bend the axis a little so neighbouring lakes do not all look aligned.
	const bend = (hash2(seed, 9) - 0.5) * 0.2;
	const ax = ux / len;
	const az = uz / len;
	const eu = [ ax * Math.cos(bend) - az * Math.sin(bend), ax * Math.sin(bend) + az * Math.cos(bend) ];
	const ev = [ -eu[1], eu[0] ];
	const cx = dx + eu[0] * DAM_U * Lu;
	const cz = dz + eu[1] * DAM_U * Lu;

	const ph = [ hash2(seed, 1) * 6.28, hash2(seed, 2) * 6.28, hash2(seed, 4) * 6.28 ];
	// Lobed outline with a few arms; kept round at the dam end so the dam spans it cleanly.
	const lobe = (th) => {
		const away = smooth(Math.min(1, (Math.PI - Math.abs(th)) / 1.1));
		const dev = 0.2 * Math.sin(3 * th + ph[0]) + 0.13 * Math.sin(5 * th + ph[1]) + 0.08 * Math.sin(9 * th + ph[2]);
		return 1 + dev * away;
	};
	const toLocal = (x, z) => {
		const px = x - cx;
		const pz = z - cz;
		return [ px * eu[0] + pz * eu[1], px * ev[0] + pz * ev[1] ];
	};
	const toWorld = (u, v) => [ cx + eu[0] * u + ev[0] * v, cz + eu[1] * u + ev[1] * v ];
	// Toward the dam the lake narrows into the gorge the dam stands in: the outline is drawn out
	// along the axis and pinched to `gorge` (half-width of the water at the dam).
	const type = structureOf(damTypeOf(r));
	const spec = specOf(r);
	let gorge = Lv * 0.4; // set below, once the dam's height is known
	const NARROW = 0.5;
	const sOf = (u, v) => {
		const a = u / Lu;
		const b = v / Lv;
		// Domain warp breaks up the ellipse into a more natural, valley-like outline.
		const warp = 1 + (fbm(a * 1.6 + seed * 0.01, b * 1.6, 3) - 0.5) * 0.45 * smooth(Math.min(1, (a + DAM_U) / 0.6));
		if (a >= 0) return (Math.hypot(a, b) / lobe(Math.atan2(b, a))) * warp;
		const at = gorge / Lv / Math.sqrt(1 - (NARROW * DAM_U) ** 2);
		const pinch = 1 + (at - 1) * smooth((-a - 0.12) / (DAM_U - 0.14));
		return (Math.hypot(a * NARROW, b / pinch) / lobe(Math.atan2(b, a))) * warp;
	};

	// Full-pool level: the lowest natural ground just outside the lake's edge
	// (ignoring the dam side), so the lake sits at a contour and never spills.
	let ringMin = Infinity;
	for (let i = 0; i < 48; i++) {
		const th = (i / 48) * Math.PI * 2;
		const u = Math.cos(th) * Lu * lobe(th) * 1.08;
		if (u < -DAM_U * Lu + Lu * 0.12) continue;
		const [ x, z ] = toWorld(u, Math.sin(th) * Lv * lobe(th) * 1.08);
		ringMin = Math.min(ringMin, world.groundY(x, z));
	}
	const P0 = Math.max(0.8, (Number.isFinite(ringMin) ? ringMin : h0 + Dmax) - 0.25);
	const u0 = -DAM_U * Lu;
	const ground = (u, v) => world.groundY(...toWorld(u, v));

	// The canyon below the dam runs CANYON_L units, bending toward the lowest ground there, then
	// hands over to the natural (pit-filled) valley, which drains on its own.
	let CANYON_L = 12;
	let vEnd = 0;
	// How well water runs on from a point below the dam over the natural ground: the length it covers
	// (up to `most`) before it would have to climb. (The same walk as the rivers', outflowPaths.js.)
	const runsOn = (u, v, most) => {
		let [ hu, hv ] = [ -1, 0 ];
		let low = ground(u, v);
		let len = 0;
		for (; len < most; len += 0.45) {
			let best = null;
			for (let a = -1.2; a <= 1.2001; a += 0.3) {
				const du = hu * Math.cos(a) - hv * Math.sin(a);
				const dv = hu * Math.sin(a) + hv * Math.cos(a);
				const g = ground(u + du * 0.9, v + dv * 0.9) + Math.abs(a) * 0.03;
				if (!best || g < best.g) best = { g, du, dv };
			}
			hu = hu * 0.55 + best.du * 0.45;
			hv = hv * 0.55 + best.dv * 0.45;
			if (hu > -0.26) hu = hu * 0.5 - 0.5;
			const l = Math.hypot(hu, hv);
			hu /= l;
			hv /= l;
			u += hu * 0.45;
			v += hv * 0.45;
			const g = ground(u, v);
			if (g > low + 0.3) break;
			low = Math.min(low, g);
		}
		return Math.min(len, most);
	};
	const ends = [];
	for (const L of [ 12, 9, 7 ]) {
		// (a shorter canyon only where the ground there is clearly lower)
		for (let v = -4; v <= 4.001; v += 0.4) ends.push({ L, v, g: ground(u0 - L, v) + Math.abs(v) * 0.03 + (12 - L) * 0.06 });
	}
	ends.sort((a, b) => a.g - b.g);
	let bestEnd = Infinity;
	for (const e of ends.slice(0, 14)) {
		const score = e.g + 1.2 * (1 - runsOn(u0 - e.L, e.v, 45) / 45);
		if (score < bestEnd) {
			bestEnd = score;
			vEnd = e.v;
			CANYON_L = e.L;
		}
	}
	if (CANYON_END[r.id]) [ CANYON_L, vEnd ] = CANYON_END[r.id];
	const floorEnd = Math.max(CANYON_FLOOR[r.id] ?? 0.3, ground(u0 - CANYON_L, vEnd) - 0.12);
	// (it swings off from the dam's foot, as the river does)
	const vMid = (d) => {
		const t = Math.min(1, Math.max(0, (d - run) / (CANYON_L - run)));
		return vEnd * (0.8 * t + 0.2 * smooth(t));
	};

	// The elevation grid (cells of about 1.8 km) is far too coarse for the gorge a dam stands in, so a
	// real dam would show as a low bank. The lake is lifted, as far as the ground at its head allows
	// (the river must still run in), and hills are raised beside the dam to hold it.
	let head = Infinity;
	for (let u = 1; u <= 1.6; u += 0.1) for (let v = -0.6; v <= 0.6; v += 0.1) head = Math.min(head, ground(u * Lu, v * Lv));
	const tall = spec.small ? 1 : 1.75 + 0.1 * Lu;
	// (and never less than a low bank above the ground downstream, where that lies higher)
	const lift = Math.max(0, Math.min((head - P0) * 0.75 - 0.15, tall - (P0 + 0.35 - floorEnd)), floorEnd + 0.02 * CANYON_L + (CANYON_FLOOR[r.id] ? tall * 0.9 : 0.55) - P0);
	const P = P0 + lift;
	const crest = P + 0.35;
	const rim = P + 0.4;
	// The canyon's floor at the dam: where the country drops away steeply below (small mountain
	// lakes), only as deep as the dam is tall; from its foot the river falls the rest of the way.
	const canyonTop = Math.max(floorEnd + 0.02 * CANYON_L, crest - tall * 1.15);
	// Half the crest length: the real length-to-height ratio at the close view's vertical scale.
	const half = Math.max(1.6, Math.min(5.4, spec.ratio * (crest - canyonTop) * CLOSE_V / 2, Lv * 0.7));
	gorge = (half - 0.3) / 1.12;
	const extent = { u: [ -1.95 * Lu - 7, 2.15 * Lu ], v: [ -2.3 * Lv, 2.3 * Lv ] };
	let damHalf = half; // refined below once the bowl is known
	// The dam's upstream face: an arch bows into the lake, so the lake (bowl and water) ends on
	// that curve, never under or below the wall.
	const bulge = bulgeOf(r);
	const uDam = (v) => u0 + bulge * damHalf * Math.max(0, 1 - (v / damHalf) ** 2);

	// Lakes in low, open country (e.g. Diamond Valley, Perris) sit in a shallow saucer that
	// eases into the ground around it; canyon lakes keep their steep-sided bowl.
	const around = [];
	for (let i = 0; i < 24; i++) {
		const th = (i / 24) * Math.PI * 2;
		const u = Math.cos(th) * Lu * 2.2;
		if (u < -DAM_U * Lu) continue;
		const [ x, z ] = toWorld(u, Math.sin(th) * Lv * 2.2);
		around.push(world.groundY(x, z) - P0);
	}
	around.sort((a, b) => a - b);
	const relief = around.length ? around[Math.floor(around.length / 2)] / Dmax : 1;
	const gentle = 1 - smooth((relief - 0.45) / 0.4);
	const bowlShape = (u, v, s, g) => P - D * ((1 - Math.pow(s, 1.5)) * (1 - gentle) + Math.pow(Math.max(0, 1 - s * s), 1.5) * gentle) * g;
	const shoreW = 0.28 + 0.32 * gentle;
	// Half-width of the flat canyon floor (the river's bed) and of the canyon at the crest's height.
	const FLOOR = Math.min(0.75, damHalf * 0.3);
	const isWall = isConcrete(type);
	// How far the downstream face runs out from the crest to its foot (world units, true slopes).
	const tallClose = (crest - canyonTop) * CLOSE_V;
	const run = ({ arch: 0.26, earthfill: 2.15, rockfill: 1.55 }[type] ?? 0.8) * tallClose + 0.1;
	const floorAt = (d) => canyonTop + (floorEnd - canyonTop) * Math.min(1, Math.max(0, (d - run) / (CANYON_L - run)));
	// Level ground on one bank at the foot of the dam for the powerhouse and its yard.
	const bank = spec.spill === "chute" ? -spec.side : spec.bank ?? (vEnd > 0 ? -1 : 1);
	const pad = { d0: run + 0.06, d1: run + 1.15, w: 0.46, side: bank };
	pad.y = floorAt(pad.d1) + 0.26;
	pad.v = (d) => vMid(d) + bank * (FLOOR + 0.02 + pad.w / 2);

	// The spillway chute (embankments and New Bullards Bar): an approach channel out of the lake,
	// headworks beside the dam's end, a chute cut into the canyon side and its foot at the river.
	// pts: [u, v, floor height], from the lake to the river; head: index of the headworks.
	let spill = null;
	if (spec.spill === "chute") {
		const side = spec.side;
		const width = Math.max(0.16, Math.min(0.3, damHalf * 0.07));
		const sv = damHalf + width + 0.85;
		const foot = isWall ? 2.6 : Math.min(CANYON_L * 0.6, run + 0.7);
		const sill = P - 0.42;
		const pts = [];
		for (const [ d, v ] of [ [ -2.4, sv - 1.5 ], [ -1.7, sv - 0.9 ], [ -1, sv - 0.3 ], [ -0.45, sv ] ]) pts.push([ u0 - d, side * v, sill - (d < -1.5 ? 0.25 : 0) ]);
		const head = pts.length;
		const N = 22;
		const yEnd = floorAt(foot) + 0.3;
		for (let k = 0; k <= N; k++) {
			const t = k / N;
			const d = 0.05 + (foot - 0.05) * t;
			// Straight down the hillside, swinging in to the river near its foot.
			const v = side * sv + (vMid(foot) + side * (FLOOR + width + 0.1) - side * sv) * (0.35 * t + 0.65 * t * t);
			// A flat crest, a long even slope, then the steeper drop to the bucket.
			const fall = 0.32 * t + 0.68 * smooth((t - 0.08) / 0.92);
			pts.push([ u0 - d, v, sill + (yEnd - sill) * fall ]);
		}
		spill = { pts, head, width, side };
	}
	// Nearest point of the chute's line: [distance, floor height there].
	const chuteAt = (u, v) => {
		let bd = Infinity;
		let by = 0;
		const { pts } = spill;
		for (let i = 1; i < pts.length; i++) {
			const [ au, av, ay ] = pts[i - 1];
			const [ bu, bv, byy ] = pts[i];
			const du = bu - au;
			const dv = bv - av;
			const t = Math.max(0, Math.min(1, ((u - au) * du + (v - av) * dv) / (du * du + dv * dv)));
			const dd = Math.hypot(u - au - du * t, v - av - dv * t);
			if (dd < bd) {
				bd = dd;
				by = ay + (byy - ay) * t;
			}
		}
		return [ bd, by ];
	};

	// The hills round the lake and the gorge: never lower than a rim just above the full lake, higher
	// and rockier beside the dam, easing down to the natural ground further out.
	function hills(u, v, s, orig) {
		const d = u0 - u;
		const av = Math.abs(v - vMid(d));
		const rough = fbm(u * 0.55 + seed * 0.37, v * 0.55, 4) - 0.47;
		const out = Math.max(0, Math.abs(v) - 1.45 * Lv) + Math.max(0, u - 1.45 * Lu);
		let h = orig;
		if (d <= 0.6) {
			// Clear of the lake's outline and of the flat sheet its water is drawn on.
			const low = P + 0.3 + (0.35 + rough * 0.8) * smooth((s - 1.05) / 0.5);
			const k = (1 - smooth(out / (0.7 * Lv))) * smooth((0.6 - d) / 1.2);
			if (low > h) h += (low - h) * k;
		}
		const side = smooth((av - damHalf * 0.86) / 1.9);
		const top = crest + 0.12 + (1.05 + 0.04 * Lu) * side + rough * 2.4 * smooth((av - damHalf * 0.95) / 1.6);
		const reach = (d > 0 ? 1 - smooth((d - 2.6) / 7) : 1 - smooth((-d - 1.2) / (0.3 * Lu + 2))) * (1 - smooth((av - damHalf - 2.6) / (1.1 * Lv)));
		if (top > h) h += (top - h) * reach;
		return h;
	}

	// Carved height in local coordinates given the natural ground height.
	function carve(u, v, orig) {
		let h;
		let zone;
		const ud = uDam(v);
		const s = sOf(u, v);
		const land = hills(u, v, s, orig);
		const lakeSide = () => {
			if (s < 1) {
				const g = 0.55 + 0.45 * Math.min(1, Math.max(0, (0.9 * Lu - u) / (0.9 * Lu - u0)));
				const lumps = (fbm(u * 0.35 + seed, v * 0.35, 3) - 0.5) * 0.3 * D;
				const shape = bowlShape(u, v, s, g) + lumps * (1 - s) * (1 - s);
				return [ Math.min(land, Math.min(shape, P - 0.02)), "bowl" ];
			}
			if (s < 1 + shoreW) {
				const t = smooth((s - 1) / shoreW);
				return [ Math.min(land, P + (Math.max(land, P) - P) * t), t < 0.6 ? "shore" : "outside" ];
			}
			return [ land, "outside" ];
		};
		if (u >= ud) [ h, zone ] = lakeSide();
		else {
			// Under an arch's bow (between u0 and its face) the canyon floor runs on level.
			const d = Math.max(0, u0 - u);
			const vc = v - vMid(d);
			const av = Math.abs(vc);
			const fl = floorAt(d);
			// A flat floor, then walls: at the dam they reach the crest just at its ends, and the
			// canyon opens out going down. Ribs and gullies break them up away from the dam's face.
			const open = damHalf + 0.16 * d;
			const x = Math.max(0, av - FLOOR) / (open - FLOOR);
			const n = fbm(u * 1.5 + seed * 0.7, v * 1.5, 4) - 0.47;
			const rib = n * 1.5 * smooth(x / 0.5) * smooth((d + 0.35) / 1.1 + Math.max(0, x - 1) * 2);
			const wall = fl + (crest - fl) * Math.pow(x, 0.92) * (1 + 0.35 * Math.max(0, x - 1)) + rib;
			const canyon = x <= 0 ? fl : Math.max(fl, wall);
			h = Math.min(Math.max(land, fl), canyon);
			// Beside the dam's ends the ground runs on from the lake's side without a step.
			const join = (1 - smooth(d / 1.1)) * smooth((av - gorge) / (damHalf - gorge + 0.15));
			if (join > 0) h += (lakeSide()[0] - h) * join;
			const keep = 1 - smooth((d - CANYON_L * 0.62) / (CANYON_L * 0.38));
			h = land + (h - land) * keep;
			zone = keep > 0.4 && canyon < land + 0.05 ? "canyon" : "outside";
		}
		if (Math.abs(u - u0) < 2 && Math.abs(v) > damHalf * 0.92 && Math.abs(v) < damHalf + 1.5 && zone === "outside") zone = "abutment";
		let chuteBare = 0;
		if (spill && u > u0 - CANYON_L && u < u0 + 4) {
			// The chute's bench: level across its width, steep rock cuts above and fill below.
			const [ dist, y ] = chuteAt(u, v);
			const e = Math.max(0, dist - spill.width * 1.35);
			const bench = Math.min(Math.max(h, y - 0.3 - e * 3.4), y - 0.3 + e * 4.2);
			if (Math.abs(bench - h) > 0.02 && (u < ud || s > 0.97 || bench < h)) {
				h = u >= ud && s < 1 ? Math.min(h, bench) : bench;
				if (u >= ud && h < P) {
					zone = "bowl";
					chuteBare = 1;
				}
				else if (e < 0.25) zone = "shore";
				else if (zone === "outside") zone = "abutment";
			}
		}
		if (u < u0 - run + 0.4 && u > u0 - run - 2.2) {
			const d = u0 - u;
			const e = Math.hypot(Math.max(0, pad.d0 - d, d - pad.d1), Math.max(0, Math.abs(v - pad.v(d)) - pad.w / 2));
			const flat = Math.min(Math.max(h, pad.y - e * 3), pad.y + e * 3.4);
			// (never into the river's bed)
			if (Math.abs(v - vMid(d)) > FLOOR - 0.08) h = flat;
			if (e < 0.1) zone = "shore";
		}
		// Under the dam itself and on the chute nothing grows: the same zone as a lake's bare edge.
		if (u < ud && u > u0 - run && Math.abs(v) < damHalf && zone !== "bowl") zone = "shore";
		return { h, zone, bare: Math.max(chuteBare, u >= ud ? 1 - smooth((s - 0.97) / 0.1) : 0) };
	}
	// How much of a point is this lake's own (0..1): its water, shore, and the canyon below its dam.
	function claim(u, v) {
		if (u >= uDam(v)) return 1 - smooth((sOf(u, v) - 1.05) / 0.3);
		const d = u0 - u;
		return (1 - smooth((Math.abs(v - vMid(d)) - damHalf) / 1.5)) * (1 - smooth((d - CANYON_L + 2) / 3));
	}

	// How far (0..1) a point belongs to the ground that holds this lake in: its shore and the hillside beside the dam.
	function holds(u, v) {
		const side = Math.abs(v) - damHalf;
		if (u >= uDam(v)) return 1 - smooth((sOf(u, v) - 1.12) / 0.3);
		return smooth((side + 0.1) / 0.2) * (1 - smooth((side - 1.5) / 1.5)) * (1 - smooth((uDam(v) - u - 0.8) / 1.6));
	}

	function weightAt(u, v) {
		const fu = Math.min((u - extent.u[0]) / (extent.u[1] - extent.u[0]), (extent.u[1] - u) / (extent.u[1] - extent.u[0]));
		const fv = Math.min((v - extent.v[0]) / (extent.v[1] - extent.v[0]), (extent.v[1] - v) / (extent.v[1] - extent.v[0]));
		if (fu <= 0 || fv <= 0) return 0;
		return smooth(Math.min(fu, fv) / 0.16);
	}

	function heightAtLocal(u, v, orig) {
		const w = weightAt(u, v);
		if (w <= 0) return null;
		const c = carve(u, v, orig);
		return { h: orig + (c.h - orig) * w, w, zone: c.zone, bare: c.bare, u, v };
	}

	const basin = {
		r,
		cx,
		cz,
		eu,
		ev,
		Lu,
		Lv,
		D,
		P,
		gentle,
		rim,
		u0,
		extent,
		reach: Math.hypot(Math.max(-extent.u[0], extent.u[1]), extent.v[1]),
		toLocal,
		toWorld,
		sOf,
		claim,
		holds,
		spec,
		spill,
		chuteAt,
		pad,
		run,
		floorAt,
		floorHalf: FLOOR,
		midAt: vMid,
		canyon: CANYON_L,
		heightAtLocal,
		heightAt(x, z) {
			const [ u, v ] = toLocal(x, z);
			if (u < extent.u[0] || u > extent.u[1] || v < extent.v[0] || v > extent.v[1]) return null;
			return heightAtLocal(u, v, world.groundY(x, z));
		},
		damPoint: [ dx, dz ],
	};

	// Volume table over the bowl, sampled on a fine local grid.
	const floors = [];
	const N = 40;
	for (let i = 0; i <= N; i++) {
		for (let j = 0; j <= N; j++) {
			const u = u0 + ((Lu * 1.35 - u0) * i) / N;
			const v = -Lv * 1.35 + (2.7 * Lv * j) / N;
			if (sOf(u, v) >= 1 || u < uDam(v)) continue;
			const [ x, z ] = toWorld(u, v);
			floors.push(carve(u, v, world.groundY(x, z)).h);
		}
	}
	// Water volume below level L: sorted floors with prefix sums make it a binary search.
	floors.sort((a, b) => a - b);
	const prefix = new Float64Array(floors.length + 1);
	floors.forEach((f, i) => (prefix[i + 1] = prefix[i] + f));
	const vol = (L) => {
		let lo = 0;
		let hi = floors.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (floors[mid] < L) lo = mid + 1;
			else hi = mid;
		}
		return lo * L - prefix[lo];
	};
	const vFull = vol(P);
	const minFloor = floors.length ? floors[0] : P - D;
	basin.levelFor = (pct) => {
		if (pct === null) return minFloor - 0.5;
		const target = Math.max(0, Math.min(1, pct)) * vFull;
		let lo = minFloor;
		let hi = P;
		for (let it = 0; it < 28; it++) {
			const mid = (lo + hi) / 2;
			if (vol(mid) < target) lo = mid;
			else hi = mid;
		}
		return (lo + hi) / 2;
	};
	basin.minFloor = minFloor;

	// Dam: across the bowl at u0, tied into the abutments.
	let vEdge = Lv * 0.3;
	for (let v = 0; v < Lv * 1.6; v += Lv / 60) {
		if (sOf(u0 + 0.01, v) >= 1 && sOf(u0 + 0.01, -v) >= 1) {
			vEdge = v;
			break;
		}
	}
	basin.vEdge = vEdge;
	basin.dam = { u: u0, halfWidth: damHalf, crest, bulge };
	basin.damU = uDam;
	return basin;
}
