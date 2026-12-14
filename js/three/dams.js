// Dam models, merged into one vertex-coloured mesh: curved concrete arch and
// gravity walls or trapezoidal earth/rockfill embankments, a crest road, spillway
// (gated crest or abutment chute), a powerhouse, and instanced white-water foam.
import { bulgeOf, damTypeOf, isConcrete, structureOf } from "./damTypes.js";
import { hash2 } from "./world.js";
import { groundSurface } from "./outflowPaths.js";

const SEGMENTS = 28;

function builder(THREE) {
	const pos = [];
	const col = [];
	const matType = [];
	const c = new THREE.Color();
	const tri = (a, b, d, color, mt = 0) => {
		pos.push(...a, ...b, ...d);
		for (let i = 0; i < 3; i++) {
			col.push(color.r, color.g, color.b);
			matType.push(mt);
		}
	};
	const quad = (a, b, d, e, color, mt = 0) => {
		tri(a, b, d, color, mt);
		tri(a, d, e, color, mt);
	};
	return {
		pos,
		col,
		matType,
		c,
		quad,
		// Axis-aligned-in-plan box given centre, plan axes, size (sx along ax, sy vertical, sz along az) and colours.
		box(center, ax, az, sx, sy, sz, side, top, sideMat = 0, topMat = sideMat) {
			const [ x, y, z ] = center;
			const p = (i, j, k) => [ x + ax[0] * i * sx / 2 + az[0] * k * sz / 2, y + j * sy, z + ax[1] * i * sx / 2 + az[1] * k * sz / 2 ];
			quad(p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), top, topMat);
			quad(p(-1, 0, -1), p(1, 0, -1), p(1, 1, -1), p(-1, 1, -1), side, sideMat);
			quad(p(1, 0, 1), p(-1, 0, 1), p(-1, 1, 1), p(1, 1, 1), side, sideMat);
			quad(p(-1, 0, 1), p(-1, 0, -1), p(-1, 1, -1), p(-1, 1, 1), side, sideMat);
			quad(p(1, 0, -1), p(1, 0, 1), p(1, 1, 1), p(1, 1, -1), side, sideMat);
		},
	};
}

export function createDams(THREE, data, basins, world = null, quality = "high") {
	const surface = world ? groundSurface(basins, world) : null;
	const B = builder(THREE);
	const C = {
		concrete: new THREE.Color(0xc2bbb0),
		concreteLift: new THREE.Color(0xaaa296),
		stain: new THREE.Color(0x827b70),
		damp: new THREE.Color(0x6e685f),
		parapet: new THREE.Color(0xd2cbc0),
		chute: new THREE.Color(0x9b958a),
		road: new THREE.Color(0x52524f),
		riprap: new THREE.Color(0x8c8273),
		riprapDark: new THREE.Color(0x635b50),
		grass: new THREE.Color(0x847a5d),
		rock: new THREE.Color(0x7c7468),
		roof: new THREE.Color(0x4a4e54),
		house: new THREE.Color(0xb6ae9f),
		gate: new THREE.Color(0x3a424b),
		window: new THREE.Color(0x27313b),
		bridge: new THREE.Color(0xbab3a6),
	};
	const foamSpots = [];
	const info = new Map();

	for (const bs of basins.basins) {
		const type = structureOf(damTypeOf(bs.r));
		const concrete = isConcrete(type);
		const hw = bs.dam.halfWidth;
		const bulge = bulgeOf(bs.r);
		const crest = bs.dam.crest;
		const seed = bs.r.id.charCodeAt(0) * 31 + bs.r.id.charCodeAt(1);

		const axisAt = (t) => {
			const v = (t * 2 - 1) * hw;
			const u = bs.dam.u + bulge * hw * (1 - (t * 2 - 1) ** 2);
			return [ u, v ];
		};
		const groundAt = (u, v) => {
			let h = Infinity;
			for (const du of [ 0.25, 0, -0.3 ]) {
				const [ x, z ] = bs.toWorld(u + du, v);
				const s = basins.surfaceAt(x, z);
				if (s) h = Math.min(h, s.h);
			}
			return h === Infinity ? crest - 1 : h;
		};
		const bottoms = [];
		for (let i = 0; i <= SEGMENTS; i++) {
			const [ u, v ] = axisAt(i / SEGMENTS);
			bottoms.push(Math.min(crest - 0.15, groundAt(u, v) - 0.25));
		}
		const hMax = crest - Math.min(...bottoms);
		const tc = concrete ? 0.06 * hMax + 0.12 : 0.1 * hMax + 0.18;
		// Section across the wall, upstream -> downstream: [offset along -eu, height fraction].
		const section = (h) => {
			if (type === "arch") return [ [ 0, 0 ], [ 0, 1 ], [ tc, 1 ], [ 0.17 * hMax + 0.15, 0 ] ];
			// Horizontal proportions are scaled down to match the terrain's vertical exaggeration.
			if (concrete) return [ [ -0.03 * h, 0 ], [ 0, 1 ], [ tc, 1 ], [ 0.34 * h + tc, 0 ] ];
			const k = type === "rockfill" ? 0.7 : 0.9;
			return [ [ -k * h - tc, 0 ], [ -tc, 1 ], [ tc, 1 ], [ k * 0.9 * h + tc, 0 ] ];
		};
		const faceColor = (face, y, t, frac = 0.5) => {
			const n = hash2(Math.round(t * 60) + seed, Math.round(y * 6));
			if (face === 1) return B.c.copy(C.road);
			if (concrete) {
				const lift = Math.abs(Math.sin(y * 4.2)) > 0.93;
				B.c.copy(lift ? C.concreteLift : C.concrete).multiplyScalar(0.96 + n * 0.06);
				if (face === 2) {
					// Weathering: vertical seep stains from the crest and a damp band at the toe.
					const col = Math.round(t * SEGMENTS);
					const stain = hash2(col + seed, 7) > 0.62 ? (0.25 + 0.35 * hash2(col, 3)) * (0.3 + 0.7 * frac) : 0;
					B.c.lerp(C.stain, stain).lerp(C.damp, (1 - Math.min(1, frac * 5)) * 0.55);
				}
				return B.c;
			}
			if (type === "rockfill" || face === 0) return B.c.copy(C.riprap).lerp(C.riprapDark, 0.25 + n * 0.12);
			// Earthfill downstream face: warm foothill earth/grass with subtle horizontal berms.
			const berm = Math.abs(Math.sin(frac * Math.PI * 3)) < 0.09;
			return B.c.copy(C.grass).lerp(C.rock, n * 0.22).multiplyScalar(berm ? 0.88 : 1);
		};

		const faceMat = (face) => {
			if (face === 1) return 3;
			if (concrete) return 0;
			if (type === "rockfill" || face === 0) return 1;
			return 2;
		};
		// Wall surface, face by face, with a few rows so colour noise reads as texture.
		const ROWS = concrete ? 8 : 6;
		const pt = (i, sx, frac) => {
			const t = i / SEGMENTS;
			const [ u, v ] = axisAt(t);
			const y = bottoms[i] + frac * (crest - bottoms[i]);
			const [ x, z ] = bs.toWorld(u - sx, v);
			return [ x, y, z ];
		};
		for (let i = 0; i < SEGMENTS; i++) {
			const s0 = section(crest - bottoms[i]);
			const s1 = section(crest - bottoms[i + 1]);
			for (let f = 0; f < 3; f++) {
				const mt = faceMat(f);
				for (let r = 0; r < ROWS; r++) {
					const lerp = (s, k) => [ s[f][0] + (s[f + 1][0] - s[f][0]) * k, s[f][1] + (s[f + 1][1] - s[f][1]) * k ];
					const a0 = lerp(s0, r / ROWS);
					const a1 = lerp(s0, (r + 1) / ROWS);
					const b0 = lerp(s1, r / ROWS);
					const b1 = lerp(s1, (r + 1) / ROWS);
					const p00 = pt(i, a0[0], a0[1]);
					const p01 = pt(i, a1[0], a1[1]);
					const p10 = pt(i + 1, b0[0], b0[1]);
					const p11 = pt(i + 1, b1[0], b1[1]);
					B.quad(p00, p10, p11, p01, faceColor(f, p00[1], i / SEGMENTS, (a0[1] + a1[1]) / 2), mt);
				}
			}
		}
		// End caps (buried in the abutments; match the dam's own material so earthfill ends never show grey concrete).
		for (const i of [ 0, SEGMENTS ]) {
			const s = section(crest - bottoms[i]);
			const ps = s.map(([ sx, fr ]) => pt(i, sx, fr));
			B.quad(ps[0], ps[1], ps[2], ps[3], concrete ? C.concreteLift : C.riprap, concrete ? 0 : 1);
		}

		// Parapet walls along both edges of the crest road (with real thickness so they read as solid concrete curbs).
		const pOffs = concrete ? [ 0, tc ] : [ -tc, tc ];
		const ph = 0.08 + 0.018 * hMax / 6;
		const pw = Math.min(0.055, tc * 0.22);
		for (let i = 0; i < SEGMENTS; i++) {
			for (const off of pOffs) {
				const p0 = pt(i, off, 1);
				const p1 = pt(i + 1, off, 1);
				const q0 = pt(i, off + (off <= 0 ? pw : -pw), 1);
				const q1 = pt(i + 1, off + (off <= 0 ? pw : -pw), 1);
				const up = (p) => [ p[0], p[1] + ph, p[2] ];
				B.quad(p0, p1, up(p1), up(p0), C.parapet, 0);
				B.quad(q1, q0, up(q0), up(q1), C.concreteLift, 0);
				B.quad(up(p0), up(p1), up(q1), up(q0), C.parapet, 0);
			}
		}

		const eu = bs.eu;
		const ev = bs.ev;
		const down = [ -eu[0], -eu[1] ];
		const [ mu, mv ] = axisAt(0.5);
		// The full run of the downstream face, down to the lake-bed depth it is built from.
		const fullToe = section(crest - bottoms[SEGMENTS / 2])[3][0];
		// The foot of the face as it shows: where the ground downstream stands high (a lake carved
		// into flat country, as at Perris), the face goes under it well short of the full run, and a
		// river started at the full run began out on bare ground. March down the face and stop
		// where it comes within TOE_MARGIN of the ground (more on low quality, whose coarser grid
		// rounds the ground up), so the river leaves from under what shows of the dam.
		const TOE_MARGIN = quality === "low" ? 0.4 : 0.12;
		// The drawn ground is interpolated over grid cells, so take the highest ground near the point.
		const REACH = quality === "low" ? 0.6 : 0.35;
		const groundNear = (x, z) => Math.max(surface(x, z), surface(x + REACH, z), surface(x - REACH, z), surface(x, z + REACH), surface(x, z - REACH));
		const toe = (() => {
			if (!surface) return fullToe;
			const sec = section(crest - bottoms[SEGMENTS / 2]);
			const d0 = sec[2][0];
			const h = crest - bottoms[SEGMENTS / 2];
			for (let k = 1; k <= 60; k++) {
				const d = d0 + (fullToe - d0) * k / 60;
				const [ gx, gz ] = bs.toWorld(mu - d, mv);
				if (crest - h * k / 60 <= groundNear(gx, gz) + TOE_MARGIN) return d;
			}
			return fullToe;
		})();
		// Where the river leaves the dam: the foot of the downstream face, tucked just under it so
		// the ribbon runs out from the concrete with no strip of bare ground between.
		const TOE_OUT = 0.04;
		const toePoint = (() => {
			const [ x, z ] = bs.toWorld(mu - toe - TOE_OUT, mv);
			return [ x, groundAt(mu - toe - TOE_OUT, mv) + 0.05, z ];
		})();
		// Where the river is routed from (the foot of the full run), so its course stays the same;
		// outflow.js runs it straight in from toePoint.
		const routeFrom = bs.toWorld(mu - fullToe - TOE_OUT, mv);
		const faceBase = (() => {
			const [ x, z ] = bs.toWorld(mu - toe, mv);
			return [ x, groundAt(mu - toe, mv), z ];
		})();
		const scale = Math.max(0.6, hw / 4);

		// Powerhouse at the toe: deep foundation plinth, main concrete turbine hall with dark bay
		// windows, rooftop parapet, crane penthouse, and transformer/switchyard annex.
		const [ phx, phz ] = bs.toWorld(mu - toe - 0.55 * scale, mv + hw * 0.25);
		const phy = groundAt(mu - toe - 0.55 * scale, mv + hw * 0.25) - 0.05;
		// Grounded concrete foundation skirt so the building never floats on sloped canyon banks.
		B.box([ phx, phy - 0.42 * scale, phz ], ev, down, 0.98 * scale, 0.48 * scale, 0.58 * scale, C.concreteLift, C.concreteLift, 0, 0);
		// Main turbine hall
		B.box([ phx, phy, phz ], ev, down, 0.92 * scale, 0.46 * scale, 0.52 * scale, C.house, C.roof, 0, 4);
		// Recessed turbine-bay windows along the downstream facade
		const [ wx, wz ] = bs.toWorld(mu - toe - 0.81 * scale, mv + hw * 0.25);
		B.box([ wx, phy + 0.14 * scale, wz ], ev, down, 0.72 * scale, 0.16 * scale, 0.04 * scale, C.window, C.window, 4, 4);
		// Rooftop parapet trim (correctly proportioned: sx wide, sy low rim, sz deep)
		B.box([ phx, phy + 0.46 * scale, phz ], ev, down, 0.96 * scale, 0.07 * scale, 0.56 * scale, C.parapet, C.roof, 0, 4);
		// Raised gantry crane penthouse
		const [ crx, crz ] = bs.toWorld(mu - toe - 0.52 * scale, mv + hw * 0.25 - 0.14 * scale);
		B.box([ crx, phy + 0.53 * scale, crz ], ev, down, 0.44 * scale, 0.16 * scale, 0.28 * scale, C.concreteLift, C.roof, 0, 4);
		// Downstream transformer / switchyard annex
		const [ tbx, tbz ] = bs.toWorld(mu - toe - 0.88 * scale, mv + hw * 0.25 + 0.18 * scale);
		B.box([ tbx, phy - 0.25 * scale, tbz ], ev, down, 0.46 * scale, 0.46 * scale, 0.26 * scale, C.chute, C.road, 0, 4);
		// Embankment dams get a vertical concrete intake/control tower with an access footbridge to the crest.
		if (!concrete) {
			const itU = mu + 0.36 * scale;
			const itV = mv - hw * 0.26;
			const [ itx, itz ] = bs.toWorld(itU, itV);
			const ity = Math.min(crest - 0.2, groundAt(itU, itV) - 0.35);
			const towerH = Math.max(0.55 * scale, crest - ity + 0.26 * scale);
			B.box([ itx, ity, itz ], ev, down, 0.22 * scale, towerH, 0.22 * scale, C.concrete, C.roof, 0, 4);
			B.box([ itx, ity + towerH, itz ], ev, down, 0.26 * scale, 0.07 * scale, 0.26 * scale, C.concreteLift, C.roof, 0, 4);
			// Slim access bridge from intake tower to crest road
			const [ brx, brz ] = bs.toWorld((itU + mu) * 0.5, itV);
			B.box([ brx, crest + 0.02, brz ], ev, down, 0.11 * scale, 0.06 * scale, Math.max(0.2, itU - mu), C.bridge, C.road, 0, 3);
		}

		let spillTop;
		let spillBottom;
		let chute = null;
		let chuteWidth = 0;
		let chuteClear = null;
		if (concrete) {
			// Gated crest spillway: weathered piers, dark steel radial gates between them, and a crest bridge deck.
			for (let p = 0; p < 6; p++) {
				const t = 0.38 + p * 0.048;
				const [ u, v ] = axisAt(t);
				const [ x, z ] = bs.toWorld(u - tc * 0.5, v);
				B.box([ x, crest, z ], ev, down, 0.13 * scale, 0.22 * scale, tc * 1.12, C.concreteLift, C.parapet, 0, 0);
				if (p < 5) {
					const [ gu, gv ] = axisAt(t + 0.024);
					const [ gx, gz ] = bs.toWorld(gu - tc * 0.58, gv);
					B.box([ gx, crest - 0.02, gz ], ev, down, 0.048 * hw * 1.7, 0.16 * scale, tc * 0.42, C.gate, C.gate, 4, 4);
				}
			}
			const [ bu, bv ] = axisAt(0.5);
			const [ bx, bz ] = bs.toWorld(bu - tc * 0.5, bv);
			B.box([ bx, crest + 0.22 * scale, bz ], ev, down, 0.26 * hw * 2.0, 0.06 * scale, tc * 1.18, C.bridge, C.road, 0, 3);
			const [ u1, v1 ] = axisAt(0.5);
			const [ x1, z1 ] = bs.toWorld(u1 - tc, v1);
			spillTop = [ x1, crest, z1 ];
			spillBottom = toePoint;
		} else {
			// Chute spillway down the right abutment.
			const sv = hw * 1.08 + 0.3;
			const pts = [];
			const len = bs.Lu * 0.85;
			const cw = 0.36 * scale;
			// Highest ground under the chute's whole width, so its floor never dips into the slope.
			const under = (u) => {
				let h = -Infinity;
				for (const dv of [ -cw * 1.1, -cw * 0.5, 0, cw * 0.5, cw * 1.1 ]) {
					for (const du of [ -0.2, 0, 0.2 ]) {
						const [ x, z ] = bs.toWorld(u + du, sv + dv);
						const sfc = basins.surfaceAt(x, z);
						h = Math.max(h, sfc ? sfc.h : groundAt(u, sv));
					}
				}
				return h;
			};
			for (let k = 0; k <= 14; k++) {
				const u = bs.dam.u - (len * k) / 14;
				const g = under(u);
				const y = k === 0 ? crest - 0.3 : Math.min(pts[k - 1][1] - 0.02, g + 0.12);
				pts.push([ u, Math.max(y, g + 0.08) ]);
			}
			for (let k = 0; k < 14; k++) {
				const [ ua, ya ] = pts[k];
				const [ ub, yb ] = pts[k + 1];
				const w = cw;
				const P = (u, v, y) => {
					const [ x, z ] = bs.toWorld(u, v);
					return [ x, y, z ];
				};
				B.quad(P(ua, sv - w, ya), P(ua, sv + w, ya), P(ub, sv + w, yb), P(ub, sv - w, yb), B.c.copy(C.chute).multiplyScalar(0.94 + 0.08 * hash2(k, seed)), 0);
				// Grounded training walls extending slightly below the floor so the chute never looks paper-thin.
				B.quad(P(ua, sv - w, ya + 0.17), P(ua, sv - w, ya - 0.16), P(ub, sv - w, yb - 0.16), P(ub, sv - w, yb + 0.17), C.concreteLift, 0);
				B.quad(P(ua, sv + w, ya - 0.16), P(ua, sv + w, ya + 0.17), P(ub, sv + w, yb + 0.17), P(ub, sv + w, yb - 0.16), C.concreteLift, 0);
			}
			const [ x0, z0 ] = bs.toWorld(pts[0][0], sv);
			const [ x1, z1 ] = bs.toWorld(pts[14][0], sv);
			spillTop = [ x0, pts[0][1] + 0.04, z0 ];
			spillBottom = [ x1, pts[14][1] + 0.04, z1 ];
			chute = pts.map(([ u, y ]) => {
				const [ x, z ] = bs.toWorld(u, sv);
				return [ x, y + 0.05, z ];
			});
			chuteWidth = 0.34 * scale;
			chuteClear = Math.min(...pts.map(([ u, y ]) => y - under(u)));
			// Headworks: grounded concrete weir, dark steel radial gates, weathered piers, and continuous bridge deck.
			const [ hx, hz ] = bs.toWorld(pts[0][0] + 0.15, sv);
			B.box([ hx, pts[0][1] - 0.32, hz ], ev, down, cw * 2.35, 0.56, 0.38, C.concreteLift, C.chute, 0, 0);
			// Dark steel gates spanning the bays
			B.box([ hx, pts[0][1] + 0.08, hz ], ev, down, cw * 1.95, 0.24, 0.22, C.gate, C.gate, 4, 4);
			for (let g = -2; g <= 2; g++) {
				const [ gx, gz ] = bs.toWorld(pts[0][0] + 0.15, sv + g * 0.17 * scale);
				B.box([ gx, pts[0][1] + 0.08, gz ], ev, down, 0.075, 0.32, 0.42, C.concrete, C.concreteLift, 0, 0);
			}
			// Bridge deck across headworks piers
			B.box([ hx, pts[0][1] + 0.39, hz ], ev, down, cw * 2.45, 0.06, 0.32, C.bridge, C.road, 0, 3);
			// Grounded stilling basin at the foot with energy-dissipating baffle blocks.
			const [ bx, bz ] = bs.toWorld(pts[14][0] - 0.3, sv);
			B.box([ bx, pts[14][1] - 0.22, bz ], ev, down, cw * 2.8, 0.32, 0.9, C.concreteLift, C.chute, 0, 0);
			for (const bo of [ -0.45, 0, 0.45 ]) {
				const [ bfx, bfz ] = bs.toWorld(pts[14][0] - 0.22, sv + bo * cw);
				B.box([ bfx, pts[14][1] + 0.08, bfz ], ev, down, 0.11 * scale, 0.12, 0.14, C.concrete, C.concreteLift, 0, 0);
			}
		}

		// Foam: outlet below the dam, and the spillway when the lake is nearly full.
		const [ ox, oz ] = bs.toWorld(mu - toe - 0.4 - 2.2 * scale, mv);
		const outletEnd = [ ox, groundAt(mu - toe - 0.4 - 2.2 * scale, mv) + 0.06, oz ];
		// Spill sheet only on a concrete dam's own face; chutes get a ribbon in outflow.js.
		if (concrete) foamSpots.push({ id: bs.r.id, kind: "spill", a: spillTop, b: spillBottom, width: 0.18 * hw });
		void outletEnd;
		info.set(bs.r.id, {
			type, crest, toePoint, center: bs.toWorld(mu, mv), height: hMax, scale, concrete,
			// The powerhouse at the toe (wildlife keeps clear of it).
			powerhouse: [ phx, groundAt(mu - toe - 0.55 * scale, mv + hw * 0.25) - 0.05, phz, 0.9 * scale, 0.5 * scale, 0.55 * scale ],
			toeU: mu - toe - TOE_OUT, routeFrom, routeU: mu - fullToe - TOE_OUT, faceBase, spillTop, spillBottom, halfWidth: hw, groundAt, chute, chuteWidth, chuteClear,
			lights: [ axisAt(0.02), axisAt(0.98) ].map(([ u, v ]) => {
				const [ x, z ] = bs.toWorld(u - tc * 0.5, v);
				return [ x, crest + 0.25, z ];
			}).concat([ [ phx, groundAt(mu - toe - 0.55 * scale, mv + hw * 0.25) + 0.55 * scale, phz ] ]),
		});
	}

	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.Float32BufferAttribute(B.pos, 3));
	geom.setAttribute("color", new THREE.Float32BufferAttribute(B.col, 3));
	geom.setAttribute("aMat", new THREE.Float32BufferAttribute(B.matType, 1));
	geom.computeVertexNormals();
	const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.03, side: THREE.DoubleSide });
	// World-space procedural material detail + bump normals for every dam surface:
	// 0 = weathered concrete (lifts, joints, seepage streaks), 1 = tumbled granite riprap boulders,
	// 2 = terraced earthfill / foothill grass berms, 3 = asphalt crest road, 4 = dark steel / roof.
	mat.onBeforeCompile = (sh) => {
		sh.vertexShader = sh.vertexShader
			.replace("#include <common>", "#include <common>\nattribute float aMat;\nvarying vec3 vDamW;\nvarying float vMat;")
			.replace("#include <begin_vertex>", "#include <begin_vertex>\nvDamW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvMat = aMat;");
		sh.fragmentShader = sh.fragmentShader
			.replace("#include <common>", `#include <common>
varying vec3 vDamW;
varying float vMat;
float gDamBump;
float dh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float dn(vec2 p) {
	vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(dh(i), dh(i + vec2(1.0, 0.0)), f.x), mix(dh(i + vec2(0.0, 1.0)), dh(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Cellular rock/cobble height for upstream riprap & rockfill embankments.
float dRock(vec2 p) {
	vec2 i = floor(p); vec2 f = fract(p);
	float d1 = 8.0, d2 = 8.0;
	for (int y = -1; y <= 1; y++) {
		for (int x = -1; x <= 1; x++) {
			vec2 g = vec2(float(x), float(y));
			vec2 o = vec2(dh(i + g), dh(i + g + vec2(17.3, 41.9)));
			float d = length(g + o - f);
			if (d < d1) { d2 = d1; d1 = d; }
			else if (d < d2) { d2 = d; }
		}
	}
	return clamp((d2 - d1) * 1.4, 0.0, 1.0);
}`)
			.replace("#include <color_fragment>", `#include <color_fragment>
{
	vec3 c = diffuseColor.rgb;
	float along = vDamW.x * 0.72 + vDamW.z * 0.69;
	float crossA = vDamW.x * 0.69 - vDamW.z * 0.72;
	gDamBump = 0.0;
	if (vMat < 0.5) {
		// Weathered concrete: formwork lifts, vertical monolith joints, blotches, rain streaks.
		float lift = smoothstep(0.45, 0.5, abs(fract(vDamW.y * 2.4) - 0.5));
		float joint = smoothstep(0.482, 0.5, abs(fract(along * 0.58) - 0.5));
		float blotch = dn(vec2(along * 1.1, vDamW.y * 0.9)) * 0.6 + dn(vec2(along * 3.4, vDamW.y * 2.8)) * 0.4;
		float speck = dn(vec2(along * 26.0, vDamW.y * 26.0));
		float streak = smoothstep(0.56, 0.92, dn(vec2(along * 6.5, vDamW.y * 0.35)));
		float k = (0.88 + 0.18 * blotch) * (0.95 + 0.09 * speck) * (1.0 - 0.17 * lift - 0.13 * joint) * (1.0 - 0.16 * streak);
		diffuseColor.rgb = c * k;
		gDamBump = (blotch * 0.4 + speck * 0.3 - lift * 0.6 - joint * 0.5) * 0.22;
	} else if (vMat < 1.5) {
		// Riprap / rockfill: coarse angular granite boulders sampled isotropically in world space (no horizontal banding).
		vec2 rp = vDamW.xz * 2.4 + vec2(vDamW.y * 1.15, -vDamW.y * 0.95);
		float r1 = dRock(rp * 1.9);
		float r2 = dRock(rp * 4.1 + 3.7);
		float rock = r1 * 0.65 + r2 * 0.35;
		float tone = dn(rp * 1.4 + 2.1);
		vec3 warm = c * vec3(1.09, 1.04, 0.96);
		vec3 cool = c * vec3(0.85, 0.88, 0.92);
		vec3 stone = mix(cool, warm, tone);
		diffuseColor.rgb = stone * (0.68 + 0.44 * smoothstep(0.06, 0.65, rock));
		gDamBump = rock * 0.48;
	} else if (vMat < 2.5) {
		// Earthfill downstream face: compacted foothill soil, gentle drainage berms, natural grass patches.
		vec2 ep = vDamW.xz * 1.2 + vec2(vDamW.y * 0.7, vDamW.y * 0.5);
		float berm = smoothstep(0.42, 0.5, abs(fract(vDamW.y * 1.1) - 0.5));
		float grass = dn(ep * 1.6) * 0.6 + dn(ep * 4.8) * 0.4;
		float grain = dn(vDamW.xz * 14.0);
		vec3 drySoil = c * vec3(1.06, 0.98, 0.86);
		vec3 scrub = c * vec3(0.76, 0.84, 0.64);
		vec3 col = mix(drySoil, scrub, smoothstep(0.35, 0.75, grass));
		col *= (0.88 + 0.2 * grain) * (1.0 - 0.1 * berm);
		diffuseColor.rgb = col;
		gDamBump = (grain * 0.3 + grass * 0.2 - berm * 0.35) * 0.24;
	} else if (vMat < 3.5) {
		// Asphalt crest road: dark aggregate grain + subtle weathering.
		float gr = dn(vDamW.xz * 18.0) * 0.6 + dn(vDamW.xz * 5.0) * 0.4;
		diffuseColor.rgb = c * (0.86 + 0.24 * gr);
		gDamBump = gr * 0.06;
	} else {
		// Steel radial gates / powerhouse roof / architectural bays: clean matte weathering, no moire.
		float w = dn(vDamW.xz * 3.5 + vDamW.y * 2.0);
		diffuseColor.rgb = c * (0.92 + 0.14 * w);
		gDamBump = w * 0.04;
	}
}`)
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{
	vec3 dpx = dFdx(-vViewPosition);
	vec3 dpy = dFdy(-vViewPosition);
	float dbx = dFdx(gDamBump);
	float dby = dFdy(gDamBump);
	vec3 r1 = cross(dpy, normal);
	vec3 r2 = cross(normal, dpx);
	float det = dot(dpx, r1);
	if (abs(det) > 1e-6) {
		vec3 surfGrad = sign(det) * (dbx * r1 + dby * r2);
		normal = normalize(abs(det) * normal - surfGrad * 0.28);
	}
}`);
	};
	const mesh = new THREE.Mesh(geom, mat);
	mesh.castShadow = true;
	mesh.receiveShadow = true;

	const foam = createFoam(THREE, foamSpots);
	return { mesh, foam, info };
}

const FOAM_VERT = `
	attribute float aIntensity;
	attribute float aKind;
	varying vec2 vUv;
	varying float vI;
	varying float vKind;
	void main() {
		vUv = uv;
		vI = aIntensity;
		vKind = aKind;
		gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
	}`;

const FOAM_FRAG = `
	uniform float uTime;
	uniform vec3 uColor;
	uniform float uNight;
	varying vec2 vUv;
	varying float vI;
	varying float vKind;
	float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
	float noise(vec2 p) {
		vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
		return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
	}
	void main() {
		if (vI < 0.01) discard;
		// Spill sheets stream fast in fine vertical threads; the tailrace churns.
		float speed = vKind > 0.5 ? 7.0 : 3.2;
		vec2 p = vKind > 0.5 ? vec2(vUv.x * 14.0, vUv.y * 6.0 + uTime * speed) : vec2(vUv.x * 5.0, vUv.y * 10.0 + uTime * speed);
		float n = noise(p) * 0.6 + noise(p * 2.3 + 7.0) * 0.4;
		float edge = smoothstep(0.0, 0.2, vUv.x) * smoothstep(1.0, 0.8, vUv.x) * smoothstep(0.0, 0.06, vUv.y) * smoothstep(1.0, 0.85, vUv.y);
		float body = vKind > 0.5 ? 0.55 : 0.3;
		float a = edge * vI * (body + (1.0 - body) * smoothstep(0.3, 0.7, n));
		vec3 col = mix(vec3(0.62, 0.8, 0.9), uColor, smoothstep(0.35, 0.8, n));
		col += uNight * vec3(0.06, 0.09, 0.12);
		gl_FragColor = vec4(col, min(1.0, a * 1.15));
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

function createFoam(THREE, spots) {
	const geom = new THREE.PlaneGeometry(1, 1);
	geom.rotateX(-Math.PI / 2);
	// uv.y runs along the flow (local -z -> +z after rotation is v from 1 to 0); keep as is.
	geom.setAttribute("aIntensity", new THREE.InstancedBufferAttribute(new Float32Array(spots.length), 1));
	geom.setAttribute("aKind", new THREE.InstancedBufferAttribute(new Float32Array(spots.map((s) => (s.kind === "spill" ? 1 : 0))), 1));
	const uniforms = { uTime: { value: 0 }, uColor: { value: new THREE.Color(0xf4fbff) }, uNight: { value: 0 } };
	const mat = new THREE.ShaderMaterial({ vertexShader: FOAM_VERT, fragmentShader: FOAM_FRAG, uniforms, transparent: true, depthWrite: false });
	const mesh = new THREE.InstancedMesh(geom, mat, spots.length);
	mesh.frustumCulled = false;
	mesh.renderOrder = 3;
	const m = new THREE.Matrix4();
	spots.forEach((s, i) => {
		const a = new THREE.Vector3(...s.a);
		const b = new THREE.Vector3(...s.b);
		const along = b.clone().sub(a);
		const len = Math.max(0.3, along.length());
		along.normalize();
		const side = new THREE.Vector3(along.z, 0, -along.x).normalize();
		const up = new THREE.Vector3().crossVectors(along, side).normalize();
		if (up.y < 0) {
			up.negate();
			side.negate();
		}
		// Local plane: x across (side), z along the flow, y up.
		m.makeBasis(side.multiplyScalar(s.width), up, along.multiplyScalar(len));
		m.setPosition(a.clone().add(b).multiplyScalar(0.5).add(new THREE.Vector3(0, 0.08, 0)));
		mesh.setMatrixAt(i, m);
	});
	mesh.instanceMatrix.needsUpdate = true;
	return {
		mesh,
		uniforms,
		spots,
		apply(intensities) {
			const arr = geom.attributes.aIntensity.array;
			for (let i = 0; i < spots.length; i++) arr[i] = intensities[i];
			geom.attributes.aIntensity.needsUpdate = true;
		},
	};
}
