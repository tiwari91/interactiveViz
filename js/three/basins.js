// Reservoir basins carved into the terrain. Each reservoir gets an elongated,
// lobed bowl that runs uphill from its dam, a raised rim, and a canyon below the
// dam. The bowl's volume table turns "% of capacity" into a water level, so a
// low reservoir shows a shrunken lake and an exposed shoreline.
import { fbm, hash2 } from "./world.js";
import { bulgeOf } from "./damTypes.js";

const LAKE_DIRECTION = { ISB: [ 0.05, 0.04 ], COY: [ 0.02, 0.03 ] };
const DAM_U = 0.82; // dam sits this many half-lengths downstream of the lake centre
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
	// Overlapping basins combine continuously: every carve adds its cut, and the
	// highest raise (rim/abutment) wins, so there are no steps where they meet.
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
		let raise = 0;
		let lead = null;
		let leadDelta = 0;
		let w = 0;
		for (const b of cand) {
			if (Math.abs(x - b.cx) > b.reach || Math.abs(z - b.cz) > b.reach) continue;
			const [ u, v ] = b.toLocal(x, z);
			if (u < b.extent.u[0] || u > b.extent.u[1] || v < b.extent.v[0] || v > b.extent.v[1]) continue;
			if (orig === null) orig = world.groundY(x, z);
			const s = b.heightAtLocal(u, v, orig);
			if (!s) continue;
			const delta = s.h - orig;
			if (delta < 0) cut += delta;
			else raise = Math.max(raise, delta);
			w = Math.max(w, s.w);
			// The basin that changes this point most names the zone (for colouring).
			if (!lead || Math.abs(delta) > Math.abs(leadDelta) || (Math.abs(delta) < 1e-6 && s.w > lead.w)) {
				lead = { ...s, basinId: b.r.id };
				leadDelta = delta;
			}
		}
		if (!lead) return null;
		return { ...lead, h: orig + cut + raise, w };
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
	// Isabella's main dam sits at the south-west end, the lake runs north-east up the Kern.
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
	const sOf = (u, v) => {
		const a = u / Lu;
		const b = v / Lv;
		// Domain warp breaks up the ellipse into a more natural, valley-like outline.
		const warp = 1 + (fbm(a * 1.6 + seed * 0.01, b * 1.6, 3) - 0.5) * 0.45 * smooth(Math.min(1, (a + DAM_U) / 0.6));
		return (Math.hypot(a, b) / lobe(Math.atan2(b, a))) * warp;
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
	const P = Math.max(0.8, (Number.isFinite(ringMin) ? ringMin : h0 + Dmax) - 0.25);

	const rim = P + 0.4;
	const u0 = -DAM_U * Lu;
	const extent = { u: [ -1.95 * Lu - 7, 2.15 * Lu ], v: [ -2.3 * Lv, 2.3 * Lv ] };
	let damHalf = Lv * 0.4; // refined below once the bowl is known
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
		around.push(world.groundY(x, z) - P);
	}
	around.sort((a, b) => a - b);
	const relief = around.length ? around[Math.floor(around.length / 2)] / Dmax : 1;
	const gentle = 1 - smooth((relief - 0.45) / 0.4);
	const bowlShape = (u, v, s, g) => P - D * ((1 - Math.pow(s, 1.5)) * (1 - gentle) + Math.pow(Math.max(0, 1 - s * s), 1.5) * gentle) * g;
	const shoreW = 0.28 + 0.32 * gentle;
	// Lake bed right behind the dam; the canyon below starts a little lower.
	const damFloor = bowlShape(u0 + 0.05, 0, Math.min(0.99, sOf(u0 + 0.05, 0)), 1);
	// The carved canyon only runs a short way below the dam, then hands over to the natural
	// (pit-filled) valley, which drains on its own: CANYON_L units, floored at the ground there.
	const CANYON_L = 11;
	const canyonFloorMin = world.groundY(...toWorld(u0 - CANYON_L, 0)) - 0.12;

	// Carved height in local coordinates given the natural ground height.
	// Only ever digs down, except small abutments either side of the dam.
	function carve(u, v, orig) {
		let h;
		let zone;
		const ud = uDam(v);
		if (u >= ud) {
			const s = sOf(u, v);
			if (s < 1) {
				const g = 0.55 + 0.45 * Math.min(1, Math.max(0, (0.9 * Lu - u) / (0.9 * Lu - u0)));
				const lumps = (fbm(u * 0.35 + seed, v * 0.35, 3) - 0.5) * 0.3 * D;
				const shape = bowlShape(u, v, s, g) + lumps * (1 - s) * (1 - s);
				h = Math.min(orig, Math.min(shape, P - 0.02));
				zone = "bowl";
			} else if (s < 1 + shoreW) {
				const t = smooth((s - 1) / shoreW);
				h = Math.min(orig, P + (Math.max(orig, P) - P) * t);
				zone = t < 0.6 ? "shore" : "outside";
			} else {
				h = orig;
				zone = "outside";
			}
		} else {
			// Under an arch's bow (between u0 and its face) the canyon floor runs on level.
			const d = Math.max(0, u0 - u);
			// Canyon below the dam: never higher than a line falling away from the dam,
			// and following the natural valley once that is lower.
			// ...but never below the natural valley where the canyon leaves the carved patch, so
			// there is no sill at its far end to trap the river, and the cut stays shallow where
			// the valley below the dam is open.
			const floorY = Math.min(orig - 0.12, Math.max(damFloor - 0.35 - 0.09 * d, canyonFloorMin + 0.012 * Math.max(0, CANYON_L - d)));
			const cw = damHalf * 0.35 + 0.3 * d + 1.2 * smooth(d / (6 + 0.4 * Lu));
			const canyon = floorY + Math.pow(Math.abs(v) / cw, 2) * (rim + 1 - floorY);
			const keep = 1 - smooth((d - CANYON_L * 0.55) / (CANYON_L * 0.45));
			h = orig + (Math.min(orig, canyon) - orig) * keep;
			zone = Math.abs(v) < cw && keep > 0.5 ? "canyon" : "outside";
		}
		// Abutments: ground beside the dam ends rises to just above the crest.
		const du = Math.abs(u - u0);
		const av = Math.abs(v);
		if (du < 1.6 && av > damHalf * 0.8 && av < damHalf * 1.9) {
			const k = smooth(1 - du / 1.6) * smooth(1 - Math.abs(av - damHalf * 1.2) / (damHalf * 0.7));
			h = Math.max(h, h + (rim + 0.3 - h) * k * (rim + 0.3 > h ? 1 : 0));
			if (k > 0.3) zone = "abutment";
		}
		return { h, zone };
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
		return { h: orig + (c.h - orig) * w, w, zone: c.zone, u, v };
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
	damHalf = vEdge * 1.12 + 0.3;
	basin.dam = { u: u0, halfWidth: damHalf, crest: P + 0.35, bulge };
	basin.damU = uDam;
	return basin;
}
