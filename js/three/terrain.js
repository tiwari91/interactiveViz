// Terrain: a displaced, vertex-coloured mesh over the ETOPO grid (wet and dry
// palettes blended by statewide storage), high-resolution basin patches around
// each reservoir, and the state border draped on top.
import { photoTextures } from "./damMaterials.js";
import { californiaMask, fbm, hash2 } from "./world.js";

const smoothstep = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

export function palette(THREE) {
	const c = (hex) => new THREE.Color(hex);
	return {
		beach: c(0xd9c9a3),
		valleyWet: c(0x6a7d47), fieldWet: c(0x7d8d52),
		valleyDry: c(0xa8926a), fieldDry: c(0x7c8150),
		hillWet: c(0x6a7445), hillDry: c(0xa08658),
		forestWet: c(0x2a3f26), forestDry: c(0x37442a),
		sage: c(0x8a8b6a),
		desert: c(0xc2a882), desertDry: c(0xcab38a),
		rock: c(0x80786d), rockDark: c(0x5f5951),
		snow: c(0xf3f4f5),
		// Exposed reservoir banks: the red-brown clay and weathered rock of Sierra foothill reservoirs
		// (Shasta, Oroville, Folsom), not pale sand, which read as snow from above.
		mineral: c(0x9c8669), mineralBand: c(0x857059), mineralWet: c(0x5c5142),
		cliff: c(0x7e7466),
		neighbour: c(0x948e83), // scratch colour for land outside California
	};
}

// Desert share at a place: the Mojave and the Great Basin edge. The edges are wide and
// wobble with noise so they never draw a straight seam across the state; the southern
// coast (chaparral, not desert) keeps only a little of it.
function desertAt(lon, lat, nz = 0.5) {
	const w = (nz - 0.5) * 0.9;
	const mojave = smoothstep(-119.8, -117.6, lon + w) * (1 - smoothstep(35.9, 37.6, lat + w * 0.6));
	const coast = smoothstep(35.0, 34.2, lat + w * 0.4) * (1 - smoothstep(-117.4, -116.6, lon + w));
	const basin = smoothstep(-121.2, -120.4, lon) * smoothstep(40.2, 40.9, lat) * 0.6;
	return Math.min(1, mojave * (1 - 0.6 * coast) + basin);
}

// How wooded the ground is (0..1) at an elevation, slope and place: the same belts the
// terrain colours use, so trees only grow where the ground reads as vegetated.
export function vegetation(m, slopeY, lon, lat) {
	if (m < 5) return 0;
	const desert = desertAt(lon, lat);
	const belt = Math.max(0.55 * smoothstep(60, 300, m), smoothstep(500, 1000, m)) * (1 - smoothstep(2500, 2900, m));
	return belt * (1 - desert) * smoothstep(0.72, 0.86, slopeY);
}

// Colour for natural terrain; writes linear RGB into out (wet) and outDry.
export function shadeTerrain(P, m, slopeY, lon, lat, nz, inCA, out, outDry) {
	const tmp = out;
	const dry = outDry;
	if (m <= 3 && inCA < 0.97) {
		tmp.copy(P.beach);
		dry.copy(P.beach);
	} else {
		// Patchwork of fields on the valley floor, plain ground elsewhere.
		// Irrigated fields stay green through a drought, so the valley floor reads as a patchwork.
		const field = m < 160 ? Math.pow(hash2(Math.floor(lon * 45), Math.floor(lat * 45)), 1.6) : 0.3;
		tmp.copy(P.valleyWet).lerp(P.fieldWet, field);
		dry.copy(P.valleyDry).lerp(P.fieldDry, field);
		const hill = smoothstep(150, 500, m + nz * 120);
		tmp.lerp(P.hillWet, hill);
		dry.lerp(P.hillDry, hill);
		// The wetter north (Klamath, Shasta, northern Sierra) is wooded much lower down.
		const low = smoothstep(38.6, 40.4, lat) * 780;
		const forest = smoothstep(800 - low, 1300 - low, m + nz * 260) * (1 - smoothstep(2600, 3000, m));
		tmp.lerp(P.forestWet, forest);
		dry.lerp(P.forestDry, forest);
		const d = desertAt(lon, lat, nz) * (1 - forest * 0.6);
		tmp.lerp(lat > 39.5 ? P.sage : P.desert, d);
		dry.lerp(lat > 39.5 ? P.sage : P.desertDry, d);
		const rocky = Math.max(smoothstep(0.93, 0.7, slopeY), smoothstep(2300, 2800, m));
		tmp.lerp(nz > 0.5 ? P.rock : P.rockDark, rocky * 0.85);
		dry.lerp(nz > 0.5 ? P.rock : P.rockDark, rocky * 0.85);
		tmp.lerp(P.snow, smoothstep(2850, 3150, m + nz * 200) * smoothstep(0.6, 0.85, slopeY));
		dry.lerp(P.snow, smoothstep(3300, 3500, m + nz * 200) * smoothstep(0.6, 0.85, slopeY));
	}
	if (inCA < 1) {
		// Neighbouring land keeps a hint of its own colours (forest, sage, desert), muted and darker,
		// so it looks like land in shade and California still reads as the figure.
		const k = (1 - inCA) * 0.96;
		for (const col of [ tmp, dry ]) {
			const lum = col.r * 0.3 + col.g * 0.59 + col.b * 0.11;
			const mute = (v, tint) => (0.024 + (lum + (v - lum) * 0.55) * 0.46) * tint;
			col.lerp(P.neighbour.setRGB(mute(col.r, 1.0), mute(col.g, 0.99), mute(col.b, 1.0)), k);
		}
	}
}

// Tileable detail texture for close views (mipmapped, anisotropic): R fine grain, G medium
// blotches, B rock cracks, A grass tufts. Periodic value noise so it tiles without seams.
export function detailTexture(THREE, size = 256) {
	const per = (x, y, p, seed) => {
		const xi = Math.floor(x);
		const yi = Math.floor(y);
		const tx = x - xi;
		const ty = y - yi;
		const sx = tx * tx * (3 - 2 * tx);
		const sy = ty * ty * (3 - 2 * ty);
		const h = (a, b) => hash2(((a % p) + p) % p + seed, ((b % p) + p) % p);
		return (h(xi, yi) * (1 - sx) + h(xi + 1, yi) * sx) * (1 - sy) + (h(xi, yi + 1) * (1 - sx) + h(xi + 1, yi + 1) * sx) * sy;
	};
	const oct = (u, v, base, n, seed) => {
		let val = 0;
		let amp = 0.5;
		let f = base;
		for (let i = 0; i < n; i++) {
			val += amp * per(u * f, v * f, f, seed + i * 17);
			f *= 2;
			amp *= 0.5;
		}
		return val / (1 - Math.pow(0.5, n));
	};
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const u = x / size;
			const v = y / size;
			const fine = oct(u, v, 16, 4, 1);
			const blot = oct(u, v, 4, 4, 50);
			const ridge = 1 - Math.abs(oct(u, v, 8, 3, 90) * 2 - 1);
			const tuft = Math.pow(oct(u, v, 32, 2, 130), 2.2);
			const i = (y * size + x) * 4;
			data[i] = fine * 255;
			data[i + 1] = blot * 255;
			data[i + 2] = Math.pow(ridge, 3) * 255;
			data[i + 3] = tuft * 255;
		}
	}
	const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.needsUpdate = true;
	return tex;
}

// real: ground drawn at its true scale (site.js), where nothing is farmed and no map marks are drawn.
export function material(THREE, uniforms, photo, { real = false } = {}) {
	const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
	const high = Boolean(uniforms.uClose.value);
	if (high) mat.defines = { ...mat.defines, PHOTO: "" };
	if (real) mat.defines = { ...mat.defines, REAL: "" };
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uDry = uniforms.uDry;
		shader.uniforms.uDetail = uniforms.uDetail;
		shader.uniforms.uNight = uniforms.uNight;
		shader.uniforms.uGold = uniforms.uGold;
		shader.uniforms.uFrontA = uniforms.uFrontA;
		shader.uniforms.uFrontB = uniforms.uFrontB;
		shader.uniforms.uFrontMix = uniforms.uFrontMix;
		shader.uniforms.uFrontOn = uniforms.uFrontOn;
		shader.uniforms.uFTime = uniforms.uFTime;
		shader.uniforms.uCloud = uniforms.uCloud;
		shader.uniforms.uLevels = uniforms.uLevels;
		shader.uniforms.uClose = uniforms.uClose;
		Object.assign(shader.uniforms, photo);
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nattribute vec3 colorDry;\nattribute float bare;\nattribute float lake;\nuniform sampler2D uLevels;\nvarying float vAbove;\nuniform float uDry;\nvarying vec3 vWPos;\nvarying vec3 vWN;\nvarying float vBare;\nvarying float vLY;")
			.replace("#include <color_vertex>", "#include <color_vertex>\n\tvColor.rgb = mix(color.rgb, colorDry, uDry);\n\tvBare = bare;\n\tvAbove = lake < 0.0 ? 9.0 : position.y - texture2D(uLevels, vec2((lake + 0.5) / 64.0, 0.5)).r;")
			.replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\n\t// Close in, where the relief is flattened, steepness is judged nearer to what is seen.\n\tvWN = normalize(vec3(objectNormal.x, objectNormal.y / mix(1.0, modelMatrix[1][1], 0.75), objectNormal.z));")
			.replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\n\tvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n\tvLY = transformed.y;");
		// Close-up detail: grass grain and tufts on gentle ground, cracked rock on steep ground,
		// from a mipmapped detail texture at two scales, plus matching bumps. Fades with distance.
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", `#include <common>
varying vec3 vWPos;
varying vec3 vWN;
varying float vBare;
varying float vLY;
varying float vAbove;
uniform sampler2D uDetail;
uniform float uNight;
uniform float uGold;
uniform sampler2D uFrontA;
uniform sampler2D uFrontB;
uniform float uFrontMix;
uniform float uFrontOn;
uniform float uFTime;
uniform float uCloud;
vec2 gFront;
float gNear;
float gRock;
vec4 gD1;
uniform float uClose;
float gClose;
vec2 gCloseUv;
vec4 gD0;
vec3 gPhotoN;
vec3 gTri;
vec4 tri(sampler2D t, float k, float o) {
	vec4 c = texture2D(t, vWPos.xz * k + o) * gTri.y;
	if (gTri.y < 0.97) c += texture2D(t, vWPos.zy * k + o) * gTri.x + texture2D(t, vWPos.xy * k + o) * gTri.z;
	return c;
}
#ifdef PHOTO
uniform float uTex;
uniform sampler2D u_cliff;
uniform sampler2D u_cliffN;
uniform sampler2D u_slope;
uniform sampler2D u_rockfill;
vec3 detailOf(sampler2D t, float k, float o) { return tri(t, k, o).rgb / max(textureLod(t, vec2(0.5), 9.0).rgb, vec3(0.01)); }
#endif`)
			.replace("#include <color_fragment>", `#include <color_fragment>
	{
		float dist = length(cameraPosition - vWPos);
		gNear = 1.0 - smoothstep(70.0, 520.0, dist);
		gPhotoN = vec3(0.0);
		// Near a lake the patterns are laid on whichever way the ground faces, so none is drawn out
		// into long fibres down a steep slope.
		gClose = uClose * (1.0 - smoothstep(20.0, 64.0, dist));
		gTri = pow(abs(normalize(vWN)), vec3(4.0));
		gTri /= gTri.x + gTri.y + gTri.z;
		gTri = mix(vec3(0.0, 1.0, 0.0), gTri, gClose);
		gD1 = tri(uDetail, 0.32, 0.0);
		vec4 d2 = texture2D(uDetail, vWPos.xz * 0.055 + 0.37);
		float slope = 1.0 - normalize(vWN).y;
		vec3 c = diffuseColor.rgb;
		float lum = dot(c, vec3(0.3, 0.59, 0.11));
		float green = clamp((c.g - max(c.r, c.b)) * 10.0, 0.0, 1.0);
		// Exposed lake bed is mostly silt and sand, with only a little rock on its steepest banks.
		gRock = smoothstep(0.14, 0.34, slope + (d2.g - 0.5) * 0.18) * (1.0 - step(0.8, lum)) * (1.0 - 0.6 * vBare);
		// Large-scale mottling everywhere, so close ground is never a flat wash.
		vec4 d3 = texture2D(uDetail, vWPos.xz * 0.011 + 0.71);
		float mott = mix(0.74, 1.22, d2.g) * mix(0.82, 1.12, gD1.r) * mix(0.8, 1.15, smoothstep(0.25, 0.75, d3.g));
		vec3 ground = c * mott;
		// Vegetated ground: darker tufts and lighter dry blades.
		ground = mix(ground, ground * vec3(0.62, 0.74, 0.55), smoothstep(0.08, 0.5, gD1.a) * (0.35 + 0.65 * green));
		ground = mix(ground, ground * vec3(1.12, 1.08, 0.92), smoothstep(0.62, 0.9, gD1.r) * green * 0.5);
		// Natural cover in patches: dark chaparral/scrub clumps and open grass that turns
		// golden in late summer and drought (uGold), staying green in spring.
		// Any non-rock, non-snow ground carries cover, whatever its colour this month.
		// Exposed lake bed (vBare) is mineral and silt, never grass or fields.
		float veg = (1.0 - smoothstep(0.25, 0.45, slope)) * (1.0 - step(0.8, lum)) * smoothstep(0.02, 0.06, lum) * (1.0 - vBare);
		vec4 d4 = texture2D(uDetail, vWPos.xz * 0.023 + 0.13);
		float scrubN = d2.g * 0.45 + d4.r * 0.25 + d3.r * 0.3;
		// The flat valley floor is farmland, not scrub: rectangular fields instead.
		#ifdef REAL
			float valley = 0.0;
		#else
			float valley = smoothstep(1.2, 0.8, vLY) * (1.0 - smoothstep(0.02, 0.06, slope)) * (1.0 - vBare);
		#endif
		float patchNear = 1.0 - smoothstep(90.0, 260.0, dist);
		float scrub = smoothstep(0.44, 0.6, scrubN) * veg * (1.0 - valley) * (0.35 + 0.65 * patchNear);
		float clumps = smoothstep(0.3, 0.7, gD1.a + gD1.g * 0.5);
		vec3 scrubC = mix(vec3(0.07, 0.09, 0.035), vec3(0.13, 0.12, 0.06), uGold * 0.5) * (0.7 + 0.7 * clumps);
		// Conifer and oak woodland (dark ground colour): a closed canopy of dark crowns with
		// sunlit tops and small gaps, which never turns to golden grass.
		float conifer = (1.0 - smoothstep(0.07, 0.16, lum)) * veg * (1.0 - valley);
		float crowns = smoothstep(0.25, 0.75, gD1.a * 0.6 + gD1.g * 0.4 + d4.r * 0.3);
		vec3 canopyC = mix(vec3(0.016, 0.03, 0.014), vec3(0.05, 0.075, 0.03), crowns) * mix(0.85, 1.15, d2.g);
		ground = mix(ground, canopyC, conifer * (0.55 + 0.4 * patchNear));
		scrub *= 1.0 - conifer;
		float open = (1.0 - scrub) * (1.0 - conifer) * veg * smoothstep(0.35, 0.6, d3.g * 0.6 + d4.g * 0.4);
		// Dry grass is straw more than gold, bleached here and browner there.
		vec3 goldC = mix(vec3(0.235, 0.185, 0.1), vec3(0.345, 0.29, 0.175), smoothstep(0.3, 0.7, d4.r * 0.6 + d2.r * 0.4)) * mix(0.82, 1.15, gD1.r);
		ground = mix(ground, goldC, open * uGold * 0.85);
		ground = mix(ground, scrubC, scrub * 0.9);
		if (valley > 0.0) {
			vec2 f = floor(vWPos.xz * vec2(0.55, 0.42) + vec2(floor(vWPos.z * 0.21) * 0.5, 0.0));
			float h1 = fract(sin(dot(f, vec2(12.9898, 78.233))) * 43758.5453);
			vec3 field = h1 < 0.3 ? vec3(0.13, 0.17, 0.06) : h1 < 0.55 ? vec3(0.2, 0.21, 0.09) : h1 < 0.75 ? mix(vec3(0.3, 0.25, 0.12), vec3(0.36, 0.29, 0.13), uGold) : vec3(0.23, 0.18, 0.12);
			vec2 e = abs(fract(vWPos.xz * vec2(0.55, 0.42) + vec2(floor(vWPos.z * 0.21) * 0.5, 0.0)) - 0.5);
			float edge = smoothstep(0.47, 0.5, max(e.x, e.y));
			field = mix(field * mix(0.88, 1.08, gD1.r), vec3(0.16, 0.14, 0.1), edge * 0.6);
			ground = mix(ground, mix(ground, field, 0.65), valley * patchNear);
		}
		// Real grass, green or dry, is a good deal greyer than paint.
		ground = mix(ground, vec3(dot(ground, vec3(0.32, 0.56, 0.12))) * vec3(1.07, 1.0, 0.8), 0.36 * veg * patchNear);
		// Creases and steep faces sit in shade; rounded tops catch light.
		ground *= 1.0 - 0.2 * smoothstep(0.12, 0.42, slope) * (1.0 - gRock * 0.5);
		// Exposed lake bed. Waves cut a small bench wherever the falling water rested for a while; no two
		// are alike, each shows only along parts of the shore, and gullies and slumps break them up.
		if (vBare > 0.05) {
			float wander = (texture2D(uDetail, vWPos.xz * 0.031 + 0.6).g - 0.5) * 0.9 + (d2.g - 0.5) * 0.35 + (gD1.g - 0.5) * 0.1;
			float at = vLY * 3.6 + wander * 1.6 + sin(vLY * 5.3 + 1.0) * 0.5;
			float id = floor(at);
			float px = fwidth(vLY) * 3.6 + 1e-4;
			float each = fract(sin(id * 12.99 + 4.1) * 437.58);
			float here = smoothstep(0.42, 0.62, texture2D(uDetail, vWPos.xz * 0.047 + id * 0.37).g) * smoothstep(0.25, 0.75, each);
			vec2 fall = normalize(vWN.xz + vec2(1e-4));
			vec2 q = vec2(dot(vWPos.xz, vec2(-fall.y, fall.x)) * 2.6, dot(vWPos.xz, fall) * 0.35);
			float rill = smoothstep(0.6, 0.9, texture2D(uDetail, q * 0.12 + 0.19).b) * smoothstep(0.05, 0.25, slope);
			float f = fract(at);
			float bench = here * (1.0 - 0.8 * rill) * smoothstep(0.02, 0.1, slope) * (1.0 - smoothstep(0.12, 0.4, px));
			float riser = smoothstep(0.0, 0.05 + px, f) * (1.0 - smoothstep(0.08, 0.2 + px, f));
			float tread = smoothstep(0.16, 0.24, f) * (1.0 - smoothstep(0.3, 0.8, f));
			// Clay, grey silt that settled where the water stood longest, and washed stones, in patches.
			float silty = smoothstep(0.35, 0.7, texture2D(uDetail, vWPos.xz * 0.083 + 0.13).g * 0.7 + gD1.r * 0.3);
			vec3 bed = mix(ground, vec3(dot(ground, vec3(0.34))) * vec3(1.1, 1.02, 0.9), 0.3 + 0.45 * silty);
			bed *= mix(0.84, 1.12, gD1.r) * (1.0 - 0.34 * riser * bench) * (1.0 + 0.2 * tread * bench) * (1.0 - 0.26 * rill);
			ground = mix(ground, bed, smoothstep(0.05, 0.4, vBare));
			// Wet ground just above the water this month: a narrow dark band with an uneven upper edge.
			float damp = (1.0 - smoothstep(0.03, 0.09 + 0.16 * gD1.g * d2.g, vAbove)) * smoothstep(0.4, 0.9, vBare);
			ground *= mix(vec3(1.0), vec3(0.42, 0.41, 0.4), damp);
		}
		// Rock: natural weathered granite/bedrock with restrained fissure contrast.
		vec3 rockC = mix(vec3(lum) * vec3(1.03, 0.99, 0.93), c, 0.52) * mix(0.84, 1.12, gD1.r);
		rockC *= 1.0 - gD1.b * 0.25;
		ground = mix(ground, rockC, gRock * 0.68);
		// Rocky outcrops breaking through on ridges and knolls.
		float outcrop = smoothstep(0.66, 0.82, texture2D(uDetail, vWPos.xz * 0.045 + 0.51).b + d2.g * 0.14) * smoothstep(0.08, 0.24, slope);
		ground = mix(ground, rockC * (1.0 - gD1.b * 0.2), outcrop * 0.65);
		gRock = max(gRock, outcrop * 0.8);
		// Street-level views (a few hundred metres up, near a lake): a finer grain at about 30 m a
		// tile, so the ground under the shore props is not a blurred wash.
		float fine = 1.0 - smoothstep(0.8, 4.0, dist);
		if (fine > 0.0) {
			vec4 d0 = texture2D(uDetail, vWPos.xz * 3.3 + 0.21);
			ground *= mix(1.0, mix(0.84, 1.12, d0.r) * mix(0.92, 1.05, d0.g), fine);
		}
		// Close to a lake (High quality): grass blades and soil on gentle ground, bedded and cracked
		// rock on steep faces. Rock is mapped along the face and down it, so it never smears.
		if (gClose > 0.0) {
			gCloseUv = vWPos.xz * 1.37 + 0.43;
			gD0 = tri(uDetail, 1.37, 0.43);
			float tufts = smoothstep(0.08, 0.5, gD0.a) * (1.0 - 0.6 * valley);
			vec3 grass = ground * mix(1.1, 0.7, tufts) * mix(0.84, 1.16, gD0.r);
			// Worn soil between the tufts on dry open ground.
			grass = mix(grass, vec3(0.2, 0.145, 0.09) * mix(0.8, 1.2, gD0.r), smoothstep(0.58, 0.75, gD0.g) * (0.18 + 0.3 * uGold) * veg * (1.0 - conifer));
			grass = mix(ground * mix(0.86, 1.14, gD0.r), grass, veg);
			vec3 stone = ground * mix(0.72, 1.26, gD0.r) * (1.0 - 0.5 * smoothstep(0.55, 0.95, gD0.b));
			ground = mix(ground, mix(grass, stone, smoothstep(0.35, 0.65, gRock)), gClose * ${high ? "(1.0 - uTex)" : "1.0"});
			#ifdef PHOTO
			if (uTex > 0.0) {
				// Photographed rock on the canyon walls, laid on the two upright planes and blended by
				// which way the face looks; aerial photo detail on the gentler, planted ground.
				vec3 N = normalize(vWN);
				vec2 side = pow(abs(N.xz), vec2(3.0)) + 1e-4;
				side /= side.x + side.y;
				vec2 ux = vec2(vWPos.z, vWPos.y);
				vec2 uz = vec2(vWPos.x, vWPos.y);
				float top = smoothstep(0.62, 0.92, N.y);
				vec3 wall = texture2D(u_cliff, ux * 0.55).rgb * side.x + texture2D(u_cliff, uz * 0.55).rgb * side.y;
				vec3 wall2 = texture2D(u_cliff, ux * 1.9 + 0.3).rgb * side.x + texture2D(u_cliff, uz * 1.9 + 0.3).rgb * side.y;
				vec3 flatR = texture2D(u_cliff, vWPos.xz * 0.62 + 0.17).rgb;
				vec3 mean = max(textureLod(u_cliff, vec2(0.5), 9.0).rgb, vec3(0.01));
				vec3 rk = mix(wall, flatR, top) / mean * mix(vec3(1.0), wall2 / mean, 0.55);
				// Foothill greenstone and granite: greyer than the photo's own sandstone.
				vec3 greyR = mix(vec3(0.205, 0.19, 0.165), vec3(0.3, 0.255, 0.2), smoothstep(0.3, 0.7, d3.g));
				vec3 rockP = greyR * mix(vec3(dot(rk, vec3(0.333))), rk, 0.55) * mix(0.7, 1.2, d2.g);
				rockP = mix(rockP, ground * rk, 0.25 + 0.5 * vBare);
				// Lichen and dry grass in the cracks and on ledges.
				rockP = mix(rockP, ground * 0.8, 0.45 * smoothstep(0.5, 0.75, gD0.g) * (1.0 - vBare));
				vec3 sl = detailOf(u_slope, 0.42, 0.0) * 0.55 + detailOf(u_slope, 1.35, 0.4) * 0.45;
				vec3 turfP = ground * mix(vec3(dot(sl, vec3(0.333))), sl, 0.45) * mix(0.92, 1.1, gD0.r);
				// Bare banks: cobbles and weathered clay.
				vec3 cob = detailOf(u_rockfill, 0.9, 0.0);
				turfP = mix(turfP, ground * mix(vec3(1.0), cob, 0.6), vBare);
				float rocky = smoothstep(0.22, 0.78, gRock + (rk.g - 1.0) * 0.35 + (gD0.g - 0.5) * 0.3);
				ground = mix(ground, mix(turfP, rockP, rocky), gClose * uTex);
				vec3 nx = texture2D(u_cliffN, ux * 0.55).xyz * 2.0 - 1.0;
				vec3 nz = texture2D(u_cliffN, uz * 0.55).xyz * 2.0 - 1.0;
				vec3 nt = texture2D(u_cliffN, vWPos.xz * 0.62 + 0.17).xyz * 2.0 - 1.0;
				vec3 w = vec3(0.0, nx.y, nx.x) * side.x + vec3(nz.x, nz.y, 0.0) * side.y;
				gPhotoN = mix(w, vec3(nt.x, 0.0, -nt.y), top) * rocky * gClose * uTex;
			}
			#endif
		}
		diffuseColor.rgb = mix(c, ground, gNear);
		// Drifting cloud shadows (High quality, day): soft patches about 10 km across moving with
		// the wind, more of them in a stormy month. Gone at the state view, where they would only mottle.
		if (uCloud > 0.0) {
			vec2 cuv = vWPos.xz * 0.03 + vec2(uFTime * 0.006, uFTime * 0.0025);
			float cs = smoothstep(0.5, 0.72, texture2D(uDetail, cuv).g * 0.75 + texture2D(uDetail, cuv * 2.3 + 0.4).r * 0.25);
			diffuseColor.rgb *= 1.0 - uCloud * 0.3 * cs * (1.0 - smoothstep(320.0, 900.0, dist));
		}
	}
	// Drought front (view3d drought fields): a sand wash round reservoirs far below their average,
	// a teal wash round refilling ones; the leading edge glows and shimmers (emissive below).
	// It is a map mark for the whole state: close to a lake, where the wash would only dye the hills
	// one flat colour, it fades out and the ground shows its own colours.
	gFront = vec2(0.0);
	float frontOn = uFrontOn * smoothstep(75.0, 190.0, length(cameraPosition - vWPos));
	if (frontOn > 0.0) {
		vec2 fuv = vWPos.xz / 1000.0 + 0.5;
		vec4 f = mix(texture2D(uFrontA, fuv), texture2D(uFrontB, fuv), uFrontMix);
		float ds = f.r * 2.0 - 1.0;
		float ws = f.b * 2.0 - 1.0;
		// Strength boosted so a moderately dry reservoir still reads against dry summer ground.
		float dIn = smoothstep(0.0, 0.3, ds) * min(1.0, f.g * 1.5);
		float wIn = smoothstep(0.0, 0.35, ws) * f.a * (1.0 - dIn);
		vec3 base = diffuseColor.rgb;
		float l = dot(base, vec3(0.3, 0.59, 0.11));
		diffuseColor.rgb = mix(base, vec3(0.86, 0.55, 0.24) * (0.5 + 0.75 * l), dIn * 0.9 * frontOn);
		// A fine diagonal map hatch over the dry wash (a survey-sheet mark, not a glow), so it reads
		// on tan ground too; it shows only at middle zooms (not as stripes close up, nor shimmer far out).
		float hp = (vWPos.x - vWPos.z) * 0.5;
		float hw = fwidth(hp);
		float hatch = smoothstep(0.42 - hw, 0.42 + hw, abs(fract(hp) - 0.5)) * smoothstep(0.015, 0.05, hw) * (1.0 - smoothstep(0.12, 0.3, hw));
		diffuseColor.rgb *= 1.0 - 0.2 * hatch * dIn * frontOn;
		diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.55, 0.6) * (0.6 + 0.8 * l), wIn * 0.6 * frontOn);
		float n = texture2D(uDetail, vWPos.xz * 0.018 + vec2(uFTime * 0.013, 0.0)).g;
		float shim = 0.65 + 0.35 * sin(uFTime * 2.6 + n * 14.0);
		gFront.x = (1.0 - smoothstep(0.0, 0.12, abs(ds - 0.02))) * step(0.02, f.g) * (0.45 + 0.55 * f.g) * shim * frontOn;
		gFront.y = (1.0 - smoothstep(0.0, 0.09, abs(ws - 0.02))) * step(0.02, f.a) * (0.45 + 0.55 * f.a) * shim * frontOn * (1.0 - dIn);
	}`)
			.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
	totalEmissiveRadiance += gFront.x * vec3(1.0, 0.66, 0.26) * 0.85 + gFront.y * vec3(0.3, 0.78, 0.84) * 0.42;
	if (uNight > 0.0) {
		// Moonlit rims: slopes facing away from the viewer catch a cool edge light, so ridges
		// read against the valleys behind them; valley floors sink a little darker.
		vec3 V = normalize(cameraPosition - vWPos);
		vec3 N = normalize(vWN);
		float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
		float hiGround = smoothstep(0.0, 40.0, vLY);
		totalEmissiveRadiance += uNight * vec3(0.07, 0.09, 0.14) * (rim * 0.9 + hiGround * 0.25) * diffuseColor.rgb * 3.0;
	}`)
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
	if (gNear > 0.0) {
		float e = 1.0 / 256.0;
		vec2 uv = vWPos.xz * 0.32;
		vec4 t0 = texture2D(uDetail, uv);
		float h0 = t0.r + t0.b * gRock;
		vec4 tx = texture2D(uDetail, uv + vec2(e, 0.0));
		vec4 tz = texture2D(uDetail, uv + vec2(0.0, e));
		vec2 g = vec2(tx.r + tx.b * gRock - h0, tz.r + tz.b * gRock - h0) * (5.0 + 6.0 * gRock) * (1.0 - 0.6 * gClose) * gTri.y;
		if (gClose > 0.0) {
			vec4 c0 = texture2D(uDetail, gCloseUv);
			float hc = c0.r - c0.b * gRock * 0.6;
			vec4 cx = texture2D(uDetail, gCloseUv + vec2(e, 0.0));
			vec4 cz = texture2D(uDetail, gCloseUv + vec2(0.0, e));
			g += (vec2(cx.r - cx.b * gRock * 0.6, cz.r - cz.b * gRock * 0.6) - hc) * (3.0 + 3.0 * gRock) * gClose * 0.6 * gTri.y;
		}
		normal = normalize(normal + (viewMatrix * vec4(gPhotoN * 0.9 - vec3(g.x, 0.0, g.y), 0.0)).xyz * gNear);
	}`);
	};
	return mat;
}

const AROUND = [ 0.9, 1.7 ].flatMap((r) => Array.from({ length: 8 }, (_, k) => [ Math.cos(k * Math.PI / 4) * r, Math.sin(k * Math.PI / 4) * r ]));

export function createTerrain(THREE, data, world, basins, quality) {
	const P = palette(THREE);
	const { rows, cols, north, west } = world.elev;
	const { mask: caMask, soft } = californiaMask(data, world.elev);
	const n = rows * cols;
	// San Francisco, San Pablo and Suisun bays sit inside the county outlines, so the state mask
	// counts them as land. Flood-fill from the open ocean through cells at or below sea level,
	// west of the Delta (whose islands are also below sea level but are farmland), and treat
	// what it reaches as sea.
	const mask = Float32Array.from(caMask);
	{
		const z = world.elev.data;
		const lonAt = (c) => west + c * world.dlon;
		const queue = [];
		for (let i = 0; i < n; i++) if (z[i] <= 0 && mask[i] < 0.5) queue.push(i);
		const seen = new Uint8Array(n);
		queue.forEach((i) => { seen[i] = 1; });
		while (queue.length) {
			const i = queue.pop();
			const r = Math.floor(i / cols);
			const c = i % cols;
			for (const [ dr, dc ] of [ [ 1, 0 ], [ -1, 0 ], [ 0, 1 ], [ 0, -1 ] ]) {
				const rr = r + dr;
				const cc = c + dc;
				if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
				const j = rr * cols + cc;
				if (seen[j] || z[j] > 0 || lonAt(cc) > -121.86) continue;
				seen[j] = 1;
				mask[j] = 0;
				queue.push(j);
			}
		}
	}
	world.bayMask = mask;
	const pos = new Float32Array(n * 3);
	const meta = new Float32Array(n * 3); // metres, lon, lat
	for (let r = 0; r < rows; r++) {
		const lat = north - r * world.dlat;
		for (let c = 0; c < cols; c++) {
			const lon = west + c * world.dlon;
			const i = r * cols + c;
			const m = world.elev.data[i];
			const [ x, z ] = world.project([ lon, lat ]);
			let y = world.toY(m);
			if (m <= 0 && mask[i] > 0.5) y = 0.3; // inland basins below sea level stay dry land
			const s = basins.surfaceAt(x, z);
			if (s) {
				// The basin patch is drawn over this mesh: keep the coarse cells (much wider than a
				// canyon) under everything the patch carves nearby, not only at the grid point itself.
				let low = Math.min(y, s.h);
				for (const [ dx, dz ] of AROUND) {
					const q = basins.surfaceAt(x + dx, z + dz);
					if (q) low = Math.min(low, q.h);
				}
				y += (low - y) * Math.min(1, s.w * 4) - 0.8 * s.w;
			}
			pos.set([ x, y, z ], i * 3);
			meta.set([ m, lon, lat ], i * 3);
		}
	}
	// Skip open-ocean triangles: the ocean plane is drawn first without depth, so
	// any terrain drawn later (including lake beds below sea level) covers it.
	const sea = (i) => world.elev.data[i] <= 0 && mask[i] < 0.5;
	const index = new Uint32Array((rows - 1) * (cols - 1) * 6);
	let k = 0;
	for (let r = 0; r < rows - 1; r++) {
		for (let c = 0; c < cols - 1; c++) {
			const a = r * cols + c;
			const b = a + 1;
			const d = a + cols;
			const e = d + 1;
			if (!(sea(a) && sea(d) && sea(b))) {
				index[k++] = a; index[k++] = d; index[k++] = b;
			}
			if (!(sea(b) && sea(d) && sea(e))) {
				index[k++] = b; index[k++] = d; index[k++] = e;
			}
		}
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	geom.setIndex(new THREE.BufferAttribute(index.subarray(0, k), 1));
	geom.computeVertexNormals();
	const nrm = geom.attributes.normal.array;
	const col = new Float32Array(n * 3);
	const colDry = new Float32Array(n * 3);
	const a = new THREE.Color();
	const b = new THREE.Color();
	for (let i = 0; i < n; i++) {
		const [ m, lon, lat ] = [ meta[i * 3], meta[i * 3 + 1], meta[i * 3 + 2] ];
		const r = Math.floor(i / cols), c = i % cols;
		// Feather the state highlight smoothly to 0 along the outer grid edges so the high-res
		// California rectangle blends seamlessly into the surrounding terrain mesh.
		const edge = Math.min(1, r / 6, (rows - 1 - r) / 6, c / 6, (cols - 1 - c) / 6);
		const nz = fbm(lon * 9, lat * 9, 3);
		shadeTerrain(P, mask[i] > 0.5 && m <= 0 ? 10 : m, nrm[i * 3 + 1], lon, lat, nz, soft[i] * edge, a, b);
		col.set([ a.r, a.g, a.b ], i * 3);
		colDry.set([ b.r, b.g, b.b ], i * 3);
	}
	geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
	geom.setAttribute("colorDry", new THREE.BufferAttribute(colDry, 3));
	geom.setAttribute("bare", new THREE.BufferAttribute(new Float32Array(n), 1));
	geom.setAttribute("lake", new THREE.BufferAttribute(new Float32Array(n).fill(-1), 1));

	const detail = detailTexture(THREE);
	// This month's water level of every lake, for the damp band along its shore.
	const levels = new THREE.DataTexture(new Float32Array(64 * 4).fill(-99), 64, 1, THREE.RGBAFormat, THREE.FloatType);
	levels.needsUpdate = true;
	const uniforms = { uDry: { value: 0.4 }, uDetail: { value: detail }, uNight: { value: 0 }, uGold: { value: 0.5 },
		uFrontA: { value: null }, uFrontB: { value: null }, uFrontMix: { value: 1 }, uFrontOn: { value: 0 }, uFTime: { value: 0 }, uCloud: { value: 0 }, uLevels: { value: levels }, uClose: { value: quality === "high" ? 1 : 0 } };
	const photo = photoTextures(THREE, quality);
	const mat = material(THREE, uniforms, photo);
	const mesh = new THREE.Mesh(geom, mat);
	mesh.receiveShadow = true;
	mesh.castShadow = quality === "high";

	const patchGrids = basins.basins.map((bs) => patchGrid(bs, basins, world, quality === "high" ? 84 : 46, 1));
	const built = buildPatches(THREE, P, world, basins, patchGrids);
	const patchMat = material(THREE, uniforms, photo);
	const patches = new THREE.Mesh(built.geom, patchMat);
	patchMat.polygonOffset = true;
	patchMat.polygonOffsetFactor = -2;
	patchMat.polygonOffsetUnits = -2;
	patches.receiveShadow = true;
	patches.castShadow = quality === "high";
	// High quality: a much finer patch of the basin nearest the camera, for its gorge. Built a few
	// rows a frame as the camera comes near, then drawn in place of that basin's coarse patch.
	const fineGrids = quality === "high" ? basins.basins.map((bs) => patchGrid(bs, basins, world, 0, 2)) : null;
	const fineMeshes = new Map();
	let fineOn = -1;
	let job = null;
	// The coarse triangles of other lakes' patches that lie wholly on a fine patch: drawn as well, they
	// would show through it as dark slabs. (Near another dam only that dam's own patch is there: kept.)
	const covered = new Map();
	const coveredBy = (i) => {
		if (covered.has(i)) return covered.get(i);
		const bs = basins.basins[i];
		const { u: [ u0, u1 ], v: [ v0, v1 ] } = bs.extent;
		const others = basins.basins.filter((o) => o !== bs && Math.hypot(o.cx - bs.cx, o.cz - bs.cz) < o.reach + bs.reach);
		const P0 = built.geom.attributes.position.array;
		const list = [];
		built.ranges.forEach(([ from, to ], k) => {
			if (k === i || !others.includes(basins.basins[k])) return;
			for (let t = from; t < to; t += 3) {
				let inside = true;
				for (let c = 0; inside && c < 3; c++) {
					const v = built.index[t + c] * 3;
					const [ u, w ] = bs.toLocal(P0[v], P0[v + 2]);
					inside = u > u0 && u < u1 && w > v0 && w < v1 && !others.some((o) => inGorge(o, ...o.toLocal(P0[v], P0[v + 2]), 0.8));
				}
				if (inside) list.push(t);
			}
		});
		covered.set(i, list);
		return list;
	};
	const showFine = (i) => {
		if (i === fineOn) return;
		const idx = built.geom.index;
		for (const [ k, on ] of [ [ fineOn, true ], [ i, false ] ]) {
			if (k < 0) continue;
			const [ from, to ] = built.ranges[k];
			if (on) idx.array.set(built.index.subarray(from, to), from);
			else idx.array.fill(0, from, to);
			if (fineMeshes.has(k)) fineMeshes.get(k).visible = !on;
		}
		if (fineOn >= 0) for (const t of coveredBy(fineOn)) idx.array.set(built.index.subarray(t, t + 3), t);
		if (i >= 0) {
			for (const t of coveredBy(i)) idx.array.fill(0, t, t + 3);
			// (putting the others back must not bring this one's own coarse patch back)
			idx.array.fill(0, ...built.ranges[i]);
		}
		idx.needsUpdate = true;
		fineOn = i;
	};
	function update(camera, dt = 0.006) {
		if (!fineGrids) return;
		let best = -1;
		let bd = Infinity;
		basins.basins.forEach((b, i) => {
			const [ x, z ] = b.toWorld(b.u0 - 2, 0);
			const d = Math.hypot(camera.position.x - x, camera.position.z - z) + camera.position.y * 0.5;
			// (the one shown keeps a little advantage, so two near lakes do not flicker)
			if (d * (i === fineOn ? 0.85 : 1) < bd) {
				bd = d * (i === fineOn ? 0.85 : 1);
				best = i;
			}
		});
		if (bd > 75) {
			showFine(-1);
			return;
		}
		if (fineMeshes.has(best)) {
			showFine(best);
			return;
		}
		if (!job || job.i !== best) job = { i: best, row: 0 };
		const g = fineGrids[best];
		const t0 = performance.now();
		while (job.row <= g.nu && performance.now() - t0 < dt * 1000) {
			for (let j = 0; j <= g.nv; j++) g.y(job.row, j);
			job.row++;
		}
		if (job.row <= g.nu) return;
		sink(g, rivers);
		const mesh = new THREE.Mesh(buildPatches(THREE, P, world, basins, [ g ]).geom, patchMat);
		mesh.layers.mask = patches.layers.mask; // (a lake mirrors it like the coarse one)
		mesh.receiveShadow = true;
		mesh.castShadow = true;
		mesh.visible = false;
		group.add(mesh);
		fineMeshes.set(best, mesh);
		job = null;
		showFine(best);
	}

	// The rivers lie on the smooth ground, but the triangles drawn near them are up to two units wide and
	// can stand above it, burying a reach of river. rivers: points on the water ([x, z, height]); every
	// triangle over one is lowered, as little as will do, to just under it.
	let rivers = [];
	function clearRivers(points) {
		rivers = points;
		const main = {
			at(x, z) {
				const [ lon, lat ] = world.unproject(x, z);
				const [ c, r ] = [ (lon - west) / world.dlon, (north - lat) / world.dlat ];
				const [ ci, ri ] = [ Math.floor(c), Math.floor(r) ];
				if (ci < 0 || ri < 0 || ci >= cols - 1 || ri >= rows - 1) return null;
				const [ fc, fr ] = [ c - ci, r - ri ];
				const i = ri * cols + ci;
				return fc + fr <= 1 ? [ i, 1 - fc - fr, i + 1, fc, i + cols, fr ] : [ i + cols + 1, fc + fr - 1, i + 1, 1 - fr, i + cols, 1 - fc ];
			},
			get: (k) => pos[k * 3 + 1],
			set: (k, v) => (pos[k * 3 + 1] = v),
		};
		sink(main, points);
		geom.attributes.position.needsUpdate = true;
		const P1 = built.geom.attributes.position;
		let base = 0;
		for (const g of patchGrids) {
			sink(g, points);
			for (let k = 0; k < (g.nu + 1) * (g.nv + 1); k++) P1.array[(base + k) * 3 + 1] = g.get(k);
			base += (g.nu + 1) * (g.nv + 1);
		}
		P1.needsUpdate = true;
		built.geom.computeVertexNormals();
	}

	const border = buildBorder(THREE, data, world);
	const surround = new THREE.Mesh(buildSurround(THREE, P, world), mat);
	surround.receiveShadow = true;

	const group = new THREE.Group();
	group.add(surround, mesh, patches, border);
	// Height of the drawn basin patch under a point (its triangles, not the smooth surface they
	// sample), or null outside every patch: what street-level props and animals stand on.
	function patchHeight(x, z) {
		let best = null;
		for (const grid of fineGrids ?? patchGrids) {
			const h = grid.heightAt(x, z);
			if (h !== null) best = best === null ? h : Math.max(best, h);
		}
		return best;
	}
	return {
		group,
		patchHeight,
		clearRivers,
		update,
		photo,
		detail,
		uniforms,
		// The main mesh's geometry and per-vertex metres/lon/lat, for overlays draped on it (snow).
		grid: { geom, meta, inCA: soft },
		// Golden grass: late summer and autumn, and more of it in a dry year.
		setGold(v) {
			uniforms.uGold.value = v;
		},
		get gold() {
			return uniforms.uGold.value;
		},
		setNight(v) {
			uniforms.uNight.value = v;
		},
		// Cloud-shadow amount, 0 (none) to 1 (stormy).
		setClouds(v) {
			uniforms.uCloud.value = v;
		},
		setLevels(list) {
			list.forEach((y, i) => { levels.image.data[i * 4] = y; });
			levels.needsUpdate = true;
		},
		setDryness(v) {
			uniforms.uDry.value = v;
		},
		get dryness() {
			return uniforms.uDry.value;
		},
		setBorderColor(hex, opacity) {
			border.material.color.set(hex);
			border.material.opacity = opacity;
		},
	};
}

// Grid lines along one axis of a patch: closely spaced round the dam's gorge, wide elsewhere.
// n = 0: as many as the wanted spacing needs; else that many, sharing the same proportions.
function gridLines(lo, hi, from, to, fine, coarse, ease, n) {
	const step = (x) => {
		const out = Math.max(0, from - x, x - to);
		return fine + (coarse - fine) * smoothstep(0, ease, out);
	};
	const M = 600;
	const sum = [ 0 ];
	for (let i = 0; i < M; i++) sum.push(sum[i] + (hi - lo) / M / step(lo + (hi - lo) * (i + 0.5) / M));
	const count = n || Math.round(sum[M]);
	const out = new Float32Array(count + 1);
	for (let k = 0, i = 0; k <= count; k++) {
		const want = sum[M] * k / count;
		while (i < M - 1 && sum[i + 1] < want) i++;
		out[k] = lo + (hi - lo) * Math.min(1, (i + (want - sum[i]) / (sum[i + 1] - sum[i])) / M);
	}
	out[count] = hi;
	return out;
}

// Lowers a grid's triangles to just under the given points. grid.at(x, z): the three corners of the
// triangle there and their shares, [k, w, k, w, k, w].
function sink(grid, points) {
	for (let pass = 0; pass < 3; pass++) {
		let left = 0;
		for (const [ x, z, y ] of points) {
			const t = grid.at(x, z);
			if (!t) continue;
			const over = t[1] * grid.get(t[0]) + t[3] * grid.get(t[2]) + t[5] * grid.get(t[4]) - y;
			if (over <= 1e-3) continue;
			left++;
			const k = over / (t[1] * t[1] + t[3] * t[3] + t[5] * t[5]);
			for (const c of [ 0, 2, 4 ]) grid.set(t[c], grid.get(t[c]) - k * t[c + 1]);
		}
		if (!left) break;
	}
}

// The grid of one basin's patch. Heights are worked out when first asked for.
function patchGrid(bs, basins, world, res, detail) {
	const scale = Math.max(0.55, Math.min(1, bs.Lu / 14));
	const hw = bs.dam.halfWidth;
	const near = detail === 2;
	const us = gridLines(...bs.extent.u, bs.u0 - (near ? 6 : 5), bs.u0 + hw * bs.dam.bulge + (near ? 1.2 : 0.6), near ? 0.12 : 0.3, near ? 0.45 : 1.2, near ? 12 : 5, near ? 0 : Math.round(res * scale));
	const vs = gridLines(...bs.extent.v, -hw - 1.6, hw + 1.6, near ? 0.1 : 0.3, near ? 0.4 : 1, near ? 8 : 4, near ? 0 : Math.round(res * scale * 0.85));
	const nu = us.length - 1;
	const nv = vs.length - 1;
	const ys = new Float32Array((nu + 1) * (nv + 1)).fill(NaN);
	const y = (i, j) => {
		const k = i * (nv + 1) + j;
		if (Number.isNaN(ys[k])) {
			const [ x, z ] = bs.toWorld(us[i], vs[j]);
			ys[k] = basins.surfaceAt(x, z)?.h ?? world.groundY(x, z);
			// The coarse patch's cells are wider than a spillway chute: keep them under its floor.
			if (!near && bs.spill && us[i] < bs.u0 + 0.3 && us[i] > bs.u0 - bs.canyon) {
				const [ d, floor ] = bs.chuteAt(us[i], vs[j]);
				if (d < bs.spill.width + 0.55) ys[k] = Math.min(ys[k], floor - 0.32);
			}
		}
		return ys[k];
	};
	const find = (a, x) => {
		let lo = 0;
		let hi = a.length - 2;
		while (lo < hi) {
			const m = (lo + hi + 1) >> 1;
			if (a[m] <= x) lo = m;
			else hi = m - 1;
		}
		return lo;
	};
	// The triangle over a point, or null outside: each cell is split along its (i, j + 1)-(i + 1, j)
	// diagonal (see buildPatches).
	const at = (x, z) => {
		if (Math.abs(x - bs.cx) > bs.reach * 1.5 || Math.abs(z - bs.cz) > bs.reach * 1.5) return null;
		const [ u, v ] = bs.toLocal(x, z);
		if (!(u >= us[0] && u <= us[nu] && v >= vs[0] && v <= vs[nv])) return null;
		const i = find(us, u);
		const j = find(vs, v);
		const a = (u - us[i]) / (us[i + 1] - us[i]);
		const c = (v - vs[j]) / (vs[j + 1] - vs[j]);
		const k = i * (nv + 1) + j;
		return a + c <= 1 ? [ k, 1 - a - c, k + nv + 1, a, k + 1, c ] : [ k + nv + 2, a + c - 1, k + 1, 1 - a, k + nv + 1, 1 - c ];
	};
	const get = (k) => (Number.isNaN(ys[k]) ? y(Math.floor(k / (nv + 1)), k % (nv + 1)) : ys[k]);
	return {
		bs, us, vs, nu, nv, y, at, get,
		set: (k, h) => (ys[k] = h),
		heightAt(x, z) {
			const t = at(x, z);
			return t && t[1] * get(t[0]) + t[3] * get(t[2]) + t[5] * get(t[4]);
		},
	};
}

// Is a point (in dam o's own coordinates) in that dam's gorge, or within pad of it?
const inGorge = (o, u, v, pad = 0) => u > o.u0 - 8 - pad && u < o.u0 + 2 + pad && Math.abs(v) < o.dam.halfWidth + 3 + pad;

// One mesh over the given grids. A cell inside another dam's gorge is left out: that dam's own,
// finely drawn patch shows there.
function buildPatches(THREE, P, world, basins, grids) {
	const positions = [];
	const colors = [];
	const colorsDry = [];
	const bare = [];
	const lake = [];
	const order = new Map(basins.basins.map((b, i) => [ b, i ]));
	const indices = [];
	const ranges = [];
	const a = new THREE.Color();
	const b = new THREE.Color();
	const bank = new THREE.Color();
	let base = 0;
	for (const g of grids) {
		const { bs, us, vs, nu, nv, y } = g;
		const from = indices.length;
		const others = basins.basins.filter((o) => o !== bs && Math.hypot(o.cx - bs.cx, o.cz - bs.cz) < o.reach + bs.reach);
		const zones = [];
		const info = [];
		for (let i = 0; i <= nu; i++) {
			for (let j = 0; j <= nv; j++) {
				const [ x, z ] = bs.toWorld(us[i], vs[j]);
				const s = basins.surfaceAt(x, z);
				const [ lon, lat ] = world.unproject(x, z);
				positions.push(x, y(i, j), z);
				zones.push(s ? s.zone : "outside");
				info.push([ world.metresAt(lon, lat), lon, lat, s ]);
			}
		}
		// Local u runs along eu and v along ev; pick the winding that faces up.
		const flip = bs.eu[0] * bs.ev[1] - bs.eu[1] * bs.ev[0] > 0;
		for (let i = 0; i < nu; i++) {
			for (let j = 0; j < nv; j++) {
				if (others.length) {
					const u = (us[i] + us[i + 1]) / 2;
					const v = (vs[j] + vs[j + 1]) / 2;
					const [ x, z ] = bs.toWorld(u, v);
					if (!inGorge(bs, u, v) && others.some((o) => inGorge(o, ...o.toLocal(x, z)))) continue;
				}
				const p0 = base + i * (nv + 1) + j;
				const p1 = p0 + 1;
				const p2 = p0 + nv + 1;
				const p3 = p2 + 1;
				if (flip) indices.push(p0, p1, p2, p1, p3, p2);
				else indices.push(p0, p2, p1, p1, p2, p3);
			}
		}
		for (let i = 0; i <= nu; i++) {
			for (let j = 0; j <= nv; j++) {
				const idx = i * (nv + 1) + j;
				// Slope from neighbouring heights (cheap normal.y estimate).
				const [ i0, i1 ] = [ Math.max(0, i - 1), Math.min(nu, i + 1) ];
				const [ j0, j1 ] = [ Math.max(0, j - 1), Math.min(nv, j + 1) ];
				const gy = (y(i1, j) - y(i0, j)) / (us[i1] - us[i0]);
				const gx = (y(i, j1) - y(i, j0)) / (vs[j1] - vs[j0]);
				const slopeY = 1 / Math.sqrt(1 + gx * gx + gy * gy);
				const [ m, lon, lat, s ] = info[idx];
				const nz = fbm(lon * 9, lat * 9, 3);
				shadeTerrain(P, m, slopeY, lon, lat, nz, 1, a, b);
				const zone = zones[idx];
				if (s && zone !== "outside") {
					const h = y(i, j);
					const own = basins.byId.get(s.basinId) ?? bs;
					if (zone !== "bowl") {
						// Open-country lakes ease into their surroundings: little bare cliff at the shore.
						const cliff = smoothstep(0.85, 0.55, slopeY) * s.w * (1 - 0.7 * (own.gentle ?? 0));
						a.lerp(P.cliff, cliff);
						b.lerp(P.cliff, cliff);
					}
					if (s.bare > 0) {
						// Bathtub ring: clay banks in two tones; darker silt lower down.
						const depth = (own.P - h) / own.D;
						const band = smoothstep(0.42, 0.62, fbm(lon * 60 + h, lat * 60, 2));
						bank.copy(P.mineral).lerp(P.mineralBand, band * 0.7).lerp(P.mineralWet, smoothstep(0.45, 1, depth) * 0.7);
						a.lerp(bank, s.bare);
						b.lerp(bank, s.bare);
					}
				}
				colors.push(a.r, a.g, a.b);
				colorsDry.push(b.r, b.g, b.b);
				bare.push(s?.bare ?? 0);
				lake.push(s && zone !== "outside" ? order.get(basins.byId.get(s.basinId) ?? bs) : order.get(bs));
			}
		}
		base += (nu + 1) * (nv + 1);
		ranges.push([ from, indices.length ]);
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
	geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
	geom.setAttribute("colorDry", new THREE.Float32BufferAttribute(colorsDry, 3));
	geom.setAttribute("bare", new THREE.Float32BufferAttribute(bare, 1));
	geom.setAttribute("lake", new THREE.Float32BufferAttribute(lake, 1));
	const index = new Uint32Array(indices);
	geom.setIndex(new THREE.BufferAttribute(index.slice(), 1));
	geom.computeVertexNormals();
	return { geom, index, ranges };
}

// Coarse terrain of the wider region, under and around the detailed grid.
function buildSurround(THREE, P, world) {
	const g = world.elev.surround;
	const inner = world.elev;
	const dlat = (g.north - g.south) / (g.rows - 1);
	const dlon = (g.east - g.west) / (g.cols - 1);
	const n = g.rows * g.cols;
	const pos = new Float32Array(n * 3);
	const col = new Float32Array(n * 3);
	const a = new THREE.Color();
	const b = new THREE.Color();
	const margin = 1.5;
	const inside = new Uint8Array(n);
	for (let r = 0; r < g.rows; r++) {
		const lat = g.north - r * dlat;
		for (let c = 0; c < g.cols; c++) {
			const lon = g.west + c * dlon;
			const i = r * g.cols + c;
			const m = g.data[i];
			const [ x, z ] = world.project([ lon, lat ]);
			// Only recess the surround mesh where it sits underneath the detailed inner grid;
			// outside the inner grid, keep true elevation so there is no step shadow at the border.
			const underInner = lat <= inner.north && lat >= inner.south && lon >= inner.west && lon <= inner.east;
			pos.set([ x, world.toY(m) - (underInner ? 0.35 : 0.04), z ], i * 3);
			shadeTerrain(P, m, 0.95, lon, lat, fbm(lon * 4, lat * 4, 2), 0, a, b);
			col.set([ a.r, a.g, a.b ], i * 3);
			inside[i] = lat < inner.north - margin * dlat && lat > inner.south + margin * dlat
				&& lon > inner.west + margin * dlon && lon < inner.east - margin * dlon ? 1 : 0;
		}
	}
	const sea = (i) => g.data[i] <= 0;
	const index = [];
	for (let r = 0; r < g.rows - 1; r++) {
		for (let c = 0; c < g.cols - 1; c++) {
			const p0 = r * g.cols + c;
			const p1 = p0 + 1;
			const p2 = p0 + g.cols;
			const p3 = p2 + 1;
			if (inside[p0] && inside[p1] && inside[p2] && inside[p3]) continue;
			if (!(sea(p0) && sea(p2) && sea(p1))) index.push(p0, p2, p1);
			if (!(sea(p1) && sea(p2) && sea(p3))) index.push(p1, p2, p3);
		}
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
	geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
	geom.setAttribute("colorDry", new THREE.BufferAttribute(col.slice(), 3));
	geom.setAttribute("bare", new THREE.BufferAttribute(new Float32Array(n), 1));
	geom.setAttribute("lake", new THREE.BufferAttribute(new Float32Array(n).fill(-1), 1));
	geom.setIndex(index);
	geom.computeVertexNormals();
	return geom;
}

function buildBorder(THREE, data, world) {
	const pts = [];
	const polys = data.outline.type === "MultiPolygon" ? data.outline.coordinates : [ data.outline.coordinates ];
	for (const poly of polys) {
		const ring = poly[0];
		for (let i = 1; i < ring.length; i++) {
			const [ ax, az ] = world.project(ring[i - 1]);
			const [ bx, bz ] = world.project(ring[i]);
			const ay = Math.max(0.3, world.groundY(ax, az)) + 0.5;
			const by = Math.max(0.3, world.groundY(bx, bz)) + 0.5;
			pts.push(ax, ay, az, bx, by, bz);
		}
	}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
	return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }));
}
