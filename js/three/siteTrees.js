// Trees on the real land round Shasta and Folsom (site.js): ponderosa-type conifers, grey pines, oaks
// and brush, made here from the leaf cards in foliage.js. Close to the camera they are those models.
// Further off each is one flat picture of its own model, taken from the side, from half above and from
// high above, and shown by where the camera stands; so a wood seen from above is made of real crowns,
// not of balls. Each square kilometre is one draw call.
import { foliageTexture, leafyTree, needleTree } from "./foliage.js";
import { hash2 } from "./world.js";

const CELL = 8; // one kilometre, in scene units
const REACH = 62; // beyond this the ground's own colour stands for the wood
const NEAR = 2.3; // models inside this, pictures outside it
const PER_CELL = 9000; // places a tree may stand in one cell
const TILE = 128;
const LOOKS = [ 8, 38, 76 ]; // degrees above the level the pictures are taken from
// How much a tree grows with distance, as fewer of them are drawn.
const GROW = "(1.0 + 0.35 * smoothstep(8.0, 16.0, d) + 0.65 * smoothstep(16.0, 34.0, d) + 0.7 * smoothstep(34.0, 60.0, d))";
const smooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};
const grow = (d) => 1 + 0.35 * smooth(8, 16, d) + 0.65 * smooth(16, 34, d) + 0.7 * smooth(34, 60, d);

const BARK = [ 0.085, 0.06, 0.042 ];
const GREY_BARK = [ 0.11, 0.095, 0.08 ];

// Shade inside a crown: a leaf card is darker the more of the crown hangs over it, and no two cards are
// quite one green, so a tree is made of masses with gaps between them.
function deepen(g, reach, seed) {
	const [ p, n, c ] = [ g.attributes.position, g.attributes.normal, g.attributes.color ];
	const cards = [];
	for (let q = 0; q < p.count; q += 6) {
		if (Math.abs(n.getY(q) - 0.2) < 1e-5) continue; // (the trunk's sides)
		const mid = [ 0, 0, 0 ];
		for (const k of [ 0, 1, 2, 5 ]) mid.forEach((_, a) => (mid[a] += p.array[(q + k) * 3 + a] / 4));
		cards.push([ q, ...mid ]);
	}
	for (const [ q, x, y, z ] of cards) {
		let over = 0;
		for (const [ , a, b, d ] of cards) if (b > y + 0.03) over += Math.max(0, 1 - Math.hypot(a - x, d - z) / reach) * Math.min(1, (b - y) * 5);
		const s = (0.42 + 0.95 * Math.exp(-over * 0.5)) * (0.78 + 0.44 * hash2(q, seed));
		for (let i = q * 3; i < (q + 6) * 3; i++) c.array[i] *= s;
	}
	return g;
}

// height: of the model in its own units; metres: how tall the tree stands; half: half the picture's side.
export function treeModels(THREE) {
	const lin = (hex) => new THREE.Color(hex).toArray();
	const lobes = (list, seed, n, spread, low, high, r) => {
		const out = list.slice();
		for (let k = 0; k < n; k++) {
			const a = k * 2.4 + hash2(seed, k) * 1.2;
			const q = Math.sqrt((k + 0.5) / n) * spread * (0.75 + 0.5 * hash2(seed, k + 40));
			out.push([ Math.cos(a) * q, low + (high - low) * (1 - (q / spread) ** 2 * 0.8) * (0.65 + 0.35 * hash2(seed, k + 80)), Math.sin(a) * q * 0.86, r * (0.72 + 0.6 * hash2(seed, k + 120)) ]);
		}
		return out;
	};
	const pine = (seed) => needleTree(THREE, { height: 1.7, crown: lin(0x50643c), seed, whorls: 15 });
	// Grey (foothill) pine: a trunk that forks low into two or three leaning ones, each with thin, open,
	// blue-grey foliage near its top.
	const grey = (seed) => {
		const stems = [ [ 0.16, 0.05 ], [ -0.17, 0.1 ], [ 0.03, -0.19 ] ].slice(0, 2 + (seed % 2)).map(([ a, b ], i) => [ a, b, 1.35 - 0.22 * i ]);
		const ls = [];
		stems.forEach(([ a, b, h ], i) => {
			for (let k = 0; k < 14; k++) {
				const y = h * (0.36 + 0.64 * k / 13);
				const t = hash2(seed * 7 + i, k) * 6.28;
				const out = 0.18 * (1 - 0.6 * k / 13);
				ls.push([ a * y + Math.cos(t) * out, y, b * y + Math.sin(t) * out, 0.075 + 0.045 * hash2(seed + i, k + 9) ]);
			}
		});
		return leafyTree(THREE, { lobes: ls, squash: 0.62, trunk: stems.map(([ a, b, h ]) => [ 0.035, 0.012, h * 0.95, GREY_BARK, [ a, b ] ]), crown: lin(0x6d7b5a), seed, cards: 3 });
	};
	// Blue and live oak: low and broad, the crown in uneven masses with gaps.
	const oak = (seed) => leafyTree(THREE, {
		lobes: lobes([ [ 0.05, 0.62, 0.02, 0.24 ] ], seed, 36, 0.54, 0.34, 0.84, 0.125), squash: 0.8,
		trunk: [ [ 0.05, 0.032, 0.42, BARK ], [ 0.03, 0.014, 0.66, BARK, [ 0.42, 0.2 ] ], [ 0.03, 0.012, 0.62, BARK, [ -0.4, -0.25 ] ] ], crown: lin(seed % 2 ? 0x5d6e3b : 0x4f6433), seed, cards: 3,
	});
	// Manzanita, scrub oak and toyon: a low spread of stems and leaf.
	const brush = (seed) => leafyTree(THREE, { lobes: lobes([], seed, 20, 0.6, 0.1, 0.44, 0.12), squash: 0.7, trunk: [ [ 0.02, 0.01, 0.2, BARK ] ], crown: lin(0x66703f), seed, cards: 3 });
	return [
		{ name: "ponderosa", make: pine, height: 1.7, metres: 27, half: 0.9, crown: 0.11 },
		{ name: "grey pine", make: grey, height: 1.45, metres: 18, half: 0.8, crown: 0.13 },
		{ name: "oak", make: oak, height: 1, metres: 11.5, half: 0.78, crown: 0.2 },
		{ name: "brush", make: brush, height: 0.55, metres: 3.4, half: 0.74, crown: 0.2 },
	];
}

// land: siteLand.js; wood(x, z, y): { cover 0..1, share: [ponderosa, grey pine, oak, brush] } at a point.
export function createSiteTrees(THREE, renderer, land, wood, { quality, perMetre, squash }) {
	const high = quality === "high";
	const models = treeModels(THREE);
	const leaves = foliageTexture(THREE);
	const variants = 2;
	const cols = models.length * variants;
	const geoms = models.map((m) => Array.from({ length: variants }, (_, k) => deepen(m.make(3 + k * 4), m.crown, k)));

	// ---- The pictures. ----
	const sheet = new THREE.WebGLRenderTarget(cols * TILE, LOOKS.length * TILE, { minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, encoding: THREE.sRGBEncoding });
	sheet.texture.anisotropy = 4;
	{
		const scene = new THREE.Scene();
		// Lit softly from above, so each crown has a bright top and a shaded underside of its own.
		const mat = new THREE.ShaderMaterial({
			uniforms: { map: { value: leaves } }, side: THREE.DoubleSide,
			vertexShader: "attribute vec3 color; varying vec2 vUv; varying vec3 vC; varying float vL; void main() { vUv = uv; vC = color; vL = normal.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
			fragmentShader: "uniform sampler2D map; varying vec2 vUv; varying vec3 vC; varying float vL; void main() { vec4 t = texture2D(map, vUv); if (t.a < 0.42) discard; float v = t.r / 0.4; gl_FragColor = vec4(vC * t.r * mix(0.7, 1.35, smoothstep(0.1, 0.9, v)) * (0.4 + 0.42 * smoothstep(-0.3, 0.95, vL)), 1.0); }",
		});
		const mesh = new THREE.Mesh(geoms[0][0], mat);
		scene.add(mesh);
		const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20);
		const old = { c: renderer.getClearColor(new THREE.Color()), a: renderer.getClearAlpha(), target: renderer.getRenderTarget(), auto: renderer.autoClear, tone: renderer.toneMapping };
		renderer.toneMapping = THREE.NoToneMapping;
		renderer.setRenderTarget(sheet);
		renderer.setClearColor(0x3c4a2c, 0);
		renderer.clear();
		renderer.autoClear = false;
		models.forEach((m, t) => geoms[t].forEach((g, k) => LOOKS.forEach((deg, row) => {
			mesh.geometry = g;
			const a = deg * Math.PI / 180;
			[ cam.left, cam.right, cam.top, cam.bottom ] = [ -m.half, m.half, m.half, -m.half ];
			cam.position.set(0, m.height / 2 + Math.sin(a) * 6, Math.cos(a) * 6);
			cam.lookAt(0, m.height / 2, 0);
			cam.updateProjectionMatrix();
			sheet.viewport.set((t * variants + k) * TILE + 1, row * TILE + 1, TILE - 2, TILE - 2);
			renderer.setRenderTarget(sheet);
			renderer.render(scene, cam);
		})));
		sheet.viewport.set(0, 0, cols * TILE, LOOKS.length * TILE);
		renderer.setRenderTarget(old.target);
		renderer.setClearColor(old.c, old.a);
		renderer.autoClear = old.auto;
		renderer.toneMapping = old.tone;
		mat.dispose();
	}

	const own = { uCam: { value: new THREE.Vector3() }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uNear: { value: high ? NEAR : 0 }, uGoldT: { value: 0.5 }, uSizes: { value: models.map((m) => new THREE.Vector2(m.height, m.half)) } };
	const HEAD = `#include <common>
attribute vec4 aTree;
attribute vec3 aLook;
uniform vec3 uCam;
uniform vec3 uSun;
uniform float uNear;
uniform vec2 uSizes[${models.length}];
varying vec2 vTile;
varying vec2 vCorner;
varying vec3 vTint;
vec3 treeAt;
vec3 treeRight;
vec3 treeUp;
float treeHalf;`;
	const PLACE = `
	{
		int kind = int(aLook.x + 0.01);
		vec2 size = uSizes[kind];
		vec4 foot = modelMatrix * vec4(aTree.xyz, 1.0);
		float d = distance(foot.xyz, uCam);
		float s = aTree.w * ${GROW} * step(uNear, d);
		treeHalf = size.y * s;
		treeAt = foot.xyz + vec3(0.0, size.x * 0.5 * s, 0.0);
		treeRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
		treeUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
		// How steeply the camera (or, for shadows, the sun) looks down on it picks the picture.
		float el = degrees(asin(clamp(viewMatrix[1][2], -1.0, 1.0))) + (aLook.y - 0.5) * 8.0;
		float row = el < 23.0 ? 0.0 : el < 57.0 ? 1.0 : 2.0;
		float turn = aLook.y > 0.5 ? 1.0 : -1.0;
		float col = float(kind * ${variants}) + step(0.5, fract(aLook.y * 7.3));
		vTile = (vec2(col, row) + vec2(position.x * turn, position.y) * 0.492 + 0.5) / vec2(${cols.toFixed(1)}, ${LOOKS.length.toFixed(1)});
		vCorner = position.xy;
		// No two crowns are quite one width; seen from above each is also turned its own way.
		treeRight *= 0.82 + 0.4 * fract(aLook.y * 11.3);
		if (row > 1.5) {
			float a = aLook.y * 43.0;
			vec3 across = treeRight * cos(a) + treeUp * sin(a);
			treeUp = treeUp * cos(a) - treeRight * sin(a);
			treeRight = across;
			vCorner = mat2(cos(a), sin(a), -sin(a), cos(a)) * position.xy;
		}
		vTint = vec3(aLook.z, float(kind), aLook.y);
	}`;
	const AT = "vec4 mvPosition = viewMatrix * vec4(treeAt + (treeRight * position.x + treeUp * position.y) * treeHalf, 1.0);\n	gl_Position = projectionMatrix * mvPosition;";
	const CUT = `
	vec4 pic = texture2D(map, vTile);
	// (far off, a picture's cut-out is kept as full as it is close up)
	vec2 pw = fwidth(vTile) * vec2(${(cols * TILE).toFixed(1)}, ${(LOOKS.length * TILE).toFixed(1)});
	// (the empty part of a picture is black, so its edge is brought back to the leaves' own colour)
	pic.rgb /= max(pic.a, 0.05);
	pic.a *= 1.0 + 0.42 * max(0.0, log2(max(pw.x, pw.y)));
	if (pic.a < 0.4) discard;`;
	const mat = new THREE.MeshStandardMaterial({ map: sheet.texture, roughness: 0.94, metalness: 0 });
	mat.onBeforeCompile = (sh) => {
		Object.assign(sh.uniforms, own);
		sh.vertexShader = sh.vertexShader.replace("#include <common>", HEAD)
			.replace("#include <begin_vertex>", `${PLACE}\nvec3 transformed = position;`)
			.replace("#include <project_vertex>", AT)
			.replace("#include <worldpos_vertex>", "vec4 worldPosition = vec4(treeAt + uSun * treeHalf * 1.15, 1.0);");
		sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vTile;\nvarying vec2 vCorner;\nvarying vec3 vTint;\nuniform float uGoldT;")
			.replace("#include <map_fragment>", `${CUT}
	diffuseColor.rgb *= pic.rgb * (0.72 + 0.56 * vTint.x);
	// No two trees are quite one green; oaks and brush turn duller and browner through a dry summer.
	diffuseColor.rgb *= mix(vec3(1.0), vec3(1.16, 1.02, 0.82), fract(vTint.z * 5.1) * 0.6);
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1))) * vec3(1.22, 1.02, 0.66), step(1.5, vTint.y) * uGoldT * 0.4);`)
			.replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vec3(vCorner.x * 1.15, vCorner.y * 0.75 + 0.35, 0.8));\n	vec3 geometryNormal = normal;");
	};
	const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: sheet.texture, alphaTest: 0.4 });
	depth.onBeforeCompile = (sh) => {
		Object.assign(sh.uniforms, own);
		sh.vertexShader = sh.vertexShader.replace("#include <common>", HEAD).replace("#include <begin_vertex>", `${PLACE}\nvec3 transformed = position;`).replace("#include <project_vertex>", AT);
		sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vTile;").replace("#include <map_fragment>", CUT);
	};

	const group = new THREE.Group();
	const quad = new THREE.BufferAttribute(new Float32Array([ -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0 ]), 3);
	const quadN = new THREE.BufferAttribute(new Float32Array([ 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1 ]), 3);
	const quadUv = new THREE.BufferAttribute(new Float32Array([ 0, 0, 1, 0, 1, 1, 0, 1 ]), 2);
	const quadIx = new THREE.BufferAttribute(new Uint16Array([ 0, 1, 2, 0, 2, 3 ]), 1);
	const cells = new Map();
	const TIERS = high ? [ 0.12, 0.34, 1 ] : [ 0.07, 0.2, 0.42 ];
	const reach = high ? REACH : 34;
	const [ x0, z1 ] = land.toXZ(land.box[0], land.box[1]);
	const [ x1, z0 ] = land.toXZ(land.box[2], land.box[3]);

	// The trees of one cell, the first `share` of its places: they follow an even, unordered scatter, so
	// any first part of them covers the cell.
	function* plant(cell, share) {
		const total = Math.floor(PER_CELL * share);
		const at = [];
		const look = [];
		for (let k = 0; k < total; k++) {
			if (k % 160 === 159) yield;
			const x = (cell.i + (0.5 + k * 0.7548776662) % 1) * CELL;
			const z = (cell.j + (0.5 + k * 0.5698402910) % 1) * CELL;
			if (x < x0 + 0.3 || x > x1 - 0.3 || z < z0 + 0.3 || z > z1 - 0.3) continue;
			const y = land.groundY(x, z);
			const w = wood(x, z, y);
			const [ h1, h2, h3 ] = [ hash2(k + cell.i * 977, cell.j * 31 + 1), hash2(k + cell.i * 977, cell.j * 31 + 2), hash2(k + cell.i * 977, cell.j * 31 + 3) ];
			if (h1 >= w.cover) continue;
			let kind = 0;
			for (let q = h2 * w.share.reduce((a, b) => a + b, 0); kind < 3 && q >= w.share[kind]; kind++) q -= w.share[kind];
			const m = models[kind];
			at.push(x, y - 0.012, z, m.metres * perMetre / m.height * (0.62 + 0.66 * h3 * (0.6 + 0.4 * hash2(k, 9))));
			look.push(kind, hash2(k * 3 + 1, cell.i + 5 * cell.j), hash2(k * 5 + 2, cell.i * 3 + cell.j));
		}
		cell.next = { at: new Float32Array(at), look: new Float32Array(look), share };
	}
	function dress(cell) {
		const { at, look, share } = cell.next;
		cell.next = null;
		cell.share = share;
		cell.at = at;
		cell.look = look;
		cell.n = at.length / 4;
		if (cell.mesh) {
			group.remove(cell.mesh);
			cell.mesh.geometry.dispose();
			cell.mesh = null;
		}
		if (!cell.n) return;
		const g = new THREE.InstancedBufferGeometry();
		g.setAttribute("position", quad);
		g.setAttribute("normal", quadN);
		g.setAttribute("uv", quadUv);
		g.setIndex(quadIx);
		g.setAttribute("aTree", new THREE.InstancedBufferAttribute(at, 4));
		g.setAttribute("aLook", new THREE.InstancedBufferAttribute(look, 3));
		g.instanceCount = cell.n;
		const [ cx, cz ] = [ (cell.i + 0.5) * CELL, (cell.j + 0.5) * CELL ];
		g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, land.groundY(cx, cz), cz), CELL * 1.6);
		const mesh = new THREE.Mesh(g, mat);
		mesh.name = "site-trees";
		mesh.customDepthMaterial = depth;
		mesh.receiveShadow = high;
		cell.mesh = mesh;
		group.add(mesh);
	}

	// ---- Models round the camera. ----
	const MOST = 420;
	const nearMat = new THREE.MeshStandardMaterial({ map: leaves, vertexColors: true, alphaTest: 0.38, side: THREE.DoubleSide, roughness: 0.92 });
	nearMat.onBeforeCompile = (sh) => {
		sh.fragmentShader = sh.fragmentShader.replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal + 0.45 * (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);\nvec3 geometryNormal = normal;");
	};
	const nearMeshes = !high ? [] : geoms.map((vs) => vs.map((g) => {
		const m = new THREE.InstancedMesh(g, nearMat, MOST);
		m.setColorAt(0, new THREE.Color(1, 1, 1));
		m.count = 0;
		m.frustumCulled = false;
		m.castShadow = m.receiveShadow = true;
		m.name = "site-trees-near";
		group.add(m);
		return m;
	}));
	const placed = new THREE.Vector3(1e9, 0, 0);
	const M = new THREE.Matrix4();
	const Q = new THREE.Quaternion();
	const S = new THREE.Vector3();
	const T = new THREE.Vector3();
	const Y = new THREE.Vector3(0, 1, 0);
	const tint = new THREE.Color();
	function models3d(cam) {
		if (!high) return;
		const moved = placed.distanceTo(cam) > 0.25;
		if (!moved && !models3d.stale) return;
		placed.copy(cam);
		models3d.stale = false;
		const counts = nearMeshes.map((v) => v.map(() => 0));
		const R = NEAR + 0.3;
		for (let i = Math.floor((cam.x - R) / CELL); i <= Math.floor((cam.x + R) / CELL); i++) {
			for (let j = Math.floor((cam.z - R) / CELL); j <= Math.floor((cam.z + R) / CELL); j++) {
				const c = cells.get(`${i},${j}`);
				if (!c?.at) continue;
				for (let k = 0; k < c.n; k++) {
					const [ x, y, z, s ] = [ c.at[k * 4], c.at[k * 4 + 1], c.at[k * 4 + 2], c.at[k * 4 + 3] ];
					if (Math.abs(x - cam.x) > R || Math.abs(z - cam.z) > R || Math.hypot(x - cam.x, y * squash - cam.y, z - cam.z) > R) continue;
					const kind = c.look[k * 3];
					const v = (c.look[k * 3 + 1] * 7.3) % 1 >= 0.5 ? 1 : 0;
					const n = counts[kind][v];
					if (n >= MOST) continue;
					M.compose(T.set(x, y, z), Q.setFromAxisAngle(Y, c.look[k * 3 + 1] * 6.28), S.set(s, s / squash, s));
					const m = nearMeshes[kind][v];
					m.setMatrixAt(n, M);
					const g = (0.72 + 0.56 * c.look[k * 3 + 2]) * (kind === 1 ? 1.35 : 1);
					m.setColorAt(n, tint.setRGB(g * 0.8, g * 0.69, g * 0.7));
					counts[kind][v]++;
				}
			}
		}
		nearMeshes.forEach((vs, t) => vs.forEach((m, v) => {
			m.count = counts[t][v];
			m.visible = m.count > 0;
			m.instanceMatrix.needsUpdate = true;
			m.instanceColor.needsUpdate = true;
		}));
	}

	let job = null;
	const cam = own.uCam.value;
	function update(camera, target, sunDir, ms = 3) {
		cam.copy(camera.position);
		own.uSun.value.copy(sunDir);
		const [ ci, cj ] = [ Math.floor(cam.x / CELL), Math.floor(cam.z / CELL) ];
		const R = Math.ceil(reach / CELL);
		let want = null;
		const view = cam.distanceTo(target);
		for (const c of cells.values()) if (c.mesh) c.mesh.visible = false;
		for (let i = ci - R; i <= ci + R; i++) {
			for (let j = cj - R; j <= cj + R; j++) {
				const [ mx, mz ] = [ (i + 0.5) * CELL, (j + 0.5) * CELL ];
				if (mx < x0 - CELL || mx > x1 + CELL || mz < z0 - CELL || mz > z1 + CELL) continue;
				const flat = Math.max(0, Math.hypot(mx - cam.x, mz - cam.z) - CELL * 0.6);
				const d = Math.hypot(flat, Math.max(0, cam.y - 2));
				if (d > reach) continue;
				const key = `${i},${j}`;
				let c = cells.get(key);
				if (!c) cells.set(key, c = { i, j, key, share: 0, n: 0, mesh: null });
				const keep = TIERS[2] / grow(d) ** 2 * (1 - smooth(reach * 0.72, reach, d) * 0.95);
				const tier = TIERS.find((t) => t >= keep) ?? TIERS[2];
				if (c.share < tier * 0.99) {
					// Nearest first, those round the point looked at before the rest.
					const rank = Math.hypot(mx - target.x, mz - target.z) * 0.6 + d * 0.4;
					if (!want || rank < want.rank) want = { c, tier, rank };
				}
				if (c.mesh) {
					c.mesh.visible = true;
					c.mesh.geometry.instanceCount = Math.max(1, Math.min(c.n, Math.ceil(c.n * keep / c.share)));
					c.mesh.castShadow = high && Math.hypot(mx - target.x, mz - target.z) < Math.max(8, view * 0.75) + CELL * 0.7 && d < 34;
				}
			}
		}
		const t0 = performance.now();
		while (performance.now() - t0 < ms) {
			if (!job) {
				if (!want) break;
				job = { cell: want.c, steps: plant(want.c, want.tier) };
				want = null;
			}
			if (job.steps.next().done) {
				dress(job.cell);
				job = null;
				models3d.stale = true;
			}
		}
		models3d(cam);
		return !job && !want;
	}

	return {
		group, update, models: models.map((m) => m.name),
		setGold: (v) => (own.uGoldT.value = v),
		setEnv(v) {
			mat.envMapIntensity = nearMat.envMapIntensity = v;
		},
		// For tests: every tree planted so far, as [x, height of its foot, z, kind].
		list() {
			const out = [];
			for (const c of cells.values()) for (let k = 0; k < c.n; k++) out.push([ c.at[k * 4], c.at[k * 4 + 1], c.at[k * 4 + 2], c.look[k * 3] ]);
			return out;
		},
		nearCount: () => nearMeshes.flat().reduce((a, m) => a + m.count, 0),
		dispose() {
			for (const c of cells.values()) c.mesh?.geometry.dispose();
			geoms.flat().forEach((g) => g.dispose());
			nearMeshes.flat().forEach((m) => m.dispose());
			[ mat, depth, nearMat, leaves, sheet ].forEach((o) => o.dispose());
		},
	};
}
