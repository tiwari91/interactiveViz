// Riparian trees and boulders along the river banks. Conifers are tiered, tapered crowns on a
// trunk; broadleaf trees are clumps of irregular lobes. Both are vertex-shaded darker below,
// sit on a soft contact shadow, grow only where the ground is vegetated, crowd the water's
// edge in groves, and shrink away with distance so the state overview never shows dots.
//
// Size: the dams are drawn some way over true scale, so trees are too, but well below them (a big
// pine is about a tenth of a big dam's length across the screen, not the size of its wall). They
// ease toward true scale at street level and grow a little with distance, so a tree never gets
// thinner than a pixel and shimmers.
//
// Only what is near is drawn: the trees live in square cells, each with its own instanced meshes,
// which are culled by the view and by distance. Where each grove stands is worked out at the start;
// its trees are placed when the browser is idle, or when the camera comes near first.
import { fbm, hash2 } from "./world.js";
import { vegetation } from "./terrain.js";
import { regionOf } from "./regions.js";
import { CLOSE_V } from "./basins.js";
import { foliageTexture, grassTuft, leafyTree, needleTree } from "./foliage.js";

// Trees shrink to nothing between these distances (nearer on Low quality).
const FADE = { high: [ 70, 125 ], low: [ 42, 80 ] };
const PLAIN = 26; // beyond this distance a cell's trees use their plain, few-sided shapes
const SHADE = 30; // and beyond this one they cast no shadow

// Merge non-indexed geometries, colouring each part (darker toward its own base).
function merge(THREE, parts) {
	const pos = [];
	const nrm = [];
	const col = [];
	const c = new THREE.Color();
	for (const { geom, color, shade = 0.45, round = null } of parts) {
		// Smooth normals: shared across faces of an indexed part, or pointing out from a lobe's
		// centre, so crowns read as soft rounded masses rather than facets.
		if (geom.index) geom.computeVertexNormals();
		const g = geom.index ? geom.toNonIndexed() : geom;
		if (round) {
			const pp = g.attributes.position;
			const nn = new Float32Array(pp.count * 3);
			for (let i = 0; i < pp.count; i++) {
				const dx = pp.getX(i) - round[0];
				const dy = (pp.getY(i) - round[1]) * 0.8 + 0.12;
				const dz = pp.getZ(i) - round[2];
				const l = Math.hypot(dx, dy, dz) || 1;
				nn.set([ dx / l, dy / l, dz / l ], i * 3);
			}
			g.setAttribute("normal", new THREE.BufferAttribute(nn, 3));
		} else if (!geom.index) g.computeVertexNormals();
		g.computeBoundingBox();
		const { min, max } = g.boundingBox;
		const p = g.attributes.position;
		const n = g.attributes.normal;
		for (let i = 0; i < p.count; i++) {
			pos.push(p.getX(i), p.getY(i), p.getZ(i));
			nrm.push(n.getX(i), n.getY(i), n.getZ(i));
			// Self-shading: lower and downward-facing parts of a crown are darker.
			const h = (p.getY(i) - min.y) / Math.max(1e-6, max.y - min.y);
			const k = 1 - shade + shade * (0.55 * h + 0.45 * (n.getY(i) * 0.5 + 0.5));
			// Leaf-clump mottling so a crown is never one flat colour.
			c.set(color).multiplyScalar(k * (0.82 + 0.36 * hash2(Math.round(p.getX(i) * 53), Math.round((p.getY(i) + p.getZ(i)) * 61))));
			col.push(c.r, c.g, c.b);
		}
	}
	const out = new THREE.BufferGeometry();
	out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	out.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
	out.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
	return out;
}

function jitter(geom, amount, seed) {
	const p = geom.attributes.position;
	for (let i = 0; i < p.count; i++) {
		const x = p.getX(i);
		const y = p.getY(i);
		const z = p.getZ(i);
		const k = 1 + (hash2(Math.round(x * 97) + seed, Math.round((y + z) * 89)) - 0.5) * amount;
		p.setXYZ(i, x * k, y * (1 + (k - 1) * 0.5), z * k);
	}
	return geom;
}

function conifer(THREE) {
	const parts = [];
	const trunk = new THREE.CylinderGeometry(0.045, 0.085, 0.56, 6);
	trunk.translate(0, 0.28, 0);
	parts.push({ geom: trunk, color: 0x4b3523, shade: 0.35 });
	// Five staggered, slightly asymmetric bough tiers for an organic Sierra pine/fir silhouette.
	[
		[ 0.4, 0.5, 0.2, 0.015, -0.01, 0x22392a ],
		[ 0.34, 0.48, 0.44, -0.012, 0.014, 0x27402b ],
		[ 0.27, 0.46, 0.7, 0.01, 0.012, 0x2d4930 ],
		[ 0.19, 0.44, 0.94, -0.008, -0.01, 0x345236 ],
		[ 0.1, 0.42, 1.18, 0.0, 0.0, 0x3d5c3c ],
	].forEach(([ r, h, y, ox, oz, col ], k) => {
		const g = jitter(new THREE.ConeGeometry(r, h, 9, 1), 0.3, k * 17 + 3);
		g.rotateY(k * 0.65);
		g.translate(ox, y + h / 2, oz);
		parts.push({ geom: g, color: col, shade: 0.58 });
	});
	return merge(THREE, parts);
}

// The same trees seen from far off, where one is a few pixels tall: a handful of faces each.
function plainConifer(THREE) {
	const parts = [ [ 0.4, 0.95, 0.18, 0x25402a ], [ 0.26, 0.95, 0.66, 0x31502f ] ].map(([ rad, h, y, color ]) => {
		const geom = new THREE.ConeGeometry(rad, h, 5, 1, true);
		geom.translate(0, y + h / 2, 0);
		return { geom, color, shade: 0.55 };
	});
	return merge(THREE, parts);
}

function plainCrown(THREE, color, y, w, h) {
	const geom = jitter(new THREE.IcosahedronGeometry(1, 0), 0.3, 7);
	geom.scale(w, h, w);
	geom.translate(0, y, 0);
	return merge(THREE, [ { geom, color, shade: 0.6, round: [ 0, y, 0 ] } ]);
}

function broadleaf(THREE, detail = 0) {
	const parts = [];
	const trunk = new THREE.CylinderGeometry(0.05, 0.08, 0.42, 5);
	trunk.translate(0, 0.21, 0);
	parts.push({ geom: trunk, color: 0x4f3a28, shade: 0.3 });
	// A clump of overlapping lobes of different sizes.
	[ [ 0, 0.68, 0, 0.36 ], [ 0.22, 0.58, 0.08, 0.27 ], [ -0.18, 0.6, -0.12, 0.29 ], [ 0.05, 0.86, -0.08, 0.25 ], [ -0.08, 0.55, 0.2, 0.24 ], [ 0.16, 0.78, -0.16, 0.22 ], [ -0.2, 0.8, 0.1, 0.21 ] ].forEach(([ x, y, z, r ], k) => {
		// Low-poly lobes (20 faces each): the clump shape carries the look, not the facets.
		const g = jitter(new THREE.IcosahedronGeometry(r, detail), detail ? 0.35 : 0.3, k * 31 + 5);
		g.scale(1, 0.85, 1);
		g.translate(x, y, z);
		parts.push({ geom: g, color: 0x4d6a34, shade: 0.6, round: [ x, y, z ] });
	});
	return merge(THREE, parts);
}

// A spreading oak: short trunk, a wide, flattish crown of lobes (blue oak, live oak).
function oak(THREE) {
	const parts = [];
	const trunk = new THREE.CylinderGeometry(0.06, 0.1, 0.38, 5);
	trunk.translate(0, 0.19, 0);
	parts.push({ geom: trunk, color: 0x4a3a2c, shade: 0.3 });
	[ [ 0, 0.56, 0, 0.32 ], [ 0.3, 0.5, 0.08, 0.25 ], [ -0.28, 0.5, -0.06, 0.26 ], [ 0.06, 0.6, 0.3, 0.23 ], [ -0.08, 0.52, -0.3, 0.24 ], [ 0.22, 0.6, -0.22, 0.2 ], [ -0.22, 0.6, 0.2, 0.2 ] ].forEach(([ x, y, z, r ], k) => {
		const g = jitter(new THREE.IcosahedronGeometry(r, 0), 0.3, k * 17 + 3);
		g.scale(1, 0.7, 1);
		g.translate(x, y, z);
		parts.push({ geom: g, color: 0xa0a0a0, shade: 0.6, round: [ x, y, z ] });
	});
	return merge(THREE, parts);
}

// A willow thicket: several thin stems under upright, narrow lobes, low and bushy.
function willow(THREE) {
	const parts = [];
	for (const [ x, z, lean ] of [ [ 0.05, 0, 0.1 ], [ -0.07, 0.05, -0.12 ], [ 0.02, -0.08, 0.06 ] ]) {
		const st = new THREE.CylinderGeometry(0.02, 0.03, 0.36, 4);
		st.translate(0, 0.18, 0);
		st.rotateZ(lean);
		st.translate(x, 0, z);
		parts.push({ geom: st, color: 0x5a4a32, shade: 0.3 });
	}
	[ [ 0, 0.42, 0, 0.2 ], [ 0.14, 0.36, 0.06, 0.17 ], [ -0.13, 0.38, -0.05, 0.18 ], [ 0.03, 0.56, 0.02, 0.15 ], [ -0.05, 0.32, 0.15, 0.16 ], [ 0.08, 0.34, -0.15, 0.15 ] ].forEach(([ x, y, z, r ], k) => {
		const g = jitter(new THREE.IcosahedronGeometry(r, 0), 0.3, k * 23 + 9);
		g.scale(0.85, 1.35, 0.85);
		g.translate(x, y, z);
		parts.push({ geom: g, color: 0xa0a0a0, shade: 0.55, round: [ x, y, z ] });
	});
	return merge(THREE, parts);
}

// Species: which mesh draws it, its crown colour, and its shape ranges (scale, width, height).
// Instance colours are the crown colour over the mesh's own crown colour, so trunks stay brown.
const SPECIES = {
	ponderosa: { mesh: "conifer", crown: 0x3a5c3a, sc: [ 0.7, 1.1 ], w: [ 0.7, 0.9 ], h: [ 1.25, 1.7 ] },
	grayPine: { mesh: "conifer", crown: 0x66755c, sc: [ 0.55, 0.8 ], w: [ 0.45, 0.6 ], h: [ 1.1, 1.45 ] },
	blackOak: { mesh: "broad", crown: 0x55703a, sc: [ 0.5, 0.9 ], w: [ 0.95, 1.3 ], h: [ 0.85, 1.05 ] },
	cottonwood: { mesh: "broad", crown: 0x66803a, sc: [ 0.65, 1.1 ], w: [ 0.85, 1.1 ], h: [ 1.15, 1.45 ] },
	liveOak: { mesh: "oak", crown: 0x3e5530, sc: [ 0.55, 0.95 ], w: [ 1.0, 1.35 ], h: [ 0.8, 1.0 ] },
	blueOak: { mesh: "oak", crown: 0x7b876a, sc: [ 0.5, 0.85 ], w: [ 0.95, 1.25 ], h: [ 0.8, 1.0 ] },
	willow: { mesh: "willow", crown: 0x74844a, sc: [ 0.55, 0.95 ], w: [ 0.9, 1.3 ], h: [ 0.9, 1.2 ] },
};
const SHRUBS = {
	chaparral: { crown: 0x4f5c34, sc: [ 0.3, 0.55 ] },
	sage: { crown: 0x99a088, sc: [ 0.22, 0.4 ] },
	brush: { crown: 0x5f7038, sc: [ 0.22, 0.42 ] },
};

// Instances shrink to nothing between `near` and `far` from the camera.
// Trees keep their shape when the land's vertical scale changes with zoom (view3d).
const unsquash = { value: 1 };
// Leaf cards: lit as one round crown from both sides (three.js would turn the back faces' normals into
// the tree, which paints them black), and their cut-out kept as full from far off as it is close up.
function leafyShader(mat) {
	const before = mat.onBeforeCompile;
	const key = mat.customProgramCacheKey?.() ?? "";
	mat.onBeforeCompile = (shader, renderer) => {
		before?.call(mat, shader, renderer);
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal);\nvec3 geometryNormal = normal;")
			.replace("#include <alphatest_fragment>", `vec2 leafD = fwidth(vUv) * 512.0;
			diffuseColor.a *= 1.0 + 0.3 * max(0.0, log2(max(leafD.x, leafD.y)));
			#include <alphatest_fragment>`);
	};
	mat.customProgramCacheKey = () => `${key}leafy`;
}

// (Trees also ease toward true size at street level and grow with distance; boulders, which stand in
// drawn water, do not.)
function fadeByDistance(mat, near, far, ease = true) {
	mat.onBeforeCompile = (sh) => {
		sh.uniforms.uUnsquash = unsquash;
		sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nuniform float uUnsquash;").replace("#include <begin_vertex>", `#include <begin_vertex>
	transformed.y *= uUnsquash;
	{
		vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
		float d = distance(base, cameraPosition);
		float size = ${ease ? "mix(0.3, 1.0, smoothstep(1.0, 9.0, d)) * (1.0 + 1.7 * smoothstep(24.0, 150.0, d))" : "1.0"};
		transformed *= size * (1.0 - smoothstep(${near.toFixed(1)}, ${far.toFixed(1)}, d));
	}`);
	};
	return mat;
}

const SUNK = 0.5;
// A boulder: a ball cut by a few planes, whose edges the river has worn round, with shallow dents.
// Vertices are shared, so it shades smoothly.
function stone(THREE, seed, detail) {
	const rnd = randomFrom(seed * 977 + 13);
	const cuts = Array.from({ length: 9 }, () => {
		const y = rnd() * 2 - 1;
		const a = rnd() * Math.PI * 2;
		const h = Math.sqrt(1 - y * y);
		return [ Math.cos(a) * h, y, Math.sin(a) * h, 0.62 + 0.3 * rnd() ];
	});
	const ball = new THREE.IcosahedronGeometry(1, detail).attributes.position;
	const at = new Map();
	const pos = [];
	const index = [];
	for (let i = 0; i < ball.count; i++) {
		const n = [ ball.getX(i), ball.getY(i), ball.getZ(i) ];
		const key = n.map((x) => Math.round(x * 1000)).join();
		if (!at.has(key)) {
			at.set(key, pos.length / 3);
			let sum = 1;
			for (const [ x, y, z, d ] of cuts) sum += Math.pow(Math.max(0, (n[0] * x + n[1] * y + n[2] * z) / d), 10);
			const len = Math.pow(sum, -0.1) * (1 + 0.07 * Math.sin(n[0] * 5.1 + seed) * Math.sin(n[1] * 4.3 + 1) + 0.05 * Math.sin(n[2] * 7.7 + seed * 2));
			pos.push(n[0] * len * 1.25, n[1] * len * 0.85, n[2] * len);
		}
		index.push(at.get(key));
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setIndex(index);
	g.computeVertexNormals();
	return g;
}

// Photographed rock on the three upright planes, and (river boulders) a dark wet band where the
// water washes them, with a pale dry line of silt over it.
function rockShader(mat, photo, scale, wet) {
	if (!photo) return mat;
	const before = mat.onBeforeCompile;
	mat.onBeforeCompile = (sh, renderer) => {
		before.call(mat, sh, renderer);
		sh.uniforms.u_cliff = photo.u_cliff;
		sh.uniforms.uTex = photo.uTex;
		sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vRockP;\nvarying vec3 vRockN;\nvarying float vRockUp;")
			.replace("#include <project_vertex>", `#include <project_vertex>
			vec4 rockAt = instanceMatrix * vec4(position, 1.0);
			vRockP = rockAt.xyz;
			vRockN = mat3(instanceMatrix) * normal;
			vRockUp = (rockAt.y - instanceMatrix[3].y) / length(instanceMatrix[1].xyz);`);
		sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vRockP;\nvarying vec3 vRockN;\nvarying float vRockUp;\nuniform sampler2D u_cliff;\nuniform float uTex;")
			.replace("#include <color_fragment>", `#include <color_fragment>
			vec3 rockW = pow(abs(normalize(vRockN)), vec3(4.0));
			rockW /= rockW.x + rockW.y + rockW.z;
			vec3 rockQ = vRockP * ${scale.toFixed(1)};
			vec3 rockC = texture2D(u_cliff, rockQ.zy).rgb * rockW.x + texture2D(u_cliff, rockQ.xz).rgb * rockW.y + texture2D(u_cliff, rockQ.xy).rgb * rockW.z;
			float rockL = dot(rockC, vec3(0.35, 0.5, 0.15));
			diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(rockL) * vec3(1.02, 1.0, 0.96), rockC, 0.22) * 3.4, uTex);
			${wet ? `float rockWet = 1.0 - smoothstep(${(SUNK - 0.2).toFixed(2)}, ${(SUNK - 0.04).toFixed(2)}, vRockUp + (rockL - 0.25) * 0.5);\ndiffuseColor.rgb *= mix(1.0, 0.34, rockWet) * (1.0 + 0.25 * smoothstep(${(SUNK - 0.04).toFixed(2)}, 0.8, vRockUp));` : ""}`)
			.replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${wet ? "roughnessFactor = mix(roughnessFactor, 0.3, rockWet);" : ""}`);
	};
	mat.customProgramCacheKey = () => `rock${scale}${wet}`;
	return mat;
}

const smoothstep = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};
const lerp = ([ a, b ], t) => a + (b - a) * t;
const randomFrom = (seed0) => {
	let seed = (Math.abs(Math.floor(seed0)) % 2147483646) + 1;
	return () => {
		seed = (seed * 16807) % 2147483647;
		return seed / 2147483647;
	};
};
const SIZE = 0.19; // world size of a tree against its mesh

export function createRiparian(THREE, outflow, router, basins, world, quality, drawnGround = null, photo = null) {
	const high = quality === "high";
	const [ FADE_NEAR, FADE_FAR ] = high ? FADE.high : FADE.low;
	// World units across one cell of trees: bigger on Low, which has few trees but feels every draw.
	const CELL = high ? 28 : 90;
	const maxTrees = high ? 24000 : 2200;
	const maxForest = high ? 38000 : 1600;
	const maxShrubs = high ? 16000 : 1200;
	const maxRocks = high ? 1400 : 400;
	// Low quality has far fewer trees, so each stands for more of them.
	const size = high ? SIZE : SIZE * 1.6;
	const rnd = randomFrom(11);

	const treeMat = fadeByDistance(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }), FADE_NEAR, FADE_FAR);
	const rockMat = fadeByDistance(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: !high }), FADE_NEAR, FADE_FAR);
	if (high) rockShader(rockMat, photo, 4, false);
	// Close up on High quality the crowns are made of leaf cards; Low keeps the plain solid ones.
	const leafMat = high ? fadeByDistance(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, map: foliageTexture(THREE), alphaTest: 0.38, side: THREE.DoubleSide }), FADE_NEAR, FADE_FAR) : treeMat;
	if (high) leafyShader(leafMat);
	const linear = (hex) => new THREE.Color(hex).toArray();
	const bark = [ 0.075, 0.055, 0.038 ];
	const broadGeom = !high ? broadleaf(THREE, 0) : leafyTree(THREE, {
		lobes: [ [ 0, 0.68, 0, 0.36 ], [ 0.24, 0.56, 0.1, 0.27 ], [ -0.2, 0.6, -0.14, 0.29 ], [ 0.05, 0.92, -0.06, 0.25 ], [ -0.1, 0.52, 0.22, 0.24 ], [ 0.17, 0.76, -0.2, 0.23 ], [ -0.22, 0.82, 0.12, 0.22 ] ],
		trunk: [ [ 0.05, 0.03, 0.6, bark ] ], crown: linear(0x4d6a34), seed: 1,
	});
	const boulderMat = rockShader(fadeByDistance(new THREE.MeshStandardMaterial({ roughness: 0.82 }), 40, 60, false), photo, 7, true);
	const broadPlain = plainCrown(THREE, 0x4d6a34, 0.64, 0.42, 0.42);
	const rock = high ? stone(THREE, 5, 1) : jitter(new THREE.DodecahedronGeometry(0.28, 0), 0.36, 71);
	if (high) rock.scale(0.27, 0.27, 0.27);
	rock.scale(1.18, 0.68, 0.96);
	rock.computeVertexNormals();
	// River boulders: broken faces worn round by the water.
	const boulder = stone(THREE, 2, 2);
	// Soft contact shadow under every tree on Low quality, which has no shadow map.
	const blobTex = (() => {
		const c = document.createElement("canvas");
		c.width = c.height = 64;
		const g = c.getContext("2d");
		const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
		grad.addColorStop(0, "rgba(0,0,0,0.55)");
		grad.addColorStop(1, "rgba(0,0,0,0)");
		g.fillStyle = grad;
		g.fillRect(0, 0, 64, 64);
		return new THREE.CanvasTexture(c);
	})();
	const blobGeom = new THREE.PlaneGeometry(1, 1);
	blobGeom.rotateX(-Math.PI / 2);
	const blobMat = fadeByDistance(new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), FADE_NEAR, FADE_FAR);
	// Low shrubs: the broadleaf clump, squashed and small.
	const kinds = {
		conifer: { geom: high ? needleTree(THREE, { crown: linear(0x2f4a33) }) : conifer(THREE), plain: plainConifer(THREE), mat: leafMat, plainMat: treeMat },
		broad: { geom: broadGeom, plain: broadPlain, mat: leafMat, plainMat: treeMat },
		oak: {
			geom: !high ? oak(THREE) : leafyTree(THREE, {
				lobes: [ [ 0, 0.56, 0, 0.32 ], [ 0.32, 0.5, 0.08, 0.26 ], [ -0.3, 0.5, -0.06, 0.27 ], [ 0.06, 0.58, 0.32, 0.24 ], [ -0.08, 0.52, -0.32, 0.25 ], [ 0.24, 0.62, -0.24, 0.21 ], [ -0.24, 0.62, 0.22, 0.21 ] ],
				squash: 0.7, trunk: [ [ 0.07, 0.04, 0.5, bark ] ], crown: linear(0xa0a0a0), seed: 2,
			}),
			plain: plainCrown(THREE, 0xa0a0a0, 0.5, 0.5, 0.34), mat: leafMat, plainMat: treeMat,
		},
		willow: {
			geom: !high ? willow(THREE) : leafyTree(THREE, {
				lobes: [ [ 0, 0.4, 0, 0.21 ], [ 0.16, 0.3, 0.07, 0.19 ], [ -0.15, 0.33, -0.05, 0.2 ], [ 0.03, 0.55, 0.02, 0.15 ], [ -0.05, 0.25, 0.16, 0.17 ], [ 0.09, 0.27, -0.16, 0.17 ] ],
				squash: 1.25, trunk: [ [ 0.02, 0.012, 0.4, bark, [ 0.25, 0.05 ] ], [ 0.02, 0.012, 0.4, bark, [ -0.25, 0.15 ] ] ], crown: linear(0xa0a0a0), seed: 3, cards: 2,
			}),
			plain: plainCrown(THREE, 0xa0a0a0, 0.38, 0.27, 0.36), mat: leafMat, plainMat: treeMat,
		},
		grass: { geom: grassTuft(THREE), mat: leafMat, closeOnly: true },
		rock: { geom: rock, mat: rockMat },
		boulder: { geom: boulder, mat: boulderMat, closeOnly: 60 },
		blob: { geom: blobGeom, mat: blobMat },
	};
	// Each mesh's own crown colour, which an instance colour scales to the species' colour.
	const baseCrown = { conifer: 0x2f4a33, broad: 0x4d6a34, oak: 0xa0a0a0, willow: 0xa0a0a0, shrub: 0x4d6a34 };
	const c = new THREE.Color();
	const tints = new Map();
	const crownTint = (mesh, hex, jit) => {
		const key = mesh + hex;
		if (!tints.has(key)) {
			const b = new THREE.Color(baseCrown[mesh]);
			const t = new THREE.Color(hex);
			// (leaves out of doors are greyer and darker than a paint chip)
			const grey = t.r * 0.3 + t.g * 0.6 + t.b * 0.1;
			const dull = (v, k) => (v + (grey * k - v) * 0.3) * 0.86;
			tints.set(key, [ dull(t.r, 1.04) / b.r, dull(t.g, 1) / b.g, dull(t.b, 0.72) / b.b ]);
		}
		const t = tints.get(key);
		return c.setRGB(t[0] * jit, t[1] * jit, t[2] * jit);
	};

	const m4 = new THREE.Matrix4();
	const q = new THREE.Quaternion();
	const e = new THREE.Euler();
	const s = new THREE.Vector3();
	const v = new THREE.Vector3();
	const counts = { pine: 0, broad: 0, rock: 0, shrub: 0, bank: 0, forest: 0, rejected: 0, species: {} };
	// The region (socal, sierra, foothill) of the reservoir nearest a point.
	const regionDams = basins.basins.map((b) => ({ at: b.toWorld(b.dam.u, 0), region: regionOf(b.r) }));
	const regionAt = (x, z) => {
		let best = null;
		let bd = Infinity;
		for (const d of regionDams) {
			const dd = (d.at[0] - x) ** 2 + (d.at[1] - z) ** 2;
			if (dd < bd) {
				bd = dd;
				best = d.region;
			}
		}
		return best;
	};
	// Which tree grows here: willows and cottonwoods by the water; ponderosa with black oak up
	// high and gray pine with live oak lower in the Sierra; blue oak savanna in the foothills;
	// coast live oak (and sycamore-like cottonwood) among the southern scrub.
	const pickSpecies = (h, region, m, wet, riparianBank) => {
		if (wet) return h < 0.55 ? "willow" : "cottonwood";
		if (riparianBank && h < 0.45) return "cottonwood";
		if (region === "socal") return h < 0.75 ? "liveOak" : "cottonwood";
		if (region === "foothill") return h < 0.72 ? "blueOak" : h < 0.88 ? "grayPine" : "liveOak";
		if (m > 900) return h < 0.72 ? "ponderosa" : "blackOak";
		return h < 0.3 ? "grayPine" : h < 0.6 ? "ponderosa" : h < 0.82 ? "liveOak" : "blackOak";
	};
	// River water, on a fine grid, so no tree stands in a river.
	const WET = 0.4;
	const wetKey = (x, z) => Math.floor(x / WET) * 65536 + Math.floor(z / WET);
	const wet = new Set();
	let last = null;
	for (const p of outflow.bankPoints(0.35, true)) {
		// Points of one river can lie further apart than a cell: fill in between them.
		const gap = last && p.along > last.along ? Math.hypot(p.x - last.x, p.z - last.z) : 0;
		const fill = gap < 3 ? Math.ceil(gap / 0.35) : 0;
		for (let k = 0; k < Math.max(1, fill); k++) {
			const t = k / Math.max(1, fill);
			const [ x, z ] = [ p.x + (t && (last.x - p.x) * t), p.z + (t && (last.z - p.z) * t) ];
			for (let o = -0.6; o <= 0.6001; o += Math.min(0.24, 0.3 / p.half)) wet.add(wetKey(x + p.sx * p.half * o, z + p.sz * p.half * o));
		}
		last = p;
	}

	// The dam wall and its abutments: a box along its crest, with room for the powerhouse below.
	const damAt = basins.basins.map((b) => ({ b, at: b.toWorld(b.dam.u, 0), reach: b.dam.halfWidth * 1.1 + 3 }));
	const onDam = (x, z) => damAt.some(({ b, at, reach }) => {
		if (Math.abs(x - at[0]) > reach || Math.abs(z - at[1]) > reach) return false;
		const [ u, v ] = b.toLocal(x, z);
		return Math.abs(v) < b.dam.halfWidth * 1.06 + 0.2 && u > b.dam.u - 2.2 && u < b.dam.u + 1.2;
	});
	// Any lake's bed or shore, full to the brim (where two lakes' ground overlaps, surfaceAt only
	// names one of them).
	const inLake = (x, z) => basins.basins.some((b) => {
		if (Math.abs(x - b.cx) > b.reach || Math.abs(z - b.cz) > b.reach) return false;
		const [ u, v ] = b.toLocal(x, z);
		return u > b.dam.u - 0.3 && b.sOf(u, v) < 1.05;
	});
	// Height of open ground at a point, or null on a lake bed, a dam, a chute or a river.
	const openGround = (x, z) => {
		if (wet.has(wetKey(x, z)) || onDam(x, z) || inLake(x, z)) return null;
		if (outflow.nearChute(x, z, 0.3)) return null;
		const sfc = basins.surfaceAt(x, z);
		if (sfc && (sfc.zone === "bowl" || sfc.zone === "shore")) return null;
		return sfc ? sfc.h : world.groundY(x, z);
	};
	// The ground at a point: how wooded (elevation belt, slope, desert, from the same rules as the
	// colours), its height above the sea, and how moist: north-facing slopes and hollows keep water.
	const groundOf = (x, z) => {
		const [ lon, lat ] = world.unproject(x, z);
		const m = world.metresAt(lon, lat);
		const d = 0.6;
		const [ e1, w1, s1, n1 ] = [ router.surface(x + d, z), router.surface(x - d, z), router.surface(x, z + d), router.surface(x, z - d) ];
		const hx = e1 - w1;
		const hz = s1 - n1;
		const run = Math.hypot(hx, 2 * d, hz);
		const hollow = (e1 + w1 + s1 + n1) / 4 - router.surface(x, z);
		// North is -z: ground that falls toward the north faces it.
		const moist = Math.min(1, Math.max(0, 0.5 + 0.7 * hz / run + 2.2 * hollow));
		return { veg: vegetation(m, 2 * d / run, lon, lat), m, moist, corridor: m >= 5 && !(lon > -117.2 && lat < 36) };
	};

	// ---- Where the groves stand
	const cells = new Map();
	const cellAt = (x, z) => {
		const i = Math.floor(x / CELL);
		const j = Math.floor(z / CELL);
		const key = `${i},${j}`;
		if (!cells.has(key)) cells.set(key, { i, j, groves: [], rocks: [], boulders: [], tufts: [], meshes: null, group: null, x: (i + 0.5) * CELL, z: (j + 0.5) * CELL });
		return cells.get(key);
	};
	const placed = [];
	const plan = { bank: 0, forest: 0, shrub: 0, rock: 0 };
	const cap = { bank: maxTrees, forest: maxForest, shrub: maxShrubs };
	const grove = (kind, x, z, n, r, g, nearWater, scrub) => {
		const trees = Math.min(n, cap[kind] - plan[kind]);
		const shrubs = Math.min(scrub, cap.shrub - plan.shrub);
		if (trees <= 0 && shrubs <= 0) return;
		plan[kind] += Math.max(0, trees);
		plan.shrub += Math.max(0, shrubs);
		cellAt(x, z).groves.push({ kind, x, z, n: Math.max(0, trees), shrubs: Math.max(0, shrubs), r, m: g.m, veg: g.veg, region: g.region, nearWater, seed: Math.floor(rnd() * 1e9) });
		if (trees > 0) placed.push({ x, z, m: g.m, veg: g.veg });
	};

	// River banks, nearest the dams first, so every river gets its trees before the budget runs out.
	for (const p of outflow.bankPoints(high ? 0.5 : 1.2).sort((a, b) => a.along - b.along)) {
		for (const side of [ -1, 1 ]) {
			// Gaps: stretches of each bank (different on the two sides) carry no trees at all,
			// others are thick; the count per step varies so nothing lines up in rows.
			const cover = fbm(p.x * 0.14 + side * 13.7, p.z * 0.14 - side * 5.3, 3);
			// Squared distribution: most trees stand right at the water's edge.
			const t = rnd();
			const off = p.half * (0.66 + t * t * 0.55) + 0.05 + t * 0.3;
			const along = (rnd() - 0.5) * 0.8;
			const x = p.x + p.sx * off * side + p.sz * along;
			const z = p.z + p.sz * off * side - p.sx * along;
			if (cover < (high ? 0.27 : 0.32) || openGround(x, z) === null) continue;
			const g = groundOf(x, z);
			// The river waters its own banks, so they carry trees even across bare valley ground.
			if (g.corridor) g.veg = Math.max(g.veg, 0.3);
			if (g.veg < 0.05 || g.m < 5) {
				counts.rejected++;
				continue;
			}
			g.region = regionAt(x, z);
			const thick = smoothstep(high ? 0.22 : 0.3, high ? 0.5 : 0.6, cover) * (0.35 + rnd() * 0.9);
			const southern = g.region === "socal";
			grove("bank", x, z, Math.round((high ? 10 : 2.5) * thick * (southern ? 0.45 : 1)), 0.3 + 0.35 * rnd(), g, t < 0.6, Math.round((high ? 3 : 1) * rnd() * (southern ? 2 : 1)));
			if (rnd() < 0.3 && plan.rock < maxRocks) {
				const o = p.half * (0.7 + rnd() * 0.15) * side;
				const [ rx, rz ] = [ p.x + p.sx * o, p.z + p.sz * o ];
				if (basins.surfaceAt(rx, rz)?.zone !== "bowl") {
					cellAt(rx, rz).rocks.push([ rx, rz ]);
					plan.rock++;
				}
			}
		}
	}
	// Boulders in the rivers, and tufts of grass and sedge along their banks (High quality only).
	for (const b of outflow.boulders) cellAt(b.x, b.z).boulders.push(b);
	if (high) {
		for (const p of outflow.bankPoints(0.3)) {
			for (const side of [ -1, 1 ]) {
				const lush = fbm(p.x * 0.5 + side * 9.1, p.z * 0.5, 2);
				for (let k = 0; k < 3; k++) {
					if (rnd() > (lush - 0.28) * 2.2) continue;
					const o = p.half * (0.6 + 0.3 * rnd() * rnd()) * side;
					const along = (rnd() - 0.5) * 0.35;
					const [ x, z ] = [ p.x + p.sx * o + p.sz * along, p.z + p.sz * o - p.sx * along ];
					cellAt(x, z).tufts.push([ x, z, rnd() ]);
				}
			}
		}
	}
	// Forest and woodland on the hills around each reservoir (where people fly in), in groves: thick
	// near the lake, on north-facing slopes and in hollows, thin on dry open ground, and only as far
	// as the ground is wooded. Mountain forest is densest, foothill savanna open, southern scrub
	// mostly shrubs; bigger basins cover more ground.
	const WEIGHT = { sierra: 1.6, foothill: 0.9, socal: 0.6 };
	const share = (b) => WEIGHT[regionOf(b.r)] * Math.sqrt(b.Lu * 1.35 + 5);
	const byCap = [ ...basins.basins ].sort((a, b) => b.r.capacity - a.r.capacity);
	const totalShare = byCap.reduce((a, b) => a + share(b), 0);
	for (const b of byCap) {
		const region = regionOf(b.r);
		const quota = Math.ceil(maxForest * share(b) / totalShare);
		const R = b.Lu * 1.35 + 5;
		const start = plan.forest;
		const [ cx, cz ] = b.toWorld(b.dam.u * 0.35, 0);
		for (let tries = 0; tries < quota * 1.5 && plan.forest - start < quota; tries++) {
			const a = rnd() * Math.PI * 2;
			const d = Math.pow(rnd(), 0.62) * R;
			const x = cx + Math.cos(a) * d;
			const z = cz + Math.sin(a) * d;
			// Groves gather where a slow noise says so; savanna is open, single trees and small stands.
			const gather = region === "foothill" ? 0.7 : smoothstep(0.32, 0.52, fbm(x * 0.2 + 3, z * 0.2, 3));
			if (gather < rnd() * 0.9 || openGround(x, z) === null) continue;
			const g = groundOf(x, z);
			g.region = region;
			const likely = Math.min(1, g.veg * 1.6) * (0.4 + 0.8 * g.moist);
			if (g.veg < 0.05 || rnd() > likely) {
				counts.rejected++;
				continue;
			}
			const thick = gather * (0.4 + 0.6 * g.moist) * (0.5 + 0.7 * rnd());
			if (region === "socal") grove("forest", x, z, rnd() < 0.3 ? 1 + Math.round(3 * thick) : 0, 0.7, g, false, high ? 5 : 1);
			else grove("forest", x, z, high ? 1 + Math.round((region === "foothill" ? 5 : 17) * thick) : 1, region === "foothill" ? 0.9 : 0.45 + 0.6 * thick, g, false, high && rnd() < 0.4 ? 2 : 0);
		}
	}

	// ---- One cell's instances
	const heightAt = (x, z, h) => drawnGround?.(x, z) ?? h;
	function build(cell) {
		const at = randomFrom((cell.i * 7919 + cell.j) * 131 + 17);
		const put = {};
		const add = (kind, colour) => {
			put[kind] ??= { m: [], c: [] };
			put[kind].m.push(...m4.elements);
			if (colour) put[kind].c.push(colour.r, colour.g, colour.b);
		};
		for (const g of cell.groves) {
			const r = randomFrom(g.seed);
			for (let k = 0; k < g.n + g.shrubs; k++) {
				// Thickest in the middle of the grove, straggling at its edge.
				const a = r() * Math.PI * 2;
				const d = g.r * (k ? Math.pow(r(), 0.7) * (0.6 + 0.9 * r()) : 0);
				const x = g.x + Math.cos(a) * d;
				const z = g.z + Math.sin(a) * d;
				const h = openGround(x, z);
				if (h === null) continue;
				const y = heightAt(x, z, h);
				const jit = 0.8 + r() * 0.4;
				if (k >= g.n) {
					const name = g.region === "socal" ? (r() < 0.6 ? "chaparral" : "sage") : "brush";
					const sc = lerp(SHRUBS[name].sc, r()) * size * 1.3;
					e.set(0, r() * Math.PI * 2, 0);
					m4.compose(v.set(x, y - 0.12 * sc, z), q.setFromEuler(e), s.set(sc * (1.2 + r() * 0.6), sc * (0.55 + r() * 0.3), sc * (1.2 + r() * 0.6)));
					add("broad", crownTint("shrub", SHRUBS[name].crown, jit));
					counts.shrub++;
					counts.species[name] = (counts.species[name] ?? 0) + 1;
					continue;
				}
				const name = pickSpecies(r(), g.region, g.m, g.nearWater, g.kind === "bank");
				// Low quality draws every broadleaf tree with one mesh, for fewer draw calls.
				const sp = high || SPECIES[name].mesh === "conifer" ? SPECIES[name] : { ...SPECIES[name], mesh: "broad" };
				// Mostly young trees with the odd big one, so a stand never reads as identical copies.
				const r0 = r();
				const sc = lerp(sp.sc, r0 * r0) * size * (0.75 + 0.5 * r());
				e.set((r() - 0.5) * 0.12, r() * Math.PI * 2, (r() - 0.5) * 0.12);
				const w = lerp(sp.w, r());
				m4.compose(v.set(x, y - 0.04 * sc, z), q.setFromEuler(e), s.set(sc * w, sc * lerp(sp.h, r()), sc * w * (0.85 + r() * 0.3)));
				add(sp.mesh, crownTint(sp.mesh, sp.crown, jit));
				counts[sp.mesh === "conifer" ? "pine" : "broad"]++;
				counts.species[name] = (counts.species[name] ?? 0) + 1;
				counts[g.kind]++;
				if (!high) {
					const br = sc * (sp.mesh === "conifer" ? 1.1 : 1.3);
					m4.compose(v.set(x, y + 0.02, z), q.identity(), s.set(br, 1, br));
					add("blob");
				}
			}
		}
		for (const [ x, z ] of cell.rocks) {
			const y = heightAt(x, z, router.surface(x, z));
			const sc = (0.4 + at() * at() * 0.9) * size * 1.4;
			e.set(at(), at() * 6, at());
			m4.compose(v.set(x, y - 0.05 * sc, z), q.setFromEuler(e), s.set(sc, sc * 0.6, sc));
			add("rock", c.setHSL(0.08, 0.08, 0.16 + at() * 0.12));
			counts.rock++;
		}
		for (const b of cell.boulders) {
			e.set((b.tone - 0.5) * 0.9, b.turn, (0.5 - b.tone) * 0.7);
			// Partly sunk in the bed: the water stands SUNK of its height up it (the close view flattens
			// the land under it by CLOSE_V, not the boulder itself).
			const tallness = b.size * (0.7 + 0.5 * ((b.tone * 3.7) % 1));
			m4.compose(v.set(b.x, b.y - SUNK * tallness / CLOSE_V, b.z), q.setFromEuler(e), s.set(b.size, tallness, b.size * (0.75 + 0.5 * ((b.turn * 5.3) % 1))));
			add("boulder", c.setHSL(0.07 + 0.03 * b.tone, 0.1, 0.13 + 0.13 * b.tone));
		}
		for (const [ x, z, t ] of cell.tufts) {
			if (openGround(x, z) === null) continue;
			const sc = size * (0.28 + 0.42 * t * t);
			e.set(0, t * 40, 0);
			m4.compose(v.set(x, heightAt(x, z, router.surface(x, z)) + 0.02, z), q.setFromEuler(e), s.set(sc * 1.3, sc, sc * 1.3));
			// Sedge green by the water, some of it straw.
			add("grass", t > 0.62 ? c.setRGB(0.2, 0.18, 0.1) : c.setRGB(0.1 + 0.08 * t, 0.16 + 0.05 * t, 0.045));
		}
		cell.group = new THREE.Group();
		cell.meshes = Object.entries(put).map(([ kind, { m, c: col } ]) => {
			const { geom, mat } = kinds[kind];
			// The same buffers with this cell's own bounds, so the view culls it.
			const own = new THREE.BufferGeometry();
			for (const name of Object.keys(geom.attributes)) own.setAttribute(name, geom.attributes[name]);
			if (geom.index) own.setIndex(geom.index);
			let plain = null;
			if (kinds[kind].plain) {
				plain = new THREE.BufferGeometry();
				for (const name of Object.keys(kinds[kind].plain.attributes)) plain.setAttribute(name, kinds[kind].plain.attributes[name]);
			}
			const mesh = new THREE.InstancedMesh(own, mat, m.length / 16);
			mesh.instanceMatrix.array.set(m);
			if (col.length) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(col), 3);
			let lo = Infinity;
			let hi = -Infinity;
			for (let k = 13; k < m.length; k += 16) {
				lo = Math.min(lo, m[k]);
				hi = Math.max(hi, m[k]);
			}
			own.boundingSphere = new THREE.Sphere(new THREE.Vector3(cell.x, (lo + hi) / 2, cell.z), Math.hypot(CELL * 0.75 + 1.5, (hi - lo) / 2 + 1));
			if (plain) plain.boundingSphere = own.boundingSphere;
			mesh.userData = { near: own, plain: plain ?? own, mat, plainMat: kinds[kind].plainMat ?? mat, reach: kinds[kind].closeOnly ? (kinds[kind].closeOnly === true ? PLAIN : kinds[kind].closeOnly) : Infinity };
			mesh.castShadow = high && kind !== "blob";
			mesh.receiveShadow = kind !== "blob";
			mesh.renderOrder = kind === "blob" ? 1 : 0;
			mesh.name = `trees-${kind}`;
			return mesh;
		});
		if (cell.meshes.length) cell.group.add(...cell.meshes);
		cell.group.visible = false;
		cell.groves = cell.rocks = cell.boulders = cell.tufts = null;
		group.add(cell.group);
	}
	const group = new THREE.Group();
	group.name = "riparian";
	const list = [ ...cells.values() ];
	const pending = [ ...list ];
	const idle = window.requestIdleCallback ?? ((fn) => setTimeout(() => {
		const t0 = performance.now();
		fn({ timeRemaining: () => 8 - (performance.now() - t0) });
	}, 50));
	const work = (deadline) => {
		while (pending.length && deadline.timeRemaining() > 3) {
			const cell = pending.shift();
			if (!cell.group) build(cell);
		}
		if (pending.length) idle(work);
	};
	setTimeout(() => idle(work), 500); // after the page has opened
	return {
		group,
		setUnsquash(value) {
			unsquash.value = value;
		},
		// Draw the cells near the camera; skip the whole set when it is too high for any tree.
		update(camera, groundBelow) {
			group.visible = camera.position.y - groundBelow < FADE_FAR;
			if (!group.visible) return;
			const p = camera.position;
			let budget = 2;
			for (const cell of list) {
				const d = Math.hypot(cell.x - p.x, p.y - groundBelow, cell.z - p.z) - CELL * 0.7;
				const near = d < FADE_FAR;
				if (near && !cell.group && budget-- > 0) build(cell);
				if (!cell.group) continue;
				cell.group.visible = near;
				if (!near) continue;
				for (const mesh of cell.meshes) {
					const close = d < PLAIN;
					mesh.geometry = close ? mesh.userData.near : mesh.userData.plain;
					mesh.material = close ? mesh.userData.mat : mesh.userData.plainMat;
					mesh.visible = d < mesh.userData.reach;
					if (high && mesh.name !== "trees-blob") mesh.castShadow = d < SHADE && mesh.name !== "trees-grass";
				}
			}
		},
		counts,
		// For tests: place every tree still waiting, so the counts are complete.
		finish() {
			for (const cell of pending.splice(0)) if (!cell.group) build(cell);
			return this;
		},
		fade: [ FADE_NEAR, FADE_FAR ],
		// Where the groves stand (for deer at the forest edge).
		trees: () => placed,
		// For tests: lowest vegetation value under any grove.
		minVegetation: () => placed.reduce((a, p) => Math.min(a, p.veg), 1),
	};
}
