// Roads, bridges and built-up places on the surveyed land round a dam. The road lines and the number of homes
// in each census block are the US Census Bureau's; the houses are simple marks set along the streets in that
// number (tools/land/build_towns.py), not real single houses.
import { CLOSE_V } from "./basins.js";
import { PER_KM, unzip, UNIT, UP } from "./siteLand.js";

const KIND = [ { w: 14, c: 0x77746f }, { w: 12, c: 0x7b7771 }, { w: 7, c: 0x86817a } ]; // widths in metres
const TILE = 2.5 * PER_KM;
const CELL = 14; // metres: the grid of what roads and houses take up

// The file for one dam, or null: the land does without its towns if it does not come.
export async function fetchTowns(id) {
	try {
		const r = await fetch(new URL(`../../data/land/${id}-towns.json.gz`, import.meta.url).href);
		if (!r.ok) throw new Error(String(r.status));
		return JSON.parse(new TextDecoder().decode(await unzip(await r.arrayBuffer())));
	} catch (e) {
		console.warn(`Roads and towns not shown for ${id}:`, e);
		return null;
	}
}

// land: siteLand.js. taken(x, z): where the dam and its spillway stand. pondAt(x, z): other water on the map.
export function planTowns(land, file, { taken, pondAt }) {
	const { box, toXZ, toEN } = land;
	const cols = Math.ceil((box[2] - box[0]) / CELL);
	const rows = Math.ceil((box[3] - box[1]) / CELL);
	const used = new Uint8Array(cols * rows);
	const BLOCK = 150;
	const bc = Math.ceil((box[2] - box[0]) / BLOCK);
	const br = Math.ceil((box[3] - box[1]) / BLOCK);
	let dense = new Float32Array(bc * br);
	const mark = (e, n, r) => {
		for (let y = Math.floor((n - r - box[1]) / CELL); y <= Math.floor((n + r - box[1]) / CELL); y++) {
			for (let x = Math.floor((e - r - box[0]) / CELL); x <= Math.floor((e + r - box[0]) / CELL); x++) if (x >= 0 && y >= 0 && x < cols && y < rows) used[y * cols + x] = 1;
		}
	};
	const roads = file.roads.map((d) => {
		let [ x, y ] = [ 0, 0 ];
		const pts = [];
		for (let i = 1; i < d.length; i += 2) pts.push([ (x += d[i]) * file.unit, (y += d[i + 1]) * file.unit ]);
		return { kind: d[0], pts };
	});
	for (const { kind, pts } of roads) {
		for (let i = 1; i < pts.length; i++) {
			const [ a, b ] = [ pts[i - 1], pts[i] ];
			const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10);
			for (let k = 0; k <= n; k++) mark(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n, KIND[kind].w / 2 + 3);
		}
	}
	const [ dx, dy, face, big ] = file.houses;
	const houses = [];
	let [ hx, hy ] = [ 0, 0 ];
	dx.forEach((d, i) => {
		hx += d;
		hy += dy[i];
		const [ e, n ] = [ hx * file.unit, hy * file.unit ];
		const at = Math.floor((n - box[1]) / BLOCK) * bc + Math.floor((e - box[0]) / BLOCK);
		const [ x, z ] = toXZ(e, n);
		if (land.inLake(x, z) || taken(x, z) || pondAt(x, z) || land.river(x, z)[0] < 0.75) return;
		const large = big[i] === "1";
		dense[at] += large ? 2 : 1;
		const [ a, b, c, f ] = [ land.groundY(x - 0.07, z), land.groundY(x + 0.07, z), land.groundY(x, z - 0.07), land.groundY(x, z + 0.07) ];
		if (Math.hypot(b - a, f - c) * CLOSE_V / 0.14 > 0.5) return;
		mark(e, n, large ? 16 : 9);
		houses.push({ x, z, y: Math.min(a, b, c, f), turn: parseInt(face[i], 16) * Math.PI / 8, large });
	});
	for (let k = 0; k < 2; k++) {
		const s = new Float32Array(bc * br);
		for (let r = 1; r < br - 1; r++) for (let c = 1; c < bc - 1; c++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) s[r * bc + c] += dense[(r + y) * bc + c + x] / 9;
		dense = s;
	}
	return {
		roads, houses,
		// Whether a road or a house stands here (no tree does then).
		usedAt(x, z) {
			const [ e, n ] = toEN(x, z);
			const [ c, r ] = [ Math.floor((e - box[0]) / CELL), Math.floor((n - box[1]) / CELL) ];
			return c >= 0 && r >= 0 && c < cols && r < rows && used[r * cols + c] === 1;
		},
		// How built-up the country is, 0..1.
		built(x, z) {
			const [ e, n ] = toEN(x, z);
			const [ u, v ] = [ (e - box[0]) / BLOCK - 0.5, (n - box[1]) / BLOCK - 0.5 ];
			const [ c, r ] = [ Math.floor(u), Math.floor(v) ];
			if (c < 0 || r < 0 || c >= bc - 1 || r >= br - 1) return 0;
			const [ s, t ] = [ u - c, v - r ];
			const i = r * bc + c;
			return Math.min(1, ((dense[i] * (1 - s) + dense[i + 1] * s) * (1 - t) + (dense[i + bc] * (1 - s) + dense[i + bc + 1] * s) * t) / 9);
		},
	};
}

export function createTowns(THREE, land, plan, { quality, taken, pondAt }) {
	const high = quality === "high";
	const { groundY, inLake, toXZ } = land;
	const group = new THREE.Group();
	group.name = "towns";
	const stats = { bridges: [], roads: 0, houses: 0 };

	// ---- Roads. ----
	const flat = { pos: [], col: [], idx: [] };
	const built = { pos: [], col: [], idx: [], nrm: [] };
	const colour = new THREE.Color();
	const P = land.basin.P;
	const level = P + 7 * UP;
	const quad = (a, b, c, d, hex) => {
		const n = built.pos.length / 3;
		const [ u, v ] = [ new THREE.Vector3(b[0] - a[0], (b[1] - a[1]) * CLOSE_V, b[2] - a[2]), new THREE.Vector3(d[0] - a[0], (d[1] - a[1]) * CLOSE_V, d[2] - a[2]) ];
		u.cross(v).normalize();
		if (u.y < -0.01) u.negate();
		colour.set(hex);
		for (const p of [ a, b, c, d ]) {
			built.pos.push(...p);
			built.nrm.push(u.x, u.y * CLOSE_V, u.z);
			built.col.push(colour.r, colour.g, colour.b);
		}
		built.idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
	};
	const overWater = (x, z) => (inLake(x, z) && groundY(x, z) < P - 0.5 * UP) || land.river(x, z)[0] < 0.62 || pondAt(x, z);
	for (const { kind, pts } of plan.roads) {
		// Low quality keeps the main roads and the streets close to the dam.
		if (!high && kind === 2 && Math.hypot(...pts[0]) > 4500) continue;
		const half = KIND[kind].w * UNIT / 2;
		const line = [];
		for (let i = 0; i < pts.length; i++) {
			const [ x, z ] = toXZ(...pts[i]);
			if (i) {
				const [ px, pz ] = line[line.length - 1];
				const l = Math.hypot(x - px, z - pz);
				const step = (Math.hypot(...pts[i]) < 1700 ? 14 : 30) * (high ? 1 : 1.8) * UNIT;
				const n = Math.max(1, Math.ceil(l / step));
				for (let k = 1; k < n; k++) line.push([ px + (x - px) * k / n, pz + (z - pz) * k / n ]);
			}
			line.push([ x, z ]);
		}
		if (line.length < 2) continue;
		const n = line.length;
		const g = line.map(([ x, z ]) => groundY(x, z));
		const state = line.map(([ x, z ]) => (taken(x, z) ? 2 : overWater(x, z) ? 1 : 0)); // 2: the dam has its own road
		const deck = new Array(n).fill(null);
		const along = [ 0 ];
		for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
		for (let i = 0; i < n; i++) {
			if (state[i] !== 1) continue;
			let j = i;
			while (j + 1 < n && state[j + 1] === 1) j++;
			let [ a, b ] = [ i - 1, j + 1 ];
			const len = (along[j] - along[i]) / UNIT;
			const lake = line.slice(i, j + 1).some(([ x, z ]) => inLake(x, z));
			if (!lake && len > 260 && line.slice(i, j + 1).every(([ x, z ]) => !pondAt(x, z))) {
				// It runs beside the river, not over it: a road on its bank, above the water.
				for (let k = i; k <= j; k++) {
					const [ d, y ] = land.river(...line[k]);
					state[k] = d < 0.3 ? 3 : 0;
					if (d < 0.62) g[k] = Math.max(g[k], y + 1.5 * UP);
				}
			} else if (a < 0 || b >= n || state[a] === 2 || state[b] === 2 || len > (kind === 2 ? 420 : 2600)) {
				for (let k = i; k <= j; k++) state[k] = 3; // no banks to stand on: left out
			} else {
				// The deck starts from the shoulders of the valley, not from the water's edge.
				const climb = (at, d) => {
					while (at + d >= 0 && at + d < n && state[at + d] === 0 && Math.abs(along[at] - along[d < 0 ? i : j]) < 260 * UNIT && (g[at + d] - g[at]) * CLOSE_V > 0.09 * Math.abs(along[at + d] - along[at])) at += d;
					return at;
				};
				[ a, b ] = [ climb(a, -1), climb(b, 1) ];
				const [ ya, yb ] = [ g[a], g[b] ].map((y) => Math.max(y, lake ? level : y));
				for (let k = a; k <= b; k++) deck[k] = ya + (yb - ya) * (along[k] - along[a]) / (along[b] - along[a]);
				if (kind < 2) stats.bridges.push({ at: line[Math.round((a + b) / 2)], length: Math.round((along[b] - along[a]) / UNIT), over: (Math.min(...deck.slice(a, b + 1)) - (lake ? P : Math.min(...g.slice(a, b + 1)))) / UP });
			}
			i = j;
		}
		const side = line.map((_, i) => {
			const [ a, b ] = [ line[Math.max(0, i - 1)], line[Math.min(n - 1, i + 1)] ];
			const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
			return [ -(b[1] - a[1]) / l * half, (b[0] - a[0]) / l * half ];
		});
		// No short stubs between the places it was left out (at a dam's ends).
		for (let i = 0; i < n; i++) {
			if (state[i] > 1) continue;
			let j = i;
			while (j + 1 < n && state[j + 1] < 2) j++;
			if ((i > 0 || j < n - 1) && along[j] - along[i] < 160 * UNIT) state.fill(3, i, j + 1);
			i = j;
		}
		// Main roads lie level from edge to edge and do not follow every bump.
		let bed = null;
		if (kind < 2) {
			bed = line.map(([ x, z ], i) => Math.max(...[ -1.5, -0.7, 0, 0.7, 1.5 ].map((k) => groundY(x + side[i][0] * k, z + side[i][1] * k))));
			bed = bed.map((y, i) => Math.max(y, g[i])).map((y, i, bed) => Math.max(y, ((bed[i - 1] ?? y) + (bed[i + 1] ?? y)) / 2) + 0.012);
		}
		colour.set(KIND[kind].c);
		let last = -1;
		let pier = 0;
		for (let i = 0; i < n; i++) {
			const [ x, z ] = line[i];
			const [ sx, sz ] = side[i];
			if (state[i] > 1) {
				last = -1;
				continue;
			}
			const base = flat.pos.length / 3;
			const y = (k) => (deck[i] === null ? bed?.[i] ?? groundY(x + sx * k, z + sz * k) : Math.max(deck[i], groundY(x + sx * k, z + sz * k))) + 0.012;
			flat.pos.push(x - sx, y(-1), z - sz, x + sx, y(1), z + sz);
			flat.col.push(colour.r, colour.g, colour.b, colour.r, colour.g, colour.b);
			if (last >= 0) flat.idx.push(last, last + 1, base, last + 1, base + 1, base);
			if (last >= 0 && deck[i] !== null && deck[i - 1] !== null) {
				// The bridge under it: a girder's two faces, and piers down to the bed.
				const [ px, pz ] = line[i - 1];
				const [ qx, qz ] = side[i - 1];
				const deep = 3.2 * UP;
				for (const k of [ -1, 1 ]) quad([ px + qx * k, deck[i - 1] + 0.05, pz + qz * k ], [ x + sx * k, deck[i] + 0.05, z + sz * k ], [ x + sx * k, deck[i] - deep, z + sz * k ], [ px + qx * k, deck[i - 1] - deep, pz + qz * k ], 0xa09b92);
				pier += along[i] - along[i - 1];
				if (pier > 60 * UNIT && deck[i] - g[i] > 7 * UP) {
					pier = 0;
					const t = 2.2 * UNIT;
					const [ ux, uz ] = [ sx / half, sz / half ];
					const at = (e, f, h) => [ x + ux * e - uz * f, h, z + uz * e + ux * f ];
					const w = half * 0.7;
					for (const k of [ -1, 1 ]) {
						quad(at(-w, t * k, deck[i] - deep), at(w, t * k, deck[i] - deep), at(w, t * k, g[i] - 0.1), at(-w, t * k, g[i] - 0.1), 0xa8a39a);
						quad(at(w * k, -t, deck[i] - deep), at(w * k, t, deck[i] - deep), at(w * k, t, g[i] - 0.1), at(w * k, -t, g[i] - 0.1), 0x98938a);
					}
				}
			}
			last = base;
		}
		stats.roads++;
	}
	const geomOf = (o, nrm) => {
		const geom = new THREE.BufferGeometry();
		geom.setAttribute("position", new THREE.Float32BufferAttribute(o.pos, 3));
		geom.setAttribute("color", new THREE.Float32BufferAttribute(o.col, 3));
		geom.setIndex(o.idx);
		const up = nrm ? null : new Float32Array(o.pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0));
		geom.setAttribute("normal", nrm ? new THREE.Float32BufferAttribute(nrm, 3) : new THREE.BufferAttribute(up, 3));
		return geom;
	};
	const roadMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -10 });
	const roads = new THREE.Mesh(geomOf(flat), roadMat);
	roads.receiveShadow = high;
	roads.renderOrder = 1;
	group.add(roads);
	if (built.idx.length) {
		const bridges = new THREE.Mesh(geomOf(built, built.nrm), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
		bridges.castShadow = bridges.receiveShadow = high;
		group.add(bridges);
	}

	// ---- Houses: a box under a gable roof, and flat blocks for the big ones. ----
	const shape = (l, w, wall, ridge) => {
		const [ a, b ] = [ l * UNIT / 2, w * UNIT / 2 ];
		const [ y0, y1, y2 ] = [ -3 * UP, wall * UP, (wall + ridge) * UP ];
		const eave = 0.6 * UNIT;
		const pos = [];
		const col = [];
		const tri = (c, ...ps) => ps.forEach((p) => {
			pos.push(...p);
			col.push(c, c, c);
		});
		const face = (c, p, q, r, s) => tri(c, p, q, r, p, r, s);
		for (const k of [ -1, 1 ]) {
			const f = (c, p, q, r, s) => (k > 0 ? face(c, p, q, r, s) : face(c, q, p, s, r));
			f(1, [ -a, y0, b * k ], [ a, y0, b * k ], [ a, y1, b * k ], [ -a, y1, b * k ]);
			f(0.92, [ a * k, y0, b ], [ a * k, y0, -b ], [ a * k, y1, -b ], [ a * k, y1, b ]);
			if (ridge) {
				f(-1, [ -a - eave, y1, (b + eave) * k ], [ a + eave, y1, (b + eave) * k ], [ a + eave, y2, 0 ], [ -a - eave, y2, 0 ]);
				tri(0.92, ...(k > 0 ? [ [ a, y1, b ], [ a, y1, -b ], [ a, y2, 0 ] ] : [ [ -a, y1, -b ], [ -a, y1, b ], [ -a, y2, 0 ] ]));
			}
		}
		if (!ridge) face(-1, [ -a, y1, b ], [ a, y1, b ], [ a, y1, -b ], [ -a, y1, -b ]);
		const geom = new THREE.BufferGeometry();
		geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
		// (one colour each for walls and roof: the roof's comes with the instance)
		geom.setAttribute("aWall", new THREE.Float32BufferAttribute(col.filter((_, i) => i % 3 === 0), 1));
		geom.computeVertexNormals();
		return geom;
	};
	const forms = [ shape(14, 10, 3.6, 2.6), shape(34, 17, 8, 0) ];
	const houseMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
	houseMat.onBeforeCompile = (s) => {
		s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aWall;").replace("#include <color_vertex>", "#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\nvColor.xyz = aWall < 0.0 ? instanceColor : vec3(0.62, 0.58, 0.51) * aWall * (0.8 + 0.5 * instanceColor.r);\n#endif");
	};
	const roofs = [ 0x6f655c, 0x5c5854, 0x84756a, 0x8a6552, 0x757371, 0x9a938a ].map((c) => new THREE.Color(c));
	const tiles = new Map();
	plan.houses.forEach((h, i) => {
		if (!high && i % 2) return;
		const k = `${Math.floor(h.x / TILE)},${Math.floor(h.z / TILE)},${h.large ? 1 : 0}`;
		if (!tiles.has(k)) tiles.set(k, []);
		tiles.get(k).push([ h, i ]);
	});
	const parts = [];
	const [ m4, q4, up, one, v3 ] = [ new THREE.Matrix4(), new THREE.Quaternion(), new THREE.Vector3(0, 1, 0), new THREE.Vector3(), new THREE.Vector3() ];
	for (const [ key, list ] of tiles) {
		const form = forms[+key.split(",")[2]];
		const geom = new THREE.BufferGeometry();
		for (const [ name, a ] of Object.entries(form.attributes)) geom.setAttribute(name, a);
		const mesh = new THREE.InstancedMesh(geom, houseMat, list.length);
		const ball = new THREE.Box3();
		list.forEach(([ h, i ], j) => {
			const r = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
			mesh.setMatrixAt(j, m4.compose(v3.set(h.x, h.y, h.z), q4.setFromAxisAngle(up, -h.turn), one.set(0.85 + 0.4 * r, 0.9 + 0.3 * ((r * 7) % 1), 0.85 + 0.35 * ((r * 13) % 1))));
			mesh.setColorAt(j, roofs[Math.floor(r * 997) % roofs.length]);
			ball.expandByPoint(v3);
		});
		geom.boundingSphere = ball.getBoundingSphere(new THREE.Sphere());
		geom.boundingSphere.radius += 0.3;
		stats.houses += list.length;
		group.add(mesh);
		parts.push({ mesh, c: geom.boundingSphere.center, r: geom.boundingSphere.radius });
	}
	// Lit windows and street lamps after dark, as points of light.
	const lamps = [];
	plan.houses.forEach((h, i) => {
		if (i % (high ? 2 : 4) === 0) lamps.push(h.x, h.y + 4 * UP, h.z);
	});
	const lampGeom = new THREE.BufferGeometry();
	lampGeom.setAttribute("position", new THREE.Float32BufferAttribute(lamps, 3));
	const lights = new THREE.Points(lampGeom, new THREE.PointsMaterial({ color: 0xffc98a, size: 0.09, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
	lights.visible = false;
	group.add(lights);

	const reach = high ? 60 : 26;
	const p = new THREE.Vector3();
	return {
		group, stats,
		setNight: (on) => (lights.visible = on > 0.5 && lamps.length > 0),
		// Far off the houses are smaller than a dot: the ground's own colour stands for them there.
		update(camera) {
			camera.getWorldPosition(p);
			for (const t of parts) t.mesh.visible = Math.hypot(p.x - t.c.x, p.y - t.c.y * CLOSE_V, p.z - t.c.z) < reach + t.r;
		},
		dispose: () => parts.forEach((t) => t.mesh.dispose()),
	};
}
