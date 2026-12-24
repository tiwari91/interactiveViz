// The real country round a dam with surveyed land, shown when it is opened: surveyed hills and lake
// bed (siteLand.js), the dam's own model standing in its valley, the lake at this month's level inside
// its real outline, the river below and trees (siteTrees.js). Everything is drawn at one true scale,
// heights included; the state's map (with its enlarged dams and lakes) is put away meanwhile (view3d.js).
import { CLOSE_V } from "./basins.js";
import { createDams } from "./dams.js";
import { createReflection } from "./lakeReflection.js";
import { createOutflow } from "./outflow.js";
import { createLand, fetchLand, inTurns, PER_KM, UNIT, UP } from "./siteLand.js";
import { createTowns, fetchTowns, planTowns } from "./siteTowns.js";
import { createSiteTrees } from "./siteTrees.js";
import { material, palette, shadeTerrain } from "./terrain.js";
import { makeMaterial } from "./water.js";
import { fbm } from "./world.js";

const smooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

// Repeating soft noise from a small table: the colours of half a million corners ask for it.
let table = null;
const N = 256;
function noise(x, y) {
	if (!table) {
		table = new Float32Array(N * N);
		for (let r = 0; r < N; r++) {
			for (let c = 0; c < N; c++) {
				// Blended with itself one table further, so it repeats without a seam.
				const [ u, v ] = [ c / N, r / N ];
				const f = (a, b) => fbm(a * 8 + 11, b * 8 + 5, 4);
				table[r * N + c] = (f(u, v) * (1 - u) + f(u - 1, v) * u) * (1 - v) + (f(u, v - 1) * (1 - u) + f(u - 1, v - 1) * u) * v;
			}
		}
	}
	const [ a, b ] = [ (x - Math.floor(x)) * N, (y - Math.floor(y)) * N ];
	const [ c, r ] = [ Math.floor(a) % N, Math.floor(b) % N ];
	const [ s, t ] = [ a - Math.floor(a), b - Math.floor(b) ];
	const [ c1, r1 ] = [ (c + 1) % N, (r + 1) % N ];
	return (table[r * N + c] * (1 - s) + table[r * N + c1] * s) * (1 - t) + (table[r1 * N + c] * (1 - s) + table[r1 * N + c1] * s) * t;
}
// Stretched from the table's narrow middle to about 0..1.
const patches = (x, y) => smooth(0.3, 0.64, noise(x, y));

// How each place is grown (far: the heights over which distant woods set in). Shasta stands in the wetter north, in pine and oak woods with much brush and
// red soil; Folsom at the edge of the valley, in open oak grassland.
const PLACE = {
	SHA: {
		bank: [ 0xa9785a, 0x94684c, 0x6b5241 ], soil: 0x93775a, far: [ 220, 520 ],
		cover: ({ m, north, steep, gully, a, b }) => {
			const base = 0.5 + 0.3 * north + 0.25 * gully + 0.2 * smooth(330, 700, m) - 0.35 * smooth(0.62, 0.95, steep);
			// (the flat country to the south-east is oak grassland)
			const plain = (1 - smooth(230, 330, m)) * (1 - smooth(0.05, 0.16, steep));
			return (base * (1 - plain) + (0.13 + 0.35 * gully) * plain) * smooth(0.12, 0.55, a * 0.65 + b * 0.35 + 0.22 * north + 0.2 * gully);
		},
		share: ({ m, north, steep, a }) => {
			const high = smooth(420, 800, m + 160 * north);
			return [ 0.12 + 0.75 * high, (0.42 - 0.2 * north) * (1 - high), (0.3 + 0.45 * north) * (1 - 0.6 * high), (0.35 + 0.5 * smooth(0.4, 0.8, steep) + 0.3 * a) * (1 - 0.7 * high) ];
		},
	},
	FOL: {
		bank: [ 0xb09a7c, 0x9c8769, 0x6e6250 ], soil: 0xa08c66, far: [ 380, 900 ],
		cover: ({ m, north, steep, gully, a, b }) => {
			const base = 0.1 + 0.3 * north * smooth(0.06, 0.25, steep) + 0.5 * gully + 0.3 * smooth(0.12, 0.4, steep) + 0.3 * smooth(220, 420, m);
			return base * smooth(0.2, 0.62, a * 0.55 + b * 0.45 + 0.3 * gully + 0.1 * north);
		},
		share: ({ m, north, steep, a }) => [ 0.3 * smooth(330, 560, m + 120 * north), 0.12 + 0.2 * smooth(0.12, 0.4, steep), 0.75, 0.12 + 0.4 * smooth(0.2, 0.5, steep) * a ],
	},
	ORO: {
		bank: [ 0xb9784e, 0xa06542, 0x75523f ], soil: 0x9a7d58, far: [ 260, 620 ],
		cover: ({ m, north, steep, gully, a, b }) => {
			const base = 0.3 + 0.3 * north * smooth(0.06, 0.25, steep) + 0.35 * gully + 0.25 * smooth(200, 480, m);
			const plain = (1 - smooth(70, 170, m)) * (1 - smooth(0.05, 0.16, steep));
			return base * (1 - 0.75 * plain) * smooth(0.18, 0.58, a * 0.6 + b * 0.4 + 0.25 * gully + 0.16 * north);
		},
		share: ({ m, north, steep, a }) => {
			const high = smooth(330, 720, m + 160 * north);
			return [ 0.06 + 0.8 * high, (0.4 - 0.15 * north) * (1 - 0.7 * high), 0.55 * (1 - 0.55 * high), (0.2 + 0.45 * smooth(0.3, 0.7, steep) * a) * (1 - 0.6 * high) ];
		},
	},
	// Trinity: high, wet mountains, dense fir and pine woods.
	CLE: {
		bank: [ 0xa48a6c, 0x8f745a, 0x66564a ], soil: 0x857257, far: [ 500, 800 ],
		cover: ({ m, north, steep, gully, a, b }) => (0.72 + 0.2 * north + 0.15 * gully - 0.4 * smooth(0.75, 1.1, steep)) * (1 - smooth(1900, 2300, m)) * smooth(0.02, 0.4, a * 0.6 + b * 0.4 + 0.2 * north + 0.1),
		share: ({ north, steep, a }) => [ 0.95, 0.06, 0.12 + 0.12 * (1 - north), 0.1 + 0.3 * smooth(0.45, 0.8, steep) * a ],
	},
	// New Melones and Don Pedro: dry Sierra foothills, blue oak and grey pine over grass, brush on steep ground.
	NML: {
		bank: [ 0xad9474, 0x967c5f, 0x6a5b4c ], soil: 0xa18a63, far: [ 330, 760 ],
		cover: ({ m, north, steep, gully, a, b }) => (0.22 + 0.34 * north * smooth(0.06, 0.25, steep) + 0.4 * gully + 0.24 * smooth(0.15, 0.45, steep) + 0.3 * smooth(300, 620, m)) * smooth(0.2, 0.6, a * 0.55 + b * 0.45 + 0.25 * gully + 0.12 * north),
		share: ({ m, north, steep, a }) => [ 0.6 * smooth(520, 850, m + 120 * north), 0.3 + 0.15 * smooth(0.15, 0.4, steep), 0.6, 0.15 + 0.7 * smooth(0.22, 0.5, steep) * a ],
	},
	DNP: {
		bank: [ 0xae916c, 0x97795a, 0x695747 ], soil: 0xa68e63, far: [ 360, 800 ],
		cover: ({ m, north, steep, gully, a, b }) => (0.12 + 0.32 * north * smooth(0.06, 0.25, steep) + 0.42 * gully + 0.24 * smooth(0.15, 0.45, steep) + 0.3 * smooth(280, 560, m)) * smooth(0.2, 0.62, a * 0.55 + b * 0.45 + 0.3 * gully + 0.12 * north),
		share: ({ m, north, steep, a }) => [ 0.4 * smooth(560, 850, m + 120 * north), 0.22 + 0.2 * smooth(0.12, 0.4, steep), 0.68, 0.12 + 0.6 * smooth(0.2, 0.5, steep) * a ],
	},
	// Berryessa: inner Coast Range, oak on the shaded slopes, chaparral on the sunny ones, grass in the valley.
	BER: {
		bank: [ 0xb4a182, 0x9c8a6c, 0x716655 ], soil: 0x9f8c65, far: [ 260, 620 ],
		cover: ({ m, north, steep, gully, a, b }) => {
			const flat = 1 - smooth(0.05, 0.18, steep);
			return (0.5 + 0.35 * north + 0.25 * gully - 0.2 * smooth(0.8, 1.2, steep)) * (1 - 0.82 * flat * (1 - smooth(200, 400, m))) * smooth(0.12, 0.52, a * 0.6 + b * 0.4 + 0.24 * north + 0.15 * gully);
		},
		share: ({ north, steep, a }) => [ 0.02, 0.2, 0.25 + 0.65 * north, 0.25 + 0.95 * (1 - north) * smooth(0.12, 0.4, steep) + 0.2 * a ],
	},
};

export async function createSite({ THREE, renderer, scene, lights, id, stateBasin, world, quality, shared, waterTex, photo, detail, progress = () => {} }) {
	const high = quality === "high";
	const [ data, townFile ] = await Promise.all([ fetchLand(id), fetchTowns(id) ]);
	const land = await createLand(data, stateBasin, quality);
	const { all, basin, basins, groundY, inLake, toXZ, toEN } = land;
	const place = PLACE[id];
	const { pool } = data;
	const group = new THREE.Group();
	group.name = `site-${id}`;
	const levels = new THREE.DataTexture(new Float32Array(64 * 4).fill(-99), 64, 1, THREE.RGBAFormat, THREE.FloatType);
	const uniforms = {
		uDry: { value: 0.4 }, uDetail: { value: detail }, uNight: { value: 0 }, uGold: { value: 0.5 }, uFrontA: { value: null }, uFrontB: { value: null },
		uFrontMix: { value: 1 }, uFrontOn: { value: 0 }, uFTime: { value: 0 }, uCloud: { value: 0 }, uLevels: { value: levels }, uClose: { value: high ? 1 : 0 },
	};
	const groundMat = material(THREE, uniforms, photo, { real: true });

	// ---- What grows where. ----
	const wallNear = (x, z, pad) => {
		const [ u, v ] = basin.toLocal(x, z);
		return u < basin.dam.bulge * basin.dam.halfWidth + 0.3 && u > -basin.run - 1.5 - pad && Math.abs(v - (u < -basin.run ? basin.pad.v(-u) : 0)) < (u < -basin.run ? 0.55 : basin.dam.halfWidth + 0.12);
	};
	const pondAt = (x, z) => {
		const [ e, n ] = toEN(x, z);
		return data.ponds.some((p) => e > p.box[0] - 100 && e < p.box[2] + 100 && n > p.box[1] - 100 && n < p.box[3] + 100 && groundY(x, z) < (p.level + 0.6) * UP);
	};
	const taken = (x, z) => wallNear(x, z, 0) || land.onChute(x, z);
	const plan = townFile && planTowns(land, townFile, { taken, pondAt });
	// Slope (rise over run), how much it faces away from the sun (0..1) and how much of a gully it is.
	function lie(x, z, y, r = 0.32) {
		const [ w, e, s, n ] = [ groundY(x - r, z), groundY(x + r, z), groundY(x, z + r), groundY(x, z - r) ];
		const k = CLOSE_V / (2 * r);
		const [ gx, gn ] = [ (e - w) * k, (n - s) * k ];
		const steep = Math.hypot(gx, gn);
		// (falling to the north or north-east: cooler and damper)
		const north = 0.5 + 0.5 * Math.max(-1, Math.min(1, (-gn * 0.9 - gx * 0.3) / Math.max(0.12, steep)));
		return { steep, north: steep < 0.04 ? 0.4 : north, gully: smooth(0.01, 0.11, ((w + e + s + n) / 4 - y) * CLOSE_V / r) };
	}
	function growth(x, z, y) {
		const m = y / UP;
		const l = lie(x, z, y);
		const town = plan ? plan.built(x, z) : 0;
		const at = { ...l, m, town, a: patches(x * 0.021, z * 0.021), b: patches(x * 0.083 + 0.3, z * 0.083) };
		// (gardens and street trees stand between the houses, whatever the country round them)
		const cover = Math.max(0, Math.min(0.96, place.cover(at)));
		return { at, cover: cover + (Math.min(cover, 0.3) * 0.5 + 0.16 - cover) * Math.min(1, town * 1.6) };
	}
	const none = { cover: 0, share: [ 0, 0, 1, 0 ] };
	const wood = (x, z, y) => {
		const m = y / UP;
		if (m < pool + 3 && (inLake(x, z) || (m > pool - 30 && inLake(x + 0.2, z) | inLake(x - 0.2, z) | inLake(x, z + 0.2) | inLake(x, z - 0.2)))) return none;
		const [ rd ] = land.river(x, z);
		if (rd < 0.74 || wallNear(x, z, 0.2) || pondAt(x, z) || land.onChute(x, z) || plan?.usedAt(x, z)) return none;
		const { at, cover } = growth(x, z, y);
		// Willows, cottonwoods and oaks crowd the banks of the river.
		const bank = 1 - smooth(0.74, 1.5, rd);
		const s = place.share(at);
		return { cover: Math.max(cover, bank * 0.55), share: bank > 0.05 ? [ s[0] * (1 - bank), s[1] * (1 - bank), s[2] + bank * 2, s[3] ] : s };
	};

	// ---- The ground. ----
	const P = palette(THREE);
	const colour = (hex) => new THREE.Color(hex);
	const banks = place.bank.map(colour);
	const [ soil, canopyWet, canopyDry, brushC ] = [ colour(place.soil), colour(0x33432a), colour(0x3a452c), colour(0x5f6340) ];
	const snowC = colour(0xf1f3f5);
	const townC = colour(0x857f74);
	const [ a, b, bank ] = [ new THREE.Color(), new THREE.Color(), new THREE.Color() ];
	// Ground seen from far off, where nothing finer is known: into a (wet) and b (dry).
	function afar(x, z, m, lon) {
		shadeTerrain(P, Math.max(160, m), 0.95, lon, 38, noise(x * 0.011, z * 0.011), 1, a, b);
		a.lerp(soil, 0.2).lerp(brushC, 0.18);
		b.lerp(soil, 0.2).lerp(brushC, 0.18);
		const wooded = smooth(...place.far, m) * (0.4 + 0.4 * patches(x * 0.013, z * 0.013)) * (1 - smooth(2000, 2500, m));
		a.lerp(canopyWet, wooded);
		b.lerp(canopyDry, wooded);
		const white = smooth(2500, 2900, m);
		a.lerp(snowC, white);
		b.lerp(snowC, white * 0.8);
	}
	const [ a1, b1 ] = [ new THREE.Color(), new THREE.Color() ];
	// Fills colour attributes for one corner of the ground.
	function paint(out, k, x, z, y, slopeY, lake, near) {
		const m = y / UP;
		const [ e, n ] = toEN(x, z);
		const nz = noise(x * 0.011, z * 0.011);
		shadeTerrain(P, Math.max(160, m), Math.max(0.9, slopeY), data.lon + e / 88000, 38, nz, 1, a, b);
		const g = growth(x, z, y);
		const bare = lake ? 1 : 1 - smooth(0.4, 2.2, m - pool) * 1;
		const shoreY = lake || (near && m < pool + 2.2 && m > pool - 4) ? bare : 0;
		const worn = (1 - g.at.b) * 0.45 + smooth(0.35, 0.8, g.at.steep) * 0.3;
		a.lerp(soil, worn);
		b.lerp(soil, worn);
		a.lerp(brushC, 0.35 * g.at.a);
		b.lerp(brushC, 0.35 * g.at.a);
		const rock = smooth(0.62, 1.05, g.at.steep) * 0.75;
		a.lerp(nz > 0.5 ? P.rock : P.rockDark, rock);
		b.lerp(nz > 0.5 ? P.rock : P.rockDark, rock);
		// Woods seen from far off, and the shade and litter under the trees close by.
		const wooded = smooth(0.12, 0.75, g.cover) * 0.86;
		a.lerp(canopyWet, wooded);
		b.lerp(canopyDry, wooded);
		// Yards, paving and roofs, as one tone.
		if (g.at.town > 0.02 && !lake) {
			a.lerp(townC, g.at.town * 0.55);
			b.lerp(townC, g.at.town * 0.55);
		}
		const white = smooth(2500, 2900, m + 300 * (nz - 0.5));
		a.lerp(snowC, white);
		b.lerp(snowC, white * 0.8);
		if (shoreY > 0) {
			const deep = (pool - m) / (pool - data.levels[0][0]);
			bank.copy(banks[0]).lerp(banks[1], patches(x * 0.05, z * 0.05 + y * 0.2)).lerp(banks[2], smooth(0.3, 0.9, deep) * 0.75);
			a.lerp(bank, shoreY);
			b.lerp(bank, shoreY);
		}
		// Toward the edge of the surveyed square it takes on the colours of the country beyond.
		const edge = Math.min(e - land.box[0], land.box[2] - e, n - land.box[1], land.box[3] - n);
		if (edge < 4000 && shoreY === 0) {
			a1.copy(a);
			b1.copy(b);
			afar(x, z, m, data.lon + e / 88000);
			const near1 = smooth(0, 4000, edge);
			a.lerp(a1, near1);
			b.lerp(b1, near1);
		}
		out.color.set([ a.r, a.g, a.b ], k * 3);
		out.dry.set([ b.r, b.g, b.b ], k * 3);
		out.bare[k] = shoreY;
	}
	const meshes = { near: [], far: [] };
	const wetTris = []; // for the lake: per grid, its corners and the triangles over the lake
	const pondTris = data.ponds.map(() => []);
	let done = 0;
	const rowsAll = all.reduce((q, g) => q + g.rows, 0);
	for (let level = 0; level < all.length; level++) {
		const g = all[level];
		const inner = all[level - 1];
		const n = g.rows * g.cols;
		const out = { pos: new Float32Array(n * 3), nrm: new Float32Array(n * 3), color: new Float32Array(n * 3), dry: new Float32Array(n * 3), bare: new Float32Array(n) };
		const s = g.step * UNIT;
		// (a corner well inside the next finer grid is never drawn)
		const hidden = (r, c, pad = 1) => {
			if (!inner) return false;
			const [ e, nn ] = [ g.west + c * g.step, g.north - r * g.step ];
			const p = pad * g.step - 0.01;
			return e > inner.west + p && e < inner.west + (inner.cols - 1) * inner.step - p && nn < inner.north - p && nn > inner.north - (inner.rows - 1) * inner.step + p;
		};
		await inTurns(g.rows, (r) => {
			for (let c = 0; c < g.cols; c++) {
				const i = r * g.cols + c;
				const [ x, z ] = toXZ(g.west + c * g.step, g.north - r * g.step);
				const y = g.h[i];
				out.pos.set([ x, y, z ], i * 3);
				if (hidden(r, c)) continue;
				const inR = r && c && r < g.rows - 1 && c < g.cols - 1;
				const dx = inR ? g.h[i + 1] - g.h[i - 1] : groundY(x + s, z) - groundY(x - s, z);
				const dz = inR ? g.h[i + g.cols] - g.h[i - g.cols] : groundY(x, z + s) - groundY(x, z - s);
				const l = Math.hypot(dx, 2 * s, dz);
				out.nrm.set([ -dx / l, 2 * s / l, -dz / l ], i * 3);
				paint(out, i, x, z, y, 2 * s / Math.hypot(dx * CLOSE_V, 2 * s, dz * CLOSE_V), g.lake[i] === 1, land.inLake(x + s, z) || land.inLake(x - s, z) || land.inLake(x, z + s) || land.inLake(x, z - s));
			}
			done++;
			progress(done / rowsAll);
		}, 9);
		const attrs = {
			position: new THREE.BufferAttribute(out.pos, 3), normal: new THREE.BufferAttribute(out.nrm, 3), color: new THREE.BufferAttribute(out.color, 3),
			colorDry: new THREE.BufferAttribute(out.dry, 3), bare: new THREE.BufferAttribute(out.bare, 1), lake: new THREE.BufferAttribute(new Float32Array(n), 1),
		};
		// In tiles that share their corners, so what is out of view is not drawn.
		const T = level === 0 ? Math.ceil((g.rows - 1) / 2) : level === 1 ? g.rows : 64;
		const wet = [];
		const ponds = pondTris.map(() => []);
		for (let r0 = 0; r0 < g.rows - 1; r0 += T) {
			for (let c0 = 0; c0 < g.cols - 1; c0 += T) {
				const index = [];
				let [ lo, hi ] = [ Infinity, -Infinity ];
				for (let r = r0; r < Math.min(g.rows - 1, r0 + T); r++) {
					for (let c = c0; c < Math.min(g.cols - 1, c0 + T); c++) {
						if (inner && !(!coveredCell(g, inner, r, c))) continue;
						const p0 = r * g.cols + c;
						const [ p1, p2, p3 ] = [ p0 + 1, p0 + g.cols, p0 + g.cols + 1 ];
						for (const t of [ [ p0, p2, p1 ], [ p1, p2, p3 ] ]) {
							index.push(...t);
							if (g.lake[t[0]] || g.lake[t[1]] || g.lake[t[2]]) wet.push(...t);
							data.ponds.forEach((p, k) => {
								const e = g.west + c * g.step;
								const nn = g.north - r * g.step;
								if (e < p.box[0] - 60 || e > p.box[2] + 60 || nn < p.box[1] - 60 || nn > p.box[3] + 60) return;
								if (t.some((q) => g.h[q] < (p.level - 0.4) * UP)) ponds[k].push(...t);
							});
						}
						lo = Math.min(lo, g.h[p0], g.h[p3]);
						hi = Math.max(hi, g.h[p0], g.h[p3]);
					}
				}
				if (!index.length) continue;
				const geom = new THREE.BufferGeometry();
				for (const [ name, at ] of Object.entries(attrs)) geom.setAttribute(name, at);
				geom.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
				const [ xa, za ] = toXZ(g.west + c0 * g.step, g.north - r0 * g.step);
				const [ xb, zb ] = toXZ(g.west + Math.min(g.cols - 1, c0 + T) * g.step, g.north - Math.min(g.rows - 1, r0 + T) * g.step);
				const ball = new THREE.Box3(new THREE.Vector3(xa, lo, za), new THREE.Vector3(xb, hi, zb));
				geom.boundingBox = ball;
				geom.boundingSphere = ball.getBoundingSphere(new THREE.Sphere());
				const mesh = new THREE.Mesh(geom, groundMat);
				mesh.receiveShadow = high;
				mesh.castShadow = high && level < 3;
				(level < 3 ? meshes.near : meshes.far).push(mesh);
			}
		}
		wetTris.push(wet);
		ponds.forEach((p, k) => pondTris[k].push(p));
	}
	function coveredCell(g, inner, r, c) {
		const [ e, nn ] = [ g.west + (c + 0.5) * g.step, g.north - (r + 0.5) * g.step ];
		return e > inner.west && e < inner.west + (inner.cols - 1) * inner.step && nn < inner.north && nn > inner.north - (inner.rows - 1) * inner.step;
	}
	const ground = new THREE.Group();
	ground.add(...meshes.near, ...meshes.far, horizon());
	group.add(ground);

	// The country beyond the surveyed square, from the state's own coarse heights, so the view has a
	// skyline (Mount Shasta stands 65 km north of its lake). It starts on the square's edge.
	function horizon() {
		const g = all[3];
		const edge = [];
		const [ R, C ] = [ g.rows - 1, g.cols - 1 ];
		const skip = high ? 1 : 2;
		for (let c = 0; c < C; c += 1) edge.push([ 0, c ]);
		for (let r = 0; r < R; r += 1) edge.push([ r, C ]);
		for (let c = C; c > 0; c -= 1) edge.push([ R, c ]);
		for (let r = R; r > 0; r -= 1) edge.push([ r, 0 ]);
		const mid = [ (g.west + g.west + C * g.step) / 2, g.north - R * g.step / 2 ];
		const out = [ 0 ];
		for (let d = 0.35, k = 0; k < (high ? 26 : 16); k++, d *= high ? 1.19 : 1.36) out.push(out[k] + d);
		const [ rows, cols ] = [ out.length, edge.length ];
		const n = rows * cols;
		const o = { color: new Float32Array(n * 3), dry: new Float32Array(n * 3) };
		const pos = new Float32Array(n * 3);
		const cosLat = Math.cos(data.lat * Math.PI / 180) * 111320;
		edge.forEach(([ r, c ], i) => {
			const [ e0, n0 ] = [ g.west + c * g.step, g.north - r * g.step ];
			const h0 = g.h[r * g.cols + c] / UP;
			// Outward: straight off the sides, fanning round the corners.
			const [ hx, hy ] = [ C * g.step / 2, R * g.step / 2 ];
			let [ dx, dy ] = [ Math.sign(e0 - mid[0]) * Math.pow(Math.abs(e0 - mid[0]) / hx, 5), Math.sign(n0 - mid[1]) * Math.pow(Math.abs(n0 - mid[1]) / hy, 5) ];
			const l = Math.hypot(dx, dy) || 1;
			dx /= l;
			dy /= l;
			out.forEach((d, k) => {
				const j = k * cols + i;
				const [ e, nn ] = [ e0 + dx * d * 1000, n0 + dy * d * 1000 ];
				const [ x, z ] = toXZ(e, nn);
				const [ lon, lat ] = [ data.lon + e / cosLat, data.lat + nn / 111000 ];
				const far = Math.max(0, world.metresAt(lon, lat));
				const rough = (noise(x * 0.012, z * 0.012) - 0.47) * 2 + (noise(x * 0.05, z * 0.05) - 0.47);
				const t = smooth(0, 5, d);
				const m = Math.max(k ? 2 : -9, h0 + (far + rough * Math.min(260, 40 + far * 0.18) * smooth(120, 500, far) - h0) * t);
				pos.set([ x, m * UP, z ], j * 3);
				afar(x, z, m, lon);
				o.color.set([ a.r, a.g, a.b ], j * 3);
				o.dry.set([ b.r, b.g, b.b ], j * 3);
			});
		});
		const index = [];
		for (let k = 0; k < rows - 1; k++) {
			for (let i = 0; i < cols; i += k ? skip : 1) {
				const i1 = (i + (k ? skip : 1)) % cols;
				const [ p0, p1, p2, p3 ] = [ k * cols + i, k * cols + i1, (k + 1) * cols + i, (k + 1) * cols + i1 ];
				index.push(p0, p1, p2, p1, p3, p2);
			}
		}
		const geom = new THREE.BufferGeometry();
		geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
		geom.setAttribute("color", new THREE.BufferAttribute(o.color, 3));
		geom.setAttribute("colorDry", new THREE.BufferAttribute(o.dry, 3));
		geom.setAttribute("bare", new THREE.BufferAttribute(new Float32Array(n), 1));
		geom.setAttribute("lake", new THREE.BufferAttribute(new Float32Array(n).fill(-1), 1));
		geom.setIndex(index);
		geom.computeVertexNormals();
		const mesh = new THREE.Mesh(geom, groundMat);
		mesh.receiveShadow = false;
		return mesh;
	}

	// ---- The lake, and the other waters on the map. ----
	const uRefl = { uRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflLake: { value: -1 }, uReflOn: { value: 0 } };
	const lakeMat = (level, refl) => makeMaterial(THREE, shared, {
		uScale: { value: 0.9 }, uTintMix: { value: 0 }, uClip: { value: 0 }, uAlpha: { value: 0.985 }, uDeep: { value: new THREE.Color(0x134a66) }, uShallow: { value: new THREE.Color(0x276a7d) },
		uBed: { value: null }, uRows: { value: 1 }, uBedCells: { value: new THREE.Vector2(1, 1) }, uNoise: waterTex.uNoise, uWaves: waterTex.uWaves,
		...(refl ?? { uRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflLake: { value: -1 }, uReflOn: { value: 0 } }),
		uGold: { value: 0.5 }, uSand: { value: new THREE.Color(0xa69b7e) }, uFoamCol: { value: new THREE.Color(0xf0f7f8) },
		uLevel: { value: level }, uPool: { value: basin.P }, uPicked: { value: 0 }, uTint: { value: new THREE.Color(0) },
	}, true);
	const sheet = (tris, mat, bedOf) => {
		const pos = [];
		const bed = [];
		const index = [];
		tris.forEach((list, k) => {
			const g = all[k];
			const at = new Map();
			for (const i of list) {
				if (!at.has(i)) {
					at.set(i, bed.length);
					const [ x, z ] = toXZ(g.west + (i % g.cols) * g.step, g.north - Math.floor(i / g.cols) * g.step);
					pos.push(x, 0, z);
					bed.push(bedOf(g, i));
				}
				index.push(at.get(i));
			}
		});
		const geom = new THREE.BufferGeometry();
		geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
		geom.setAttribute("aBed", new THREE.Float32BufferAttribute(bed, 1));
		geom.setIndex(index);
		const mesh = new THREE.Mesh(geom, mat);
		mesh.frustumCulled = false;
		mesh.renderOrder = 2;
		return mesh;
	};
	// (behind the dam's face the ground lies low as well, but no lake water reaches it)
	const wallSide = (g, i) => {
		const [ u, v ] = basin.toLocal(...toXZ(g.west + (i % g.cols) * g.step, g.north - Math.floor(i / g.cols) * g.step));
		return u < basin.damU(v) - 0.12 && u > -12 && Math.abs(v) < basin.dam.halfWidth + 3;
	};
	const water = sheet(wetTris, lakeMat(basin.P, uRefl), (g, i) => (!g.lake[i] && wallSide(g, i) ? Math.max(g.h[i], basin.P + 0.03) : g.h[i]));
	const lakeU = water.material.uniforms;
	const waters = new THREE.Group();
	waters.add(water);
	const pondMats = data.ponds.map((p, k) => {
		// (the survey stops at these waters' surface: they are given some depth, so they do not read as shallows)
		const top = p.level * UP;
		const mesh = sheet(pondTris[k], lakeMat(top, null), (g, i) => (g.h[i] < top + 0.02 ? top - 0.8 : g.h[i]));
		mesh.material.uniforms.uPool.value = p.level * UP;
		waters.add(mesh);
		return mesh.material;
	});
	group.add(waters);

	// ---- The dam and its river. ----
	const near = { groundY, metresAt: () => 100, unproject: () => [ -121, 39 ], project: () => [ 0, 0 ], unitsPerKm: PER_KM };
	const dams = createDams(THREE, null, basins, near, quality, photo);
	dams.useLevels(levels);
	dams.foam.uniforms.uTime = shared.uTime;
	dams.foam.mesh.material.uniforms.uTime = shared.uTime;
	const lines = (pts) => pts.map(([ e, n ]) => toXZ(e, n));
	const info = dams.info.get(id);
	const toe = [ info.toePoint[0], info.toePoint[2] ];
	const down = land.course.filter(([ x, z ]) => basin.toLocal(x, z)[0] < basin.toLocal(...toe)[0] - 0.5).map(([ x, z ]) => [ x, z ]);
	// Where the river reaches the lake below (Lake Natoma), that lake's own water takes over; past it the river runs on.
	const mouth = down.findIndex(([ x, z ]) => pondAt(x, z));
	const on = [];
	if (mouth > 4) {
		let run = [];
		for (const p of down.slice(mouth + 1)) {
			if (!pondAt(...p)) run.push(p);
			else if (run.length) {
				on.push(run);
				run = [];
			}
		}
		on.push(run);
		down.length = mouth + 1;
	}
	const arms = data.arms.map((d) => lines(Array.from({ length: d.length / 2 }, (_, i) => [ d[i * 2], d[i * 2 + 1] ])));
	const outflow = createOutflow(THREE, basins, dams, near, shared, quality, { textures: waterTex, drawnGround: groundY, given: { out: [ toe, ...down ], in: arms, on: on.filter((r) => r.length > 8) } });
	group.add(dams.mesh, dams.foam.mesh, outflow.group);

	// ---- Trees. ----
	const trees = createSiteTrees(THREE, renderer, land, wood, { quality, perMetre: UNIT, squash: CLOSE_V });
	group.add(trees.group);

	// ---- Roads and towns. ----
	const towns = plan && createTowns(THREE, land, plan, { quality, taken, pondAt });
	if (towns) group.add(towns.group);

	group.scale.y = CLOSE_V;
	group.visible = false;
	const reflection = high ? createReflection(THREE, renderer, scene, uRefl, { objects: [ ...meshes.near, ...meshes.far, dams.mesh ], lights }) : null;
	const layers = { terrain: towns ? [ ground, towns.group ] : [ ground ], reservoirs: [ waters ], rivers: [ outflow.group ], forest: [ trees.group ], dams: [ dams.mesh, dams.foam.mesh ] };
	const state = { level: basin.P, share: 1 };

	return {
		id, group, towns, land, basin, basins, dams, outflow, trees, water, uniforms, data, state,
		perKm: PER_KM,
		scale: CLOSE_V,
		groundY,
		// The lake's height over a point where it covers the ground, else null.
		waterAt: (x, z) => (inLake(x, z) ? state.level : null),
		// One month's picture. share: how full the lake is (0..1, or null when not known).
		apply({ share, outlet, spill, dryness, gold }) {
			state.share = share;
			state.level = basin.levelFor(share);
			lakeU.uLevel.value = state.level;
			levels.image.data[0] = state.level;
			levels.needsUpdate = true;
			water.visible = share !== null && share > 0.003;
			uniforms.uDry.value = dryness;
			uniforms.uGold.value = gold;
			lakeU.uGold.value = gold;
			for (const m of pondMats) m.uniforms.uGold.value = gold;
			dams.setGold(gold);
			dams.foam.apply(dams.foam.spots.map((s) => (s.kind === "spill" ? spill : share === null || outlet <= 0 ? 0 : 0.35 + 0.65 * outlet)));
			outflow.apply([ outlet ], [ spill ]);
			outflow.setLevels([ state.level ]);
			outflow.setGold(gold);
			trees.setGold(gold);
		},
		setSky(preset, night) {
			uniforms.uNight.value = night;
			outflow.setNight(night);
			towns?.setNight(night);
			dams.foam.uniforms.uNight.value = night;
			for (const m of [ water.material, ...pondMats ]) {
				m.uniforms.uDeep.value.set(preset.deep);
				m.uniforms.uShallow.value.set(preset.shallow);
			}
			group.traverse((o) => {
				if (o.material?.isMeshStandardMaterial) o.material.envMapIntensity = preset.env ?? 0.5;
			});
		},
		setClouds: (v) => (uniforms.uCloud.value = v),
		setPicked: (on) => (lakeU.uPicked.value = on ? 1 : 0),
		setLayer: (name, on) => layers[name]?.forEach((o) => (o.visible = on)),
		reflect: (camera, dist, key) => reflection?.update(camera, dist === null ? null : { row: 0, y: state.level * CLOSE_V, dist }, key),
		update(camera, target, sunDir, ms) {
			dams.update(camera);
			towns?.update(camera);
			return trees.update(camera, target, sunDir, ms);
		},
		dispose() {
			reflection?.dispose();
			trees.dispose();
			towns?.dispose();
			group.traverse((o) => o.geometry?.dispose());
			group.parent?.remove(group);
		},
	};
}
