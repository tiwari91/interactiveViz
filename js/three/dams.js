// Dam models. Each follows its real structure (damTypes.js): curved concrete walls with an overflow
// or gated bays, or earth and rock embankments with benches, plus headworks and chute or a
// morning-glory intake, powerhouse and white water. Sizes along the ground are world units;
// heights are world units at the close view's vertical scale (CLOSE_V), so what is square there is
// square in life. Everything big is one merged mesh; rails, lamps, hoists, yards and roads are a
// second mesh per dam, built and drawn only close up on High quality.
import { damTypeOf, isConcrete, structureOf } from "./damTypes.js";
import { CLOSE_V } from "./basins.js";
import { damMaterial, MAT, photoTextures } from "./damMaterials.js";
import { fbm, hash2 } from "./world.js";
import { groundSurface } from "./outflowPaths.js";

const UP = 1 / CLOSE_V; // local height of one world unit in the close view
const DETAIL_DIST = 34;
const FAR = 9; // "height over ground" of parts that never touch it
const lerp = (a, b, t) => a + (b - a) * t;

function builder(THREE, index) {
	const pos = [];
	const col = [];
	const mat = [];
	const info = [];
	const dam = [];
	const tri = (p, q, r, color, mt, ip, iq, ir) => {
		pos.push(...p, ...q, ...r);
		info.push(...ip, ...iq, ...ir);
		for (let i = 0; i < 3; i++) {
			col.push(color.r, color.g, color.b);
			mat.push(mt);
			dam.push(index.i);
		}
	};
	const quad = (a, b, c, d, color, mt = 0, ia = [ 0, 0, FAR, 0 ], ib = ia, ic = ia, id = ia) => {
		tri(a, b, c, color, mt, ia, ib, ic);
		tri(a, c, d, color, mt, ia, ic, id);
	};
	return {
		quad,
		tri,
		get count() { return mat.length; },
		geometry() {
			const g = new THREE.BufferGeometry();
			g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
			g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
			g.setAttribute("aMat", new THREE.Float32BufferAttribute(mat, 1));
			g.setAttribute("aInfo", new THREE.Float32BufferAttribute(info, 4));
			g.setAttribute("aDam", new THREE.Float32BufferAttribute(dam, 1));
			g.computeVertexNormals();
			return g;
		},
	};
}

function colours(THREE) {
	const c = (hex) => new THREE.Color(hex);
	return {
		concrete: c(0xb4b0a6), pale: c(0xc4c0b6), old: c(0x98948a), chute: c(0xb8b4aa),
		road: c(0x4c4c4a), gravel: c(0x9c8f7a), track: c(0x8c8576), riprap: c(0x8f877a), rock: c(0x948d82), soil: c(0x8d7d63),
		steel: c(0x59636b), gate: c(0x4d4a45), dark: c(0x15181b), rail: c(0xb8bcbd), pipe: c(0x8b9090),
		house: c(0xc3bbaa), roof: c(0x77756f), window: c(0x2b3a45), white: c(0xe6e6e2), orange: c(0xc9672c),
		car1: c(0x9a2f2a), car2: c(0xd8d8d4), car3: c(0x33475c),
	};
}

// The most an access road falls over four of its steps (0.36 along).
const ROAD_DROP = 0.25;

export function createDams(THREE, data, basins, world = null, quality = "high", photo = photoTextures(THREE, quality)) {
	const high = quality === "high";
	const surface = world ? groundSurface(basins, world) : null;
	const index = { i: 0 };
	const B = builder(THREE, index);
	const C = colours(THREE);
	const info = new Map();
	const spots = [];
	const details = [];

	basins.basins.forEach((bs, i) => {
		index.i = i;
		const dam = buildDam({ B, C, bs, basins, surface, quality, spots });
		info.set(bs.r.id, dam.info);
		if (high) details.push({ i, at: dam.info.center, build: dam.detail, mesh: null });
	});

	const night = { value: 0 };
	const { mat, uniforms } = damMaterial(THREE, photo, { quality, night });
	const mesh = new THREE.Mesh(B.geometry(), mat);
	mesh.castShadow = true;
	mesh.receiveShadow = true;

	const foam = createFoam(THREE, spots, night);
	return {
		mesh, foam, info,
		// This month's water level of every lake (terrain.js keeps the texture) and how golden the grass is.
		useLevels(tex) {
			uniforms.uLevels.value = tex;
		},
		setGold(v) {
			uniforms.uGrass.value = v;
		},
		// The small parts of the dams near the camera: built the first time one is close.
		update(camera) {
			for (const d of details) {
				const far = Math.hypot(camera.position.x - d.at[0], camera.position.y, camera.position.z - d.at[1]);
				const on = far < DETAIL_DIST;
				if (on && !d.mesh) {
					const b = builder(THREE, { i: d.i });
					d.build(b);
					d.mesh = new THREE.Mesh(b.geometry(), mat);
					d.mesh.castShadow = d.mesh.receiveShadow = true;
					mesh.add(d.mesh);
					return; // at most one a frame
				}
				if (d.mesh) d.mesh.visible = on;
			}
		},
	};
}

// Boxes and tubes placed in a dam's own coordinates: u up the lake, v across, y the ground's height.
function shapes(B, bs) {
	const at = (u, v, y) => {
		const [ x, z ] = bs.toWorld(u, v);
		return [ x, y, z ];
	};
	// A box standing on y0: `len` along the direction [du, dv], `wid` across it, `h` high (close-view units).
	const box = (u, v, y0, dir, len, wid, h, side, top = side, sideMat = 0, topMat = sideMat, above = FAR) => {
		const [ du, dv ] = dir;
		const p = (i, j, k) => at(u + du * i * len / 2 - dv * k * wid / 2, v + dv * i * len / 2 + du * k * wid / 2, y0 + j * h * UP);
		const I = (a, d) => [ a, d, above === FAR ? FAR : above + h - d, 0 ];
		B.quad(p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), top, topMat, I(0, 0), I(0, wid), I(len, wid), I(len, 0));
		for (const k of [ -1, 1 ]) B.quad(p(-1, 0, k), p(1, 0, k), p(1, 1, k), p(-1, 1, k), side, sideMat, I(0, h), I(len, h), I(len, 0), I(0, 0));
		for (const k of [ -1, 1 ]) B.quad(p(k, 0, -1), p(k, 0, 1), p(k, 1, 1), p(k, 1, -1), side, sideMat, I(len, h), I(len + wid, h), I(len + wid, 0), I(len, 0));
	};
	// A round pipe along points [u, v, y], radius r.
	const tube = (pts, r, color, mt = MAT.STEEL, sides = 8) => {
		const rings = pts.map((p, i) => {
			const a = pts[Math.max(0, i - 1)];
			const b = pts[Math.min(pts.length - 1, i + 1)];
			const d = [ b[0] - a[0], b[1] - a[1], (b[2] - a[2]) * CLOSE_V ];
			const l = Math.hypot(...d) || 1;
			const [ tx, ty, tz ] = d.map((k) => k / l);
			// Two directions square to the pipe: one level, one the rest.
			const hl = Math.hypot(tx, ty) || 1;
			const n1 = hl > 1e-3 ? [ -ty / hl, tx / hl, 0 ] : [ 1, 0, 0 ];
			const n2 = [ ty * n1[2] - tz * n1[1], tz * n1[0] - tx * n1[2], tx * n1[1] - ty * n1[0] ];
			return Array.from({ length: sides + 1 }, (_, k) => {
				const c = Math.cos(k / sides * Math.PI * 2) * r;
				const s = Math.sin(k / sides * Math.PI * 2) * r;
				return at(p[0] + n1[0] * c + n2[0] * s, p[1] + n1[1] * c + n2[1] * s, p[2] + (n1[2] * c + n2[2] * s) * UP);
			});
		});
		for (let i = 1; i < rings.length; i++) {
			for (let k = 0; k < sides; k++) {
				const I = (a, d) => [ a * 0.3, d * 0.05, FAR, 0 ];
				B.quad(rings[i - 1][k], rings[i][k], rings[i][k + 1], rings[i - 1][k + 1], color, mt, I(i - 1, k), I(i, k), I(i, k + 1), I(i - 1, k + 1));
			}
		}
	};
	return { at, box, tube };
}

function buildDam({ B, C, bs, basins, surface, quality, spots }) {
	const high = quality === "high";
	const { r, spec, run, pad } = bs;
	const type = structureOf(damTypeOf(r));
	const concrete = isConcrete(type);
	const arch = type === "arch";
	const hw = bs.dam.halfWidth;
	const crest = bs.dam.crest;
	const u0 = bs.dam.u;
	const { bulge } = bs.dam;
	const base = bs.floorAt(run);
	const q = (crest - base) * CLOSE_V; // height over the river, close-view units
	const m = Math.max(0.05, Math.min(0.1, q / 13)); // about 15 m: what small parts are sized by
	const tc = concrete ? (arch ? 0.85 : 1.15) * m : 1.5 * m;
	const { at, box, tube } = shapes(B, bs);
	const h = (u, v) => {
		const [ x, z ] = bs.toWorld(u, v);
		const s = basins.surfaceAt(x, z);
		return s ? s.h : crest - 1;
	};

	// The crest's line in plan: s runs -hw..hw across the valley.
	const axisU = (s) => u0 + bulge * hw * (1 - (s / hw) ** 2);
	const tangent = (s) => {
		const d = -2 * bulge * s / hw;
		const l = Math.hypot(d, 1);
		return [ d / l, 1 / l ];
	};
	const length = (s) => s * (1 + 0.6 * bulge * bulge * (s / hw) ** 2);

	// Overflow bays in the wall itself.
	const overflow = concrete && spec.spill === "crest";
	const sw = overflow ? Math.min(hw * 0.42, Math.max(hw * 0.16, spec.gates * (spec.drum ? 0.17 : 0.085))) : 0;
	const notch = overflow ? (spec.drum ? 1.0 : 1.25) * m : 0;
	const sill = crest - notch * UP;

	// Downstream offset of the plain face at a drop below the crest (close-view units).
	const slope = (run - tc) / Math.max(0.2, q - 0.1 * q);
	const belly = arch ? 0.075 * q : 0;
	const bow = (drop) => belly * Math.sin(Math.PI * Math.min(1, drop / q * 0.92));
	const face = (drop) => {
		if (arch) return tc + (run - tc) * Math.pow(Math.min(1.2, drop / q), 1.25) - bow(drop);
		if (concrete) return tc + slope * Math.max(0, drop - 0.1 * q);
		return 0;
	};
	const bed = Math.min(h(u0 + bulge * hw + 0.25, 0), h(u0 + bulge * hw + 1.2, 0)) - 0.3;
	const deep = (crest - bed) * CLOSE_V;
	const foot = q + 0.12;

	// Section rows: [offset downstream, height, material, lake side], from the lake bed over the crest.
	const rowsAt = (s) => {
		const rows = [];
		if (concrete) {
			const over = overflow && Math.abs(s) < sw;
			const N = high ? 6 : 3;
			for (let k = 0; k < N; k++) {
				const drop = deep * Math.pow(1 - k / N, 1.3) + (over ? notch : 0);
				rows.push([ arch ? -bow(Math.min(q, drop)) : -0.03 * Math.max(0, drop - 0.3 * q), crest - drop * UP, 1 ]);
			}
			const M = high ? 15 : 7;
			if (over) {
				// A rounded overflow lip that runs into the line of the face.
				for (let k = 0; k <= M + 1; k++) {
					const t = Math.pow(k / (M + 1), 1.5);
					const drop = notch + (foot - notch) * t;
					const e = Math.min(1, (drop - notch) / (0.36 * (foot - notch)));
					rows.push([ (face(drop) + 0.012) * Math.sqrt(e * (2 - e)), crest - drop * UP, 0 ]);
				}
			} else {
				rows.push([ 0, crest, 1 ], [ tc, crest, 0 ]);
				for (let k = 1; k <= M; k++) {
					const drop = k === 1 ? 0.1 * q : 0.1 * q + (foot - 0.1 * q) * (k - 1) / (M - 1);
					rows.push([ face(drop), crest - drop * UP, 0 ]);
				}
			}
			return rows;
		}
		const upK = spec.upK ?? (type === "rockfill" ? 1.6 : 2.5);
		const N = high ? 5 : 2;
		for (let k = 0; k < N; k++) {
			const drop = deep * (1 - k / N);
			rows.push([ -tc / 2 - upK * drop, crest - drop * UP, 1 ]);
		}
		rows.push([ -tc / 2, crest, 1 ], [ tc / 2, crest, 0 ]);
		// The downstream slope, with level benches; rough where it is dumped rock.
		const benches = type === "earthfill" ? [ 0.36, 0.7 ] : [ 0.5 ];
		const bw = type === "earthfill" ? 0.085 : 0.06;
		const k0 = (run - tc / 2 - benches.length * bw) / q;
		const M = high ? 9 : 3;
		let off = tc / 2;
		let last = 0;
		for (const b of [ ...benches, 1.1 ]) {
			for (let k = 1; k <= M / (high ? 1 : 1); k++) {
				const f = lerp(last, b, k / M);
				rows.push([ off + (f - last) * q * k0, crest - f * q * UP, 0 ]);
			}
			off += (b - last) * q * k0;
			if (b < 1) {
				off += bw;
				rows.push([ off, crest - b * q * UP, 0 ]);
			}
			last = b;
		}
		return rows;
	};

	// Stations across the valley, a little past both ends so the wall is keyed into the rock.
	const stations = [];
	{
		const n = high ? 54 : 24;
		const end = hw + 0.16;
		for (let i = 0; i <= n; i++) stations.push(-end + 2 * end * i / n);
		if (overflow) {
			// Two stations either side of each edge of the overflow, so the step between them is sharp.
			const keep = stations.filter((s) => Math.abs(Math.abs(s) - sw) > 0.04);
			keep.push(-sw - 1e-4, -sw + 1e-4, sw - 1e-4, sw + 1e-4);
			stations.length = 0;
			stations.push(...keep.sort((a, b) => a - b));
		}
	}
	const cols = stations.map((s) => {
		const rows = rowsAt(s);
		const uc = axisU(s);
		const a = length(s);
		let down = 0;
		const top = rows.findIndex((p) => p[1] === (overflow && Math.abs(s) < sw ? sill : crest));
		return rows.map(([ off, y, lake ], i) => {
			if (i > top + 1) down += Math.hypot(off - rows[i - 1][0], (y - rows[i - 1][1]) * CLOSE_V);
			let yy = y;
			let oo = off;
			if (type === "rockfill" && !lake && i > top + 1) {
				const n = fbm(a * 5 + 3, down * 5, 3) - 0.45;
				yy += n * 0.05 * UP;
				oo += n * 0.03;
			}
			const u = uc - oo;
			const g = lake || i <= top + 1 ? FAR : Math.max(0, (yy - h(u, s)) * CLOSE_V);
			return { p: at(u, s, yy), i: [ a, lake ? (crest - y) * CLOSE_V : down, g, lake ], y, off: oo };
		});
	});
	const crestRow = cols[0].findIndex((c) => c.y === crest);
	const faceMat = concrete ? MAT.CONCRETE : type === "rockfill" ? MAT.ROCKFILL : MAT.EARTH;
	const faceCol = concrete ? C.concrete : type === "rockfill" ? C.rock : C.soil;
	for (let i = 1; i < cols.length; i++) {
		const mid = Math.abs(stations[i] + stations[i - 1]) / 2;
		const over = overflow && mid < sw;
		if (cols[i].length !== cols[i - 1].length) continue; // the step at the overflow's edge: walls below
		for (let k = 1; k < cols[i].length; k++) {
			const [ a, b, c, d ] = [ cols[i - 1][k - 1], cols[i][k - 1], cols[i][k], cols[i - 1][k] ];
			// Skip what lies deep under the ground.
			const lake = a.i[3] && d.i[3];
			const isRoad = !over && k - 1 === crestRow;
			const mt = isRoad ? MAT.ROAD : lake ? (concrete ? MAT.CONCRETE : MAT.RIPRAP) : faceMat;
			const color = isRoad ? C.road : lake ? (concrete ? C.concrete : C.riprap) : over ? C.pale : faceCol;
			B.quad(a.p, b.p, c.p, d.p, color, mt, a.i, b.i, c.i, d.i);
		}
	}

	// The crest's edges: parapet walls, both sides, bridging the overflow with a deck.
	const pw = 0.13 * m;
	const ph = 0.24 * m;
	const edges = concrete ? [ [ 0, 1 ], [ tc, -1 ] ] : [ [ -tc / 2, 1 ], [ tc / 2, -1 ] ];
	const ns = high ? 40 : 16;
	const strip = (off0, off1, y0, y1, color, mt, from = -hw - 0.02, to = hw + 0.02, n = ns) => {
		// A bar with a rectangular section following the crest's line.
		for (let i = 0; i < n; i++) {
			const [ s0, s1 ] = [ lerp(from, to, i / n), lerp(from, to, (i + 1) / n) ];
			const p = (s, off, y) => at(axisU(s) - off, s, y);
			const [ a0, a1 ] = [ length(s0), length(s1) ];
			const hh = (y1 - y0) * CLOSE_V;
			B.quad(p(s0, off0, y1), p(s1, off0, y1), p(s1, off1, y1), p(s0, off1, y1), color, mt, [ a0, 0, FAR, 0 ], [ a1, 0, FAR, 0 ], [ a1, 0.02, FAR, 0 ], [ a0, 0.02, FAR, 0 ]);
			for (const o of [ off0, off1 ]) B.quad(p(s0, o, y0), p(s1, o, y0), p(s1, o, y1), p(s0, o, y1), color, mt, [ a0, hh, FAR, 0 ], [ a1, hh, FAR, 0 ], [ a1, 0, FAR, 0 ], [ a0, 0, FAR, 0 ]);
		}
	};
	if (concrete) for (const [ off, dir ] of edges) strip(off, off + dir * pw, crest, crest + ph * UP, C.pale, 0);

	const lights = [];
	if (overflow) buildOverflow();
	function buildOverflow() {
		const n = spec.gates;
		const deckH = 0.22 * m;
		// Road deck over the bays, on piers.
		strip(-0.01, tc + 0.01, crest - deckH * UP, crest, C.road, MAT.ROAD, -sw, sw, high ? 12 : 4);
		const pier = Math.min(0.24 * m, sw * 2 / n * 0.2);
		const bay = (2 * sw - pier) / n;
		for (let k = 0; k <= n; k++) {
			const s = -sw + pier / 2 + k * bay;
			const u = axisU(s);
			// Upstream nose to the gate's pivot, standing on the overflow lip.
			box(u - tc * 0.42, s, sill - 0.35 * m * UP, [ 1, 0 ], tc * 1.25, pier, notch + 0.33 * m, C.pale, C.pale, 0, 0);
			if (high) box(u - tc * 1.12, s, sill - 0.9 * m * UP, [ 1, 0 ], tc * 0.6, pier * 0.9, notch * 0.95 + 0.5 * m, C.concrete, C.concrete, 0, 0);
		}
		for (let k = 0; k < n; k++) {
			const s = -sw + pier / 2 + (k + 0.5) * bay;
			const wide = bay - pier;
			const u = axisU(s);
			// Radial gate: a curved steel skin; a drum gate is a lower, fuller curve.
			const R = high ? 5 : 2;
			const gh = spec.drum ? notch * 0.55 : notch * 0.82;
			for (let i = 0; i < R; i++) {
				const arc = (t) => [ u - tc * (0.3 - 0.22 * Math.sin(Math.PI * (0.15 + 0.7 * t))) , sill + gh * UP * t ];
				const [ ua, ya ] = arc(i / R);
				const [ ub, yb ] = arc((i + 1) / R);
				B.quad(at(ua, s - wide / 2, ya), at(ua, s + wide / 2, ya), at(ub, s + wide / 2, yb), at(ub, s - wide / 2, yb), C.gate, MAT.STEEL, [ s, 0.1, FAR, 0 ], [ s + wide, 0.1, FAR, 0 ], [ s + wide, 0, FAR, 0 ], [ s, 0, FAR, 0 ]);
			}
		}
		// Training walls down both sides of the overflow, and on past the foot along the stilling basin.
		const thick = 0.24 * m;
		const tall = 0.42 * m;
		for (const side of [ -1, 1 ]) {
			const M = high ? 16 : 7;
			const s = side * (sw + thick / 2);
			const u = axisU(s);
			const row = (k) => {
				const drop = 0.25 * m + (foot - 0.25 * m) * k / M;
				const f = face(drop);
				return [ f - 0.1, f + tall, crest - drop * UP, drop ];
			};
			for (let k = 0; k < M; k++) {
				const [ a, b ] = [ row(k), row(k + 1) ];
				for (const o of [ -thick / 2, thick / 2 ]) {
					B.quad(at(u - a[0], s + o, a[2]), at(u - a[1], s + o, a[2]), at(u - b[1], s + o, b[2]), at(u - b[0], s + o, b[2]), C.concrete, 0,
						[ a[0], a[3], FAR, 0 ], [ a[1], a[3], FAR, 0 ], [ b[1], b[3], FAR, 0 ], [ b[0], b[3], FAR, 0 ]);
				}
				B.quad(at(u - a[1], s - thick / 2, a[2]), at(u - a[1], s + thick / 2, a[2]), at(u - b[1], s + thick / 2, b[2]), at(u - b[1], s - thick / 2, b[2]), C.pale, 0,
					[ s, a[3], FAR, 0 ], [ s + thick, a[3], FAR, 0 ], [ s + thick, b[3], FAR, 0 ], [ s, b[3], FAR, 0 ]);
			}
			box(u - run - 0.3, s, base - 0.3, [ 1, 0 ], 0.72, thick, 0.3 * UP * CLOSE_V * CLOSE_V + 1.1 * m, C.old, C.pale, 0, 0);
		}
	}

	// ---- Where the river leaves, unchanged for outflow.js: the foot of the face as it shows. ----
	const muAxis = axisU(0);
	const TOE_MARGIN = quality === "low" ? 0.3 : 0.05;
	const mids = cols[stations.reduce((b, s, i) => (Math.abs(s) < Math.abs(stations[b]) ? i : b), 0)];
	const toe = (() => {
		const lo = mids.length - 1;
		for (let k = 1; k < mids.length; k++) {
			const [ a, b ] = [ mids[k - 1], mids[k] ];
			if (a.i[3] || b.i[3] || k <= crestRow + 1) continue;
			for (let t = 0; t <= 1; t += 0.05) {
				const off = lerp(a.off, b.off, t);
				const [ x, z ] = bs.toWorld(muAxis - off, 0);
				const g = surface ? surface(x, z) : h(muAxis - off, 0);
				if (off > tc * 1.05 && lerp(a.y, b.y, t) <= g + TOE_MARGIN) return off;
			}
		}
		return mids[lo].off;
	})();
	const TOE_OUT = 0.04;
	const groundAt = (u, v) => Math.min(h(u + 0.05, v), h(u, v), h(u - 0.1, v));
	const point = (u, v, dy = 0) => {
		const [ x, z ] = bs.toWorld(u, v);
		return [ x, groundAt(u, v) + dy, z ];
	};
	const toePoint = point(muAxis - toe - TOE_OUT, 0, 0.05);
	const faceBase = point(muAxis - toe, 0);
	// (the river's width: it must fit the canyon's floor)
	const scale = Math.min(0.72, Math.max(0.6, hw / 4));

	// ---- Powerhouse on its levelled bank. ----
	const units = Math.max(2, spec.penstocks || (concrete ? 3 : 2));
	const ph0 = { len: Math.min(pad.d1 - pad.d0 - 0.16, 0.2 + units * 0.15), wid: 0.2, h: Math.max(0.15, 2.1 * m) };
	const phD = pad.d0 + 0.1 + ph0.len / 2;
	const phU = u0 - phD;
	const phV = pad.v(phD) - pad.side * (pad.w / 2 - ph0.wid / 2 - 0.02);
	const phY = pad.y;
	const phTop = phY + ph0.h * UP;
	if (!spec.under) {
		const { len, wid } = ph0;
		const L = [ 1, 0 ];
		// Substructure down into the river, with the dark mouths of the draft tubes.
		box(phU, phV - pad.side * 0.015, base - 0.5, L, len + 0.03, wid + 0.05, (phY - base + 0.5) * CLOSE_V + 0.006, C.old, C.concrete, 0, 0, 0);
		for (let k = 0; k < units; k++) {
			const u = phU + (k - (units - 1) / 2) * len / units;
			box(u, phV - pad.side * (wid / 2 + 0.04), base + 0.02, L, len / units * 0.55, 0.012, Math.max(0.02, (phY - base) * CLOSE_V * 0.62), C.dark, C.old, MAT.STEEL, 0);
		}
		// Generator hall: a plain concrete box in tall bays, glass between them, cornice and flat roof.
		box(phU, phV, phY, L, len, wid, ph0.h, C.house, C.roof, 0, MAT.STEEL);
		const bays = units * 2 + 1;
		for (const side of [ -1, 1 ]) {
			for (let k = 0; k < bays; k++) {
				const u = phU + (k + 0.5 - bays / 2) * len / bays;
				box(u, phV + side * wid / 2, phY + ph0.h * 0.28 * UP, L, len / bays * 0.62, 0.006, ph0.h * 0.5, C.window, C.window, MAT.WINDOW, MAT.WINDOW);
			}
		}
		box(phU + len / 2, phV, phY + ph0.h * 0.28 * UP, [ 0, 1 ], wid * 0.6, 0.006, ph0.h * 0.5, C.window, C.window, MAT.WINDOW);
		box(phU - len / 2, phV, phY, [ 0, 1 ], wid * 0.4, 0.008, ph0.h * 0.6, C.steel, C.steel, MAT.STEEL);
		for (const side of [ -1, 1 ]) box(phU, phV + side * wid / 2, phTop, L, len + 0.02, 0.014, 0.014, C.pale, C.pale, 0);
		for (const side of [ -1, 1 ]) box(phU + side * len / 2, phV, phTop, [ 0, 1 ], wid + 0.014, 0.014, 0.014, C.pale, C.pale, 0);
		// Lower service bay behind, toward the hill.
		box(phU + len * 0.18, phV + pad.side * (wid / 2 + 0.035), phY, L, len * 0.5, 0.07, ph0.h * 0.55, C.house, C.roof, 0, MAT.STEEL);
	}

	// ---- Spillway. ----
	let spillTop = null;
	let spillBottom = toePoint;
	let chute = null;
	let chuteWidth = 0;
	let chuteClear = null;
	const S = bs.spill;
	if (S) {
		const w = S.width;
		const pts = S.pts.slice(S.head);
		const dirAt = (i) => {
			const a = pts[Math.max(0, i - 1)];
			const b = pts[Math.min(pts.length - 1, i + 1)];
			const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
			return [ (b[0] - a[0]) / l, (b[1] - a[1]) / l ];
		};
		const wall = 0.6 * m;
		const thick = 0.02;
		let run2 = 0;
		const rows = pts.map(([ u, v, y ], i) => {
			const [ du, dv ] = dirAt(i);
			if (i) run2 += Math.hypot(u - pts[i - 1][0], v - pts[i - 1][1], (y - pts[i - 1][2]) * CLOSE_V);
			// The last stretch turns up into the flip bucket.
			const flip = Math.max(0, (i - (pts.length - 3)) / 2);
			const yy = y + flip * flip * 0.05 * UP;
			const P = (k, dy) => at(u - dv * k, v + du * k, yy + dy * UP);
			return { P, run: run2, y: yy, u, v };
		});
		for (let i = 1; i < rows.length; i++) {
			const [ a, b ] = [ rows[i - 1], rows[i] ];
			const I = (x, d, g = FAR) => [ x, d, g, 0 ];
			B.quad(a.P(-w, 0), a.P(w, 0), b.P(w, 0), b.P(-w, 0), C.chute, 0, I(0, a.run), I(2 * w, a.run), I(2 * w, b.run), I(0, b.run));
			for (const k of [ -1, 1 ]) {
				const [ in_, out ] = [ k * w, k * (w + thick) ];
				B.quad(a.P(in_, 0), b.P(in_, 0), b.P(in_, wall), a.P(in_, wall), C.concrete, 0, I(a.run, wall), I(b.run, wall), I(b.run, 0), I(a.run, 0));
				B.quad(a.P(in_, wall), b.P(in_, wall), b.P(out, wall), a.P(out, wall), C.pale, 0, I(a.run, 0), I(b.run, 0), I(b.run, thick), I(a.run, thick));
				B.quad(a.P(out, wall), b.P(out, wall), b.P(out, -0.3), a.P(out, -0.3), C.concrete, 0, I(a.run, 0), I(b.run, 0), I(b.run, 0.4, 0.05), I(a.run, 0.4, 0.05));
			}
		}
		// Foot: the bucket's end wall, with teeth that break up the jet.
		const e = rows[rows.length - 1];
		const de = dirAt(pts.length - 1);
		B.quad(e.P(-w - thick, 0), e.P(w + thick, 0), e.P(w + thick, -0.35), e.P(-w - thick, -0.35), C.old, 0, [ 0, 0, 0.2, 0 ], [ 2 * w, 0, 0.2, 0 ], [ 2 * w, 0.35, 0, 0 ], [ 0, 0.35, 0, 0 ]);
		for (let k = 0; k < 4; k++) {
			const o = (k - 1.5) * w * 0.52;
			box(e.u - de[0] * 0.05 - de[1] * o, e.v - de[1] * 0.05 + de[0] * o, e.y, de, 0.07, w * 0.26, 0.04, C.concrete, C.pale, 0);
		}
		// Headworks at the lake end: piers, radial gates between them, a road deck and hoist houses.
		const dh = dirAt(0);
		const acr = [ -dh[1], dh[0] ];
		const [ hu, hv, hy ] = pts[0];
		const n = spec.gates;
		const topY = crest + 0.05;
		const tall = Math.max(0.1, (topY - hy) * CLOSE_V);
		const pierW = Math.min(0.03, w * 2 / n * 0.24);
		for (let k = 0; k <= n; k++) {
			const o = lerp(-w - 0.005, w + 0.005, k / n);
			box(hu + acr[0] * o - dh[0] * 0.04, hv + acr[1] * o - dh[1] * 0.04, hy - 0.4, dh, 0.26, k % n ? pierW : 0.045, tall + 0.4 * CLOSE_V, C.concrete, C.pale, 0, 0);
		}
		for (let k = 0; k < n; k++) {
			const o = lerp(-w, w, (k + 0.5) / n);
			box(hu + acr[0] * o - dh[0] * 0.02, hv + acr[1] * o - dh[1] * 0.02, hy, acr, w * 2 / n - pierW, 0.02, tall * 0.62, C.gate, C.gate, MAT.STEEL);
		}
		box(hu - dh[0] * 0.09, hv - dh[1] * 0.09, topY, acr, 2 * w + 0.1, 0.1, 0.016, C.pale, C.road, 0, MAT.ROAD);
		box(hu + dh[0] * 0.03, hv + dh[1] * 0.03, topY + 0.02, acr, 2 * w + 0.04, 0.035, 0.05, C.house, C.roof, 0, MAT.STEEL);
		// Wing walls reaching out into the approach channel, tied to the rock.
		for (const k of [ -1, 1 ]) box(hu + acr[0] * k * (w + 0.05) - dh[0] * 0.3, hv + acr[1] * k * (w + 0.05) - dh[1] * 0.3, hy - 0.5, dh, 0.42, 0.04, tall + 0.5 * CLOSE_V, C.concrete, C.pale, 0, 0);
		chute = rows.map((p) => {
			const [ x, z ] = bs.toWorld(p.u, p.v);
			return [ x, p.y + 0.05, z ];
		});
		// The jet off the bucket lands in the river: its line goes on to the middle of the water, so
		// no bare strip shows between the two when the chute is dry.
		{
			const a = rows[rows.length - 1];
			const d1 = u0 - a.u + 0.45;
			const vr = bs.midAt(d1);
			// (on the surveyed land the water may run on down a gully of its own)
			for (const [ u, v, y ] of S.tail ?? []) chute.push([ ...at(u, v, y) ]);
			for (let k = 1; k <= (S.tail ? 0 : 4); k++) {
				const t = k / 4;
				const [ x, z ] = bs.toWorld(lerp(a.u, u0 - d1, t), lerp(a.v, vr, t));
				chute.push([ x, lerp(a.y, bs.floorAt(d1) + 0.13, t * t) + 0.05, z ]);
			}
		}
		chuteWidth = w * 0.94;
		// The least the floor stands above the ground, over its whole width.
		chuteClear = Infinity;
		rows.forEach((p, i) => {
			const [ du, dv ] = dirAt(i);
			for (const k of [ -1, -0.5, 0, 0.5, 1 ]) chuteClear = Math.min(chuteClear, p.y - h(p.u - dv * w * k, p.v + du * w * k));
		});
		spillTop = chute[0];
		spillBottom = chute[rows.length - 1];
	} else if (spec.spill === "glory") {
		// Morning glory: a round concrete lip at the full-lake level, a shaft, and a portal at the foot.
		const real = spec.glory;
		const gr = real ? real.r * 0.008 : Math.max(0.13, Math.min(0.2, 0.09 * hw));
		const side = real ? Math.sign(real.at[1]) : -pad.side;
		const gu = real ? u0 + real.at[0] * 0.008 : muAxis + (concrete ? 0.55 : 1.1) + gr;
		const gv = real ? real.at[1] * 0.008 : side * hw * 0.34;
		const n = high ? 28 : 14;
		const rings = [ [ gr * 1.02, -0.16 ], [ gr * 1.12, -0.03 ], [ gr * 1.06, 0.004 ], [ gr * 0.9, -0.004 ], [ gr * 0.68, -0.06 ], [ gr * 0.55, -0.16 ], [ gr * 0.5, -0.4 ] ];
		const P = (k, a) => at(gu + Math.cos(a) * rings[k][0], gv + Math.sin(a) * rings[k][0], bs.P + rings[k][1] * UP);
		for (let k = 1; k < rings.length; k++) {
			for (let i = 0; i < n; i++) {
				const [ a, b ] = [ i / n * Math.PI * 2, (i + 1) / n * Math.PI * 2 ];
				B.quad(P(k - 1, a), P(k - 1, b), P(k, b), P(k, a), k > 4 ? C.dark : C.pale, k > 5 ? MAT.STEEL : 0, [ a * gr, k * 0.05, FAR, 0 ], [ b * gr, k * 0.05, FAR, 0 ], [ b * gr, k * 0.05 + 0.05, FAR, 0 ], [ a * gr, k * 0.05 + 0.05, FAR, 0 ]);
			}
		}
		const bedY = Math.min(h(gu, gv), bs.P - 1) - 0.3;
		tube([ [ gu, gv, bedY ], [ gu + 1e-3, gv, bs.P - 0.13 * UP ] ], gr * 0.62, C.concrete, 0, high ? 16 : 8);
		spots.push({ id: r.id, kind: "spill", shape: "glory", at: at(gu, gv, bs.P + 0.012), r: gr });
		// The tunnel's portal beside the river, its jet dropping into the pool.
		const pd = run + 0.35;
		const pv = bs.midAt(pd) + side * (bs.floorHalf + 0.12);
		const py = bs.floorAt(pd) + 0.12;
		const inward = [ -0.35, side * 0.94 ];
		box(u0 - pd - inward[0] * 0.12, pv + inward[1] * 0.12, py - 0.4, inward, 0.3, 0.2, 0.13 + 0.4 * CLOSE_V, C.concrete, C.pale, 0, 0, 0.02);
		box(u0 - pd + inward[0] * 0.035, pv - inward[1] * 0.035, py, inward, 0.02, 0.11, 0.085, C.dark, C.dark, MAT.STEEL);
		spillTop = at(u0 - pd, pv - side * 0.06, py + 0.12);
		spillBottom = at(u0 - pd - 0.18, bs.midAt(pd) + side * 0.2, bs.floorAt(pd) + 0.14);
		spots.push({ id: r.id, kind: "spill", shape: "jet", a: spillTop, b: spillBottom, width: 0.2 });
	} else if (overflow) {
		// White water over the wall itself, bay by bay, following the overflow's own curve.
		const at0 = stations.findIndex((s) => s > -sw && s < sw);
		const inner = stations.map((s, i) => i).filter((i) => Math.abs(stations[i]) < sw && i >= at0);
		const lip = cols[inner[0]].findIndex((c) => c.y === sill);
		spots.push({ id: r.id, kind: "spill", shape: "sheet", gates: spec.gates, cols: inner.map((i) => ({ s: stations[i] / sw, rows: cols[i].slice(lip) })) });
		spillTop = at(axisU(0) - tc, 0, sill);
	}

	// Long low overflow walls beside the dam, where the survey shows them (Oroville's emergency spillway, Don
	// Pedro's ungated one): a concrete lip with a sloping face, footed in the ground.
	for (const w of bs.weirs ?? []) {
		for (let i = 1; i < w.pts.length; i++) {
			const [ a, b ] = [ w.pts[i - 1], w.pts[i] ];
			const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
			const n = Math.max(1, Math.round(l / 0.4));
			for (let k = 0; k < n; k++) {
				const [ u, v ] = [ lerp(a[0], b[0], (k + 0.5) / n), lerp(a[1], b[1], (k + 0.5) / n) ];
				const dir = [ (b[0] - a[0]) / l, (b[1] - a[1]) / l ];
				box(u, v, w.top - 0.35, dir, l / n + 0.002, 0.05, 0.35 * CLOSE_V, C.concrete, C.pale, 0, 0);
			}
		}
	}

	// ---- Intake tower in the lake with its footbridge (embankments), or on the wall's lake face. ----
	if (!concrete) {
		const tv = pad.side * hw * 0.42;
		const tu = axisU(tv) + tc / 2 + (type === "rockfill" ? 0.75 : 1.15) * Math.min(1, q);
		const y0 = Math.min(h(tu, tv), crest - 1) - 0.3;
		const top = crest + 0.05;
		const tw = 1.15 * m;
		box(tu, tv, y0, [ 1, 0 ], tw, tw, (top - y0) * CLOSE_V, C.concrete, C.pale, 0, 0);
		box(tu, tv, top, [ 1, 0 ], tw * 1.25, tw * 1.25, 0.012, C.pale, C.pale, 0, 0);
		box(tu, tv, top + 0.03, [ 1, 0 ], tw * 0.8, tw * 0.8, 0.8 * m, C.house, C.roof, 0, MAT.STEEL);
		const reach = tu - axisU(tv) - tc / 2;
		box(axisU(tv) + tc / 2 + reach / 2, tv, crest - 0.02 * UP, [ 1, 0 ], reach, 0.35 * m, 0.02, C.steel, C.road, MAT.STEEL, MAT.ROAD);
		for (const f of [ 0.33, 0.66 ]) box(axisU(tv) + tc / 2 + reach * f, tv, crest - 1.3 * f * reach * UP, [ 1, 0 ], 0.2 * m, 0.25 * m, 1.3 * f * reach - 0.02, C.concrete, C.concrete, 0);
	} else {
		// Trash racks and gate slots on the lake face, over the penstock intakes.
		const n = Math.max(1, spec.penstocks);
		for (let k = 0; k < n; k++) {
			const s = pad.side * (sw + 0.24 + k * 1.7 * m);
			if (Math.abs(s) > hw * 0.8) break;
			box(axisU(s) + 0.3 * m, s, crest - Math.min(deep * 0.8, q * 0.9) * UP, tangent(s), 1.1 * m, 0.6 * m, Math.min(deep * 0.8, q * 0.9) + 0.02, C.old, C.pale, 0, 0);
		}
		// Lift towers on the crest either side of the overflow.
		const count = spec.towers || (spec.small ? 0 : 1);
		for (let k = 0; k < count; k++) {
			const s = (k ? -1 : 1) * pad.side * (sw + 0.16 + 0.5 * m);
			const [ tx, ty ] = tangent(s);
			const u = axisU(s) - tc * 0.42;
			box(u, s, crest, [ tx, ty ], 0.95 * m, 0.75 * m, 1.35 * m, C.pale, C.roof, 0, 0);
			box(u, s, crest + 1.35 * m * UP, [ tx, ty ], 1.08 * m, 0.88 * m, 0.1 * m, C.pale, C.pale, 0, 0);
			box(u - 0.38 * m, s, crest + 0.35 * m * UP, [ tx, ty ], 0.25 * m, 0.03 * m, 0.7 * m, C.window, C.window, MAT.WINDOW);
		}
	}

	// ---- Penstocks down the face to the powerhouse (Shasta's five are its signature). ----
	if (concrete && spec.penstocks) {
		const n = spec.penstocks;
		const pr = 0.24 * m;
		for (let k = 0; k < n; k++) {
			const s0 = pad.side * (sw + 0.3 + k * Math.min(3.2 * pr, (hw * 0.62 - sw - 0.3) / n));
			const uEnd = phU + ph0.len / 2 - (k + 0.5) * ph0.len / n;
			const vEnd = phV + pad.side * (ph0.wid / 2 + 0.06);
			const pts = [];
			const start = arch ? 0.5 : 0.42;
			for (let j = 0; j <= 8; j++) {
				const t = j / 8;
				const drop = q * (start + (0.88 - start) * t);
				pts.push([ axisU(s0) - face(drop) - pr * 0.75, s0, crest - drop * UP ]);
			}
			// Off the foot of the wall, over the rock behind the yard, into the building's back.
			const a = pts[pts.length - 1];
			for (let j = 1; j <= 7; j++) {
				const t = j / 7;
				const u = lerp(a[0], uEnd, t);
				const v = lerp(a[1], vEnd, t * t * (3 - 2 * t));
				pts.push([ u, v, Math.max(h(u, v) + pr * 1.3 * UP, lerp(a[2], phY + 0.25 * ph0.h * UP, t)) ]);
			}
			pts.push([ uEnd, phV, phY + 0.2 * ph0.h * UP ]);
			tube(pts, pr, C.pipe, MAT.STEEL, high ? 10 : 6);
		}
	}

	// Lamps along the crest and the powerhouse, for the night view (drawn by outflow.js).
	const lampAt = [];
	const nl = high ? Math.max(6, Math.round(hw * 3.2)) : 2;
	for (let k = 0; k < nl; k++) {
		const s = lerp(-hw * 0.97, hw * 0.97, nl > 1 ? k / (nl - 1) : 0.5);
		lampAt.push(s);
		lights.push(at(axisU(s) - (concrete ? tc * 0.9 : tc * 0.45), s, crest + 0.9 * m * UP));
	}
	lights.push(at(phU, phV - pad.side * (ph0.wid / 2 + 0.02), phY + ph0.h * 0.8 * UP), at(phU - ph0.len / 2 - 0.05, phV + pad.side * 0.1, phY + 0.5 * m * UP));

	// ---- Small parts, for close views on High quality. ----
	const detail = (D) => {
		const { box: dbox, tube: dtube, at: dat } = shapes(D, bs);
		const lane = concrete ? [ 0.12 * tc, 0.88 * tc ] : [ -tc * 0.46, tc * 0.46 ];
		// Lamp posts with an arm over the road, and rail posts between them.
		for (const s of lampAt) {
			const u = axisU(s) - lane[1];
			dbox(u, s, crest, [ 1, 0 ], 0.006, 0.006, 0.9 * m, C.steel, C.steel, MAT.STEEL);
			dbox(u + 0.2 * m, s, crest + 0.9 * m * UP, [ 1, 0 ], 0.45 * m, 0.006, 0.004, C.steel, C.steel, MAT.STEEL);
			dbox(u + 0.42 * m, s, crest + 0.87 * m * UP, [ 1, 0 ], 0.018, 0.009, 0.004, C.white, C.white, MAT.STEEL);
		}
		const n = Math.round(hw * 34);
		for (const off of concrete ? [] : lane) {
			// Embankment roads have steel guard rails instead of parapets.
			for (let k = 0; k < n; k++) {
				const [ s0, s1 ] = [ lerp(-hw, hw, k / n), lerp(-hw, hw, (k + 1) / n) ];
				const sm = (s0 + s1) / 2;
				dbox(axisU(sm) - off, sm, crest + 0.012 * UP, tangent(sm), (s1 - s0) * 1.02, 0.003, 0.007, C.rail, C.rail, MAT.STEEL);
				if (k % 2 === 0) dbox(axisU(s0) - off, s0, crest, tangent(s0), 0.004, 0.004, 0.019, C.steel, C.steel, MAT.STEEL);
			}
		}
		// Centre line, and a few vehicles.
		const nd = Math.round(hw * 14);
		for (let k = 0; k < nd; k++) {
			const s = lerp(-hw, hw, (k + 0.5) / nd);
			dbox(axisU(s) - (lane[0] + lane[1]) / 2, s, crest + 0.0012 * UP, tangent(s), 0.05, 0.003, 0.0004, C.orange, C.orange, MAT.ROAD);
		}
		const seed = r.id.charCodeAt(0) * 7 + r.id.charCodeAt(2);
		for (let k = 0; k < 4; k++) {
			const s = lerp(-hw * 0.8, hw * 0.8, hash2(seed, k));
			const off = lerp(lane[0], lane[1], k % 2 ? 0.3 : 0.7);
			const c = [ C.car1, C.car2, C.car3, C.white ][k];
			dbox(axisU(s) - off, s, crest + 0.003 * UP, tangent(s), 0.032, 0.014, 0.008, c, c, MAT.STEEL);
			dbox(axisU(s) - off, s, crest + 0.011 * UP, tangent(s), 0.018, 0.012, 0.006, C.window, c, MAT.STEEL);
		}
		// A haul road down the embankment, leg by leg between the benches, cut a little into the slope.
		if (!concrete) {
			const faceAt = (f) => {
				const y = crest - f * q * UP;
				for (let k = crestRow + 2; k < mids.length; k++) {
					if (mids[k].y <= y) {
						const t = (mids[k - 1].y - y) / Math.max(1e-6, mids[k - 1].y - mids[k].y);
						return lerp(mids[k - 1].off, mids[k].off, t);
					}
				}
				return mids[mids.length - 1].off;
			};
			// How far out the face still shows at a depth: the valley narrows going down.
			const half = (f) => bs.floorHalf + (hw - bs.floorHalf) * (1 - f) * 0.86;
			const stops = [ [ 0, 0.96 ], [ 0.36, -0.9 ], [ 0.7, 0.86 ], [ 0.97, -0.7 ] ].map(([ f, k ]) => [ f, k * pad.side * half(f) ]);
			const w = 0.03;
			let prev = null;
			for (let k = 1; k < stops.length; k++) {
				const n = 26;
				for (let i = k > 1 ? 1 : 0; i <= n; i++) {
					const t = i / n;
					const f = lerp(stops[k - 1][0], stops[k][0], t);
					const s = lerp(stops[k - 1][1], stops[k][1], t);
					const edge = (df, up) => dat(axisU(s) - faceAt(Math.max(0, f + df / q)) - 0.004, s, crest - (Math.max(0, f + df / q) * q - up) * UP);
					const row = [ edge(-w * 0.85, 0.01), edge(-w * 0.35, 0.008), edge(w * 0.5, 0.013), edge(w * 0.9, 0.002) ];
					const a = Math.abs(s - stops[0][1]);
					if (prev) {
						for (let j = 0; j < 3; j++) D.quad(prev.row[j], row[j], row[j + 1], prev.row[j + 1], j === 1 ? C.track : C.rock, j === 1 ? MAT.ROAD : MAT.ROCKFILL, [ prev.a, j * w, FAR, 0 ], [ a, j * w, FAR, 0 ], [ a, j * w + w, FAR, 0 ], [ prev.a, j * w + w, FAR, 0 ]);
					}
					prev = { row, a };
				}
			}
		}
		// Walkway rail on top of the parapets and gate hoists on the deck.
		if (concrete) {
			const k2 = Math.round(hw * 22);
			for (let k = 0; k < k2; k++) {
				const s = lerp(-hw, hw, k / k2);
				dbox(axisU(s) - tc + pw / 2, s, crest + ph * UP, tangent(s), 0.004, 0.004, 0.012, C.steel, C.steel, MAT.STEEL);
				const sm = lerp(-hw, hw, (k + 0.5) / k2);
				dbox(axisU(sm) - tc + pw / 2, sm, crest + (ph + 0.011) * UP, tangent(sm), 2 * hw / k2 * 1.03, 0.003, 0.002, C.steel, C.steel, MAT.STEEL);
			}
		}
		if (overflow) {
			for (let k = 0; k < spec.gates; k++) {
				const s = lerp(-sw, sw, (k + 0.5) / spec.gates);
				dbox(axisU(s) - tc * 0.16, s, crest, tangent(s), 0.5 * m, 0.3 * m, 0.32 * m, C.steel, C.house, MAT.STEEL, MAT.STEEL);
			}
			// Travelling crane over the bays.
			const s = -sw * 0.4;
			for (const o of [ 0.14 * tc, 0.86 * tc ]) for (const e of [ -0.4, 0.4 ]) dbox(axisU(s) - o, s + e * m, crest, [ 1, 0 ], 0.1 * m, 0.1 * m, 0.95 * m, C.orange, C.orange, MAT.STEEL);
			dbox(axisU(s) - tc / 2, s, crest + 0.95 * m * UP, [ 1, 0 ], tc * 0.95, 1.05 * m, 0.16 * m, C.orange, C.steel, MAT.STEEL);
			dbox(axisU(s) - tc / 2, s, crest + 1.11 * m * UP, [ 1, 0 ], tc * 0.4, 0.5 * m, 0.22 * m, C.house, C.roof, MAT.STEEL);
		}
		// Log boom: a slack string of floats across the lake side of the spillway or intake.
		{
			const mid = S ? S.side * (hw - 0.1) : 0;
			const half = S ? 0.75 : Math.min(hw * 0.75, sw + 0.7);
			const nb = Math.round(half * 34);
			for (let k = 0; k <= nb; k++) {
				const t = k / nb * 2 - 1;
				const v = mid + t * half;
				const u = u0 + bulge * hw + (S ? 1.45 : 0.55) + 0.5 * (1 - t * t);
				if (h(u, v) > bs.P - 0.1) continue;
				dbox(u, v, -0.004 * UP, [ 2 * t * 0.5 / half, 1 ].map((x, _, a) => x / Math.hypot(...a)), 0.034, 0.011, 0.012, k % 6 ? C.orange : C.white, k % 6 ? C.orange : C.white, MAT.FLOAT);
			}
		}
		// Yard behind the powerhouse: transformers in a row, take-off frames and a fence.
		if (!spec.under) {
			const yv = phV + pad.side * (ph0.wid / 2 + 0.13);
			for (let k = 0; k < units; k++) {
				const u = phU - ph0.len / 2 + (k + 0.5) * ph0.len / units * 0.9 + 0.02;
				dbox(u, yv, phY, [ 1, 0 ], 0.055, 0.04, 0.04, C.steel, C.steel, MAT.STEEL);
				dbox(u, yv + 0.027 * pad.side, phY, [ 1, 0 ], 0.05, 0.01, 0.032, C.pipe, C.pipe, MAT.STEEL);
				for (const e of [ -1, 0, 1 ]) dbox(u + e * 0.015, yv, phY + 0.04 * UP, [ 1, 0 ], 0.004, 0.004, 0.02, C.white, C.white, MAT.STEEL);
			}
			const su = u0 - pad.d1 + 0.02;
			for (let k = 0; k < 3; k++) {
				const u = su - 0.16 * k + 0.1;
				const v0 = pad.v(pad.d1) - 0.13;
				for (const e of [ 0, 0.26 ]) {
					for (const f of [ -0.012, 0.012 ]) dtube([ [ u + f * 2, v0 + e, Math.max(h(u, v0 + e), phY - 0.4) - 0.05 ], [ u, v0 + e, phY + 0.17 * UP ] ], 0.0035, C.rail, MAT.STEEL, 4);
				}
				dbox(u, v0 + 0.13, phY + 0.165 * UP, [ 0, 1 ], 0.28, 0.008, 0.008, C.rail, C.rail, MAT.STEEL);
				for (const e of [ 0.05, 0.13, 0.21 ]) dbox(u, v0 + e, phY + 0.145 * UP, [ 1, 0 ], 0.004, 0.004, 0.02, C.white, C.white, MAT.STEEL);
			}
			// Roof vents and a hatch crane.
			for (let k = 0; k < units; k++) dbox(phU + (k - (units - 1) / 2) * ph0.len / units, phV, phTop + 0.002, [ 1, 0 ], 0.035, 0.05, 0.014, C.pale, C.roof, 0, MAT.STEEL);
		}
		// Access road along the river bank to the powerhouse, with a guard rail on the river side.
		{
			const road = [];
			// (Cache Creek comes in from the side a little below Indian Valley's.)
			const end = r.id === "INV" ? 2.6 : bs.canyon * 0.6;
			for (let d = pad.d1 - 0.05; d < end; d += 0.09) {
				const v = bs.midAt(d) + pad.side * (bs.floorHalf + 0.3 + 0.12 * Math.sin(d * 1.7));
				road.push([ u0 - d, v ]);
			}
			const w = 0.042;
			const y = road.map(([ u, v ]) => Math.max(h(u, v), h(u, v + w), h(u, v - w)) + 0.02);
			// It ends where the canyon drops away, rather than hang down the rock like a wall.
			const edge = y.findIndex((v, i) => i > 4 && v - (y[i + 4] ?? v) > ROAD_DROP);
			if (edge > 0) road.length = y.length = edge;
			for (let k = 0; k < 3; k++) y.forEach((v, i) => (y[i] = i && i < y.length - 1 ? Math.max(v, (y[i - 1] + y[i + 1]) / 2) : v));
			for (let i = 1; i < road.length; i++) {
				const [ a, b ] = [ road[i - 1], road[i] ];
				const I = (k, x) => [ k * 0.09, x, 0.06, 0 ];
				D.quad(dat(a[0], a[1] - w, y[i - 1]), dat(a[0], a[1] + w, y[i - 1]), dat(b[0], b[1] + w, y[i]), dat(b[0], b[1] - w, y[i]), C.gravel, MAT.ROAD, I(i - 1, 0), I(i - 1, w), I(i, w), I(i, 0));
				for (const e of [ -w, w ]) D.quad(dat(a[0], a[1] + e, y[i - 1]), dat(b[0], b[1] + e, y[i]), dat(b[0], b[1] + e * 1.7, y[i] - 0.25), dat(a[0], a[1] + e * 1.7, y[i - 1] - 0.25), C.soil, MAT.ROCKFILL, I(i - 1, 0), I(i, 0), I(i, w), I(i - 1, w));
			}
		}
	};

	return {
		detail,
		info: {
			type, crest, toePoint, sheetHalf: chute || !overflow ? 0 : sw, center: bs.toWorld(muAxis, 0), height: crest - base, scale, concrete,
			// The powerhouse at the toe (wildlife keeps clear of it).
			powerhouse: [ ...at(phU, phV, phY), ph0.wid + 0.3, ph0.h * UP, ph0.len + 0.3 ],
			toeU: muAxis - toe - TOE_OUT, faceBase, spillTop, spillBottom, halfWidth: hw, groundAt, chute, chuteWidth, chuteClear, lights,
		},
	};
}

const FOAM_VERT = `
	attribute float aIntensity;
	attribute vec3 aFlow;
	varying vec2 vUv;
	varying float vI;
	varying vec3 vFlow;
	void main() {
		vUv = uv;
		vI = aIntensity;
		vFlow = aFlow;
		gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
	}`;

// uv.x across (0..1), uv.y the distance fallen; aFlow: kind (0 sheet, 1 glory, 2 jet), bays, total fall.
const FOAM_FRAG = `
	uniform float uTime;
	uniform vec3 uColor;
	uniform float uNight;
	varying vec2 vUv;
	varying float vI;
	varying vec3 vFlow;
	float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
	float noise(vec2 p) {
		vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
		return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
	}
	void main() {
		if (vI < 0.01) discard;
		float fall = vUv.y / max(vFlow.z, 0.01);
		float t = uTime;
		float n = noise(vec2(vUv.x * 46.0, vUv.y * 9.0 - t * 2.2)) * 0.5 + noise(vec2(vUv.x * 120.0, vUv.y * 17.0 - t * 3.1)) * 0.3 + noise(vec2(vUv.x * 17.0, vUv.y * 24.0 - t * 2.6)) * 0.2;
		float a = 1.0;
		float white = smoothstep(0.22, 0.62, n + 0.55 * fall);
		float shade = 1.0;
		if (vFlow.x < 0.5) {
			// One tongue of water per bay. At the lip it is a thin clear sheet with the concrete showing
			// through; air breaks in lower down, sooner along some lines than others, in long streaks
			// that slide down the face, until the foot of it is torn white.
			float across = vUv.x * vFlow.y;
			float bay = abs(fract(across) - 0.5) * 2.0;
			float lines = noise(vec2(across * 11.0, vUv.y * 0.9 - t * 0.75)) * 0.5 + noise(vec2(across * 27.0 + 7.0, vUv.y * 1.7 - t * 1.25)) * 0.32 + noise(vec2(across * 63.0, vUv.y * 4.0 - t * 1.9)) * 0.18;
			float starts = 0.06 + 0.5 * noise(vec2(across * 3.1, t * 0.05)) + 0.16 * noise(vec2(across * 14.0, 3.0));
			float air = smoothstep(starts, starts + 0.5, fall);
			// Pulses of thicker water run down the sheet.
			float pulse = noise(vec2(across * 1.7, vUv.y * 5.5 - t * 2.1)) * 0.6 + noise(vec2(across * 6.0 + 3.0, vUv.y * 11.0 - t * 2.6)) * 0.4;
			white = smoothstep(0.62 - 0.42 * air, 0.98 - 0.3 * air, lines + 0.22 * (pulse - 0.5)) * (0.25 + 0.75 * air);
			a = 1.0 - smoothstep(0.72, 0.94, bay) * (1.0 - smoothstep(0.1, 0.5, fall));
			a *= smoothstep(0.0, 0.03, vUv.x + (n - 0.5) * 0.03) * smoothstep(1.0, 0.97, vUv.x + (n - 0.5) * 0.03);
			a *= mix(0.42 + 0.2 * lines, 0.7, air) + 0.3 * white;
			shade = mix(0.62, 1.0, smoothstep(0.25, 0.75, lines * 0.6 + pulse * 0.4));
		} else if (vFlow.x < 1.5) {
			// Water drawn over the lip of the morning glory: smooth, then torn white, dark in the throat.
			white = smoothstep(0.15, 0.75, fall) * (0.6 + 0.6 * n);
			a = smoothstep(0.0, 0.12, fall) * (1.0 - 0.6 * smoothstep(0.86, 1.0, fall));
		} else {
			a = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.88, vUv.x) * (0.75 + 0.25 * n);
			white = 0.7 + 0.3 * n;
		}
		vec3 col = mix(vec3(0.17, 0.27, 0.28), uColor * (0.7 + 0.2 * n), white) * shade;
		col *= mix(vec3(1.0), vec3(0.17, 0.23, 0.36), uNight);
		gl_FragColor = vec4(col, min(1.0, a * smoothstep(0.0, 0.35, vI)));
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

function createFoam(THREE, spots, night) {
	const pos = [];
	const uv = [];
	const flow = [];
	const owner = [];
	const push = (i, f, ...pts) => {
		for (const [ p, u ] of pts) {
			pos.push(...p);
			uv.push(...u);
			flow.push(...f);
			owner.push(i);
		}
	};
	const quad = (i, f, a, b, c, d) => push(i, f, a, b, c, a, c, d);
	const lift = (p, k) => [ p[0], p[1] + k, p[2] ];
	spots.forEach((s, i) => {
		if (s.shape === "sheet") {
			const f = [ 0, s.gates, Math.max(...s.cols.map((c) => c.rows[c.rows.length - 1].i[1])) ];
			for (let k = 1; k < s.cols.length; k++) {
				const [ a, b ] = [ s.cols[k - 1], s.cols[k] ];
				for (let j = 1; j < a.rows.length; j++) {
					const V = (c, r) => [ lift(c.rows[r].p, 0.05), [ (c.s + 1) / 2, c.rows[r].i[1] ] ];
					quad(i, f, V(a, j - 1), V(b, j - 1), V(b, j), V(a, j));
				}
			}
		} else if (s.shape === "glory") {
			const n = 28;
			const rings = [ [ 1.5, 0.02 ], [ 1.1, 0.03 ], [ 0.85, 0 ], [ 0.66, -0.12 ], [ 0.52, -0.5 ] ];
			const V = (k, j) => {
				const a = j / n * Math.PI * 2;
				return [ [ s.at[0] + Math.cos(a) * s.r * rings[k][0], s.at[1] + rings[k][1], s.at[2] + Math.sin(a) * s.r * rings[k][0] ], [ j / n, k / 4 ] ];
			};
			for (let k = 1; k < rings.length; k++) for (let j = 0; j < n; j++) quad(i, [ 1, 1, 1 ], V(k - 1, j), V(k - 1, j + 1), V(k, j + 1), V(k, j));
		} else {
			// A jet: a short arc from the portal to the pool.
			const dx = s.b[0] - s.a[0];
			const dz = s.b[2] - s.a[2];
			const l = Math.hypot(dx, dz) || 1;
			const [ sx, sz ] = [ -dz / l * s.width / 2, dx / l * s.width / 2 ];
			const V = (t, k) => [ [ s.a[0] + dx * t + sx * k * (1 + t), s.a[1] + (s.b[1] - s.a[1]) * t * t, s.a[2] + dz * t + sz * k * (1 + t) ], [ (k + 1) / 2, t * 0.4 ] ];
			for (let j = 0; j < 6; j++) quad(i, [ 2, 1, 0.4 ], V(j / 6, -1), V(j / 6, 1), V((j + 1) / 6, 1), V((j + 1) / 6, -1));
		}
	});
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	geom.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
	geom.setAttribute("aFlow", new THREE.Float32BufferAttribute(flow, 3));
	const strength = new THREE.BufferAttribute(new Float32Array(owner.length), 1);
	geom.setAttribute("aIntensity", strength);
	const uniforms = { uTime: { value: 0 }, uColor: { value: new THREE.Color(0xf4fbff) }, uNight: night };
	const mat = new THREE.ShaderMaterial({ vertexShader: FOAM_VERT, fragmentShader: FOAM_FRAG, uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
	const mesh = new THREE.Mesh(geom, mat);
	mesh.frustumCulled = false;
	mesh.renderOrder = 3;
	const shown = new Float32Array(spots.length);
	return {
		mesh,
		uniforms,
		spots,
		apply(intensities) {
			let changed = false;
			for (let i = 0; i < spots.length; i++) {
				if (Math.abs(shown[i] - intensities[i]) < 1e-3) continue;
				shown[i] = intensities[i];
				changed = true;
			}
			if (!changed) return;
			owner.forEach((o, k) => (strength.array[k] = shown[o]));
			strength.needsUpdate = true;
		},
	};
}
