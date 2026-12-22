// Water surfaces: one instanced mesh for every reservoir lake and a large ocean
// plane. Shared shader: layered ripples, Fresnel sky reflection and sun glint; lakes add
// colour by depth, bank reflections, a lapping edge, and from afar a faint pull toward each
// reservoir's "% full" colour.
import { SEA_Y } from "./world.js";

const VERT = `
	varying vec3 vWorld;
	varying vec3 vTint;
	varying float vHi;
	varying vec2 vUv;
	varying float vYl;
	#ifdef USE_INSTANCING
		attribute float aHighlight;
		attribute float aRow;
		attribute float aFull;
		attribute vec2 aArch;
	#endif
	varying vec2 vArch;
	varying float vRow;
	varying float vFull;
	void main() {
		vUv = uv;
		vec4 p = vec4(position, 1.0);
		#ifdef USE_INSTANCING
			p = instanceMatrix * p;
			vHi = aHighlight;
			vRow = aRow;
			vFull = aFull;
			vArch = aArch;
		#else
			vArch = vec2(0.0, 1.0);
			vHi = 0.0;
			vRow = -1.0;
			vFull = 0.0;
		#endif
		#ifdef USE_INSTANCING_COLOR
			vTint = instanceColor;
		#else
			vTint = vec3(0.0);
		#endif
		vec4 w = modelMatrix * p;
		vWorld = w.xyz;
		vYl = p.y; // height before the land's zoom-dependent vertical scale
		gl_Position = projectionMatrix * viewMatrix * w;
	}`;

const FRAG = `
	uniform float uTime;
	uniform float uScale;
	uniform float uTintMix;
	uniform float uAlpha;
	uniform vec3 uSunDir;
	uniform vec3 uSunColor;
	uniform vec3 uSkyTop;
	uniform vec3 uSkyHorizon;
	uniform vec3 uDeep;
	uniform vec3 uShallow;
	uniform vec3 uFogColor;
	uniform float uFogNear;
	uniform float uFogFar;
	uniform float uClip;
	uniform float uLift;
	uniform vec3 uMoonDir;
	uniform sampler2D uBed;
	uniform float uRows;
	uniform float uBedScale;
	uniform float uHigh;
	uniform float uPixel; // world units across one pixel, one unit from the camera
	varying vec2 vArch;
	uniform vec3 uSand;
	uniform vec3 uFoamCol;
	varying float vRow;
	varying float vFull;
	varying vec3 vWorld;
	varying vec3 vTint;
	varying float vHi;
	varying vec2 vUv;
	varying float vYl;
	float gDist;

	float whash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
	float wnoise(vec2 p) {
		vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
		return mix(mix(whash(i), whash(i + vec2(1.0, 0.0)), f.x), mix(whash(i + vec2(0.0, 1.0)), whash(i + vec2(1.0, 1.0)), f.x), f.y);
	}

	// Each wave fades out with distance before it can alias into moire.
	vec3 wave(vec2 p, vec2 dir, float freq, float speed, float amp) {
		float ph = dot(p, dir) * freq + uTime * speed;
		float lod = 1.0 / (1.0 + gDist * freq * uScale * 0.011);
		return vec3(dir * cos(ph) * freq * amp, sin(ph) * amp) * lod;
	}

	// A band of fine ripples: the slope of smooth noise, drifting with the wind. It fades out
	// before a ripple gets smaller than a couple of pixels, so it never shimmers.
	vec2 ripple(vec2 p, float freq, float px, vec2 drift) {
		float keep = 1.0 - smoothstep(0.18, 0.5, px * freq);
		if (keep <= 0.0) return vec2(0.0);
		vec2 q = p * freq + drift * uTime;
		const float e = 0.35;
		float a = wnoise(q);
		return vec2(wnoise(q + vec2(e, 0.0)) - a, wnoise(q + vec2(0.0, e)) - a) / e * keep;
	}

	// A reservoir. Colour comes from the depth over the lake's own bed: water takes out red
	// light first, then green, so the bed shows through at the edge, the shallows turn green
	// and the deep basin goes dark blue.
	void lake(float depth, float shoreN) {
		vec3 V = normalize(cameraPosition - vWorld);
		float px = gDist * uPixel / max(0.25, V.y);
		vec2 p = vWorld.xz;
		// Gusts: ruffled patches and calmer lanes between them.
		float gust = smoothstep(0.25, 0.75, wnoise(p * 0.16 + vec2(uTime * 0.03, -uTime * 0.015)) * 0.7 + wnoise(p * 0.5 - uTime * 0.02) * 0.3);
		float sheltered = smoothstep(0.02, 0.6, depth);
		// Two scales: chop about 300 m across, and fine ripples on it.
		vec2 chop = ripple(p + vec2(p.y, -p.x) * 0.15, 3.1, px, vec2(0.22, 0.13));
		vec2 slope = chop * 0.06 * (0.5 + 0.5 * gust);
		if (uHigh > 0.5) slope += ripple(p.yx * vec2(1.0, 1.6), 9.5, px, vec2(-0.5, 0.42)).yx * 0.065 * (0.25 + 0.75 * gust);
		slope *= 0.35 + 0.65 * sheltered;
		vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
		float ndv = max(dot(n, V), 0.0);
		float fres = 0.025 + 0.975 * pow(1.0 - ndv, 5.0);
		vec3 R = reflect(-V, n);
		vec3 sky = mix(uSkyHorizon, uSkyTop, clamp(R.y * 1.4, 0.0, 1.0));
		if (uHigh > 0.5) {
			vec2 cp = R.xz / max(R.y, 0.12) * 0.9 + vec2(uTime * 0.012, uTime * 0.005);
			float cl = wnoise(cp) * 0.62 + wnoise(cp * 2.7 + 3.1) * 0.38;
			sky = mix(sky, mix(vec3(0.97, 0.98, 1.0), uSkyHorizon, 0.25), smoothstep(0.52, 0.86, cl) * 0.55 * (1.0 - uLift));
		}
		// Near the shore the water mirrors the banks, not the sky: a darker, browner band that
		// fades toward open water (depth stands in for the distance to the shore).
		float close = 1.0 - smoothstep(60.0, 220.0, gDist);
		float nearShore = (1.0 - smoothstep(0.1, 0.9, depth)) * close;
		vec3 hills = mix(vec3(0.16, 0.17, 0.1), vec3(0.32, 0.25, 0.16), wnoise(p * 0.6));
		sky = mix(sky, hills * (1.0 - 0.75 * uLift), nearShore * 0.7);
		float lit = 1.0 - 0.75 * uLift;
		vec3 through = exp(-max(depth, 0.0) * vec3(6.5, 2.7, 2.1));
		float basin = smoothstep(0.5, 4.5, depth);
		vec3 water = mix(uShallow * 1.1, uDeep, smoothstep(0.1, 1.1, depth)) * mix(1.0, 0.62, basin);
		// Wind-ruffled water is a touch lighter; slow patches of silt keep a big lake from being one flat colour.
		water *= 0.93 + 0.12 * gust + 0.1 * (wnoise(p * 0.33 + 7.0) - 0.5);
		vec3 bed = uSand * vec3(0.62, 0.56, 0.48) * lit;
		vec3 body = mix(water * mix(1.0, 0.6, uLift), bed, through);
		body = mix(body, vTint, uTintMix * smoothstep(45.0, 220.0, gDist));
		body *= 1.0 - 0.6 * uLift;
		vec3 col = mix(body, sky, fres * mix(0.85, 0.94, uLift));
		// A thin broken line of foam lapping at the edge.
		float lapN = wnoise(p * 7.0 + vec2(uTime * 0.25, -uTime * 0.18));
		float lapAt = 0.03 + 0.018 * sin(uTime * 0.9 + p.x * 1.7 + p.y * 1.3);
		float lap = (1.0 - smoothstep(0.012, 0.03, abs(depth + shoreN * 0.4 - lapAt))) * close;
		col = mix(col, uFoamCol * (1.0 - 0.8 * uLift), lap * smoothstep(0.35, 0.8, lapN) * 0.5);
		// Sun (or moon) glint: a sharp spark on the ripples in a soft broad sheen.
		float rs = max(dot(R, uSunDir), 0.0);
		col += uSunColor * (pow(rs, 260.0) * 2.4 + pow(rs, 28.0) * 0.16 * (0.5 + 0.5 * gust)) * (1.0 - 0.85 * uLift);
		col += vec3(0.9, 0.95, 1.0) * vHi * mix(0.05, 0.012, uLift);
		// Moon path: a broken, stretched band of glints across the water toward the camera.
		if (uLift > 0.0) {
			vec3 Rn = normalize(R);
			float az = dot(normalize(Rn.xz + vec2(1e-5)), normalize(uMoonDir.xz));
			float del = Rn.y - uMoonDir.y;
			float path = smoothstep(0.9975, 0.99985, az) * exp(-del * del * 70.0);
			float disc = pow(max(dot(Rn, uMoonDir), 0.0), 600.0);
			col += uLift * uSunColor * (path * 0.12 * (1.0 - ndv) * (1.0 - ndv) + disc * 0.3);
		}
		float fog = smoothstep(uFogNear, uFogFar, gDist);
		// The water thins to nothing over its last few metres, so the waterline is soft, not cut.
		float edgeA = smoothstep(0.0, mix(0.11, 0.05, close), depth + shoreN * 0.6);
		gl_FragColor = vec4(mix(col, uFogColor, fog), uAlpha * edgeA);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}

	void main() {
		if (uClip > 0.5) {
			// Keep lake water inside its basin outline (plane spans u -0.82..1.45, v -1.45..1.45).
			float un = mix(-0.82, 1.45, vUv.x);
			float vn = (vUv.y - 0.5) * 2.9;
			if (length(vec2(un, vn)) > 1.32) discard;
			// Never below the dam: an arch wall bows upstream, and the lake ends at its face.
			float ta = (vUv.y - 0.5) / vArch.y;
			if (vUv.x < vArch.x * max(0.0, 1.0 - ta * ta)) discard;
		}
		// Water depth from the lake's bed map (depth below full pool): crisp organic shoreline and
		// shallow-to-deep colour.
		float depth = 6.0;
		float shoreN = 0.0;
		if (vRow >= 0.0) {
			float below = texture2D(uBed, vec2(vUv.x, (vRow + vUv.y) / uRows)).r * uBedScale;
			shoreN = (wnoise(vWorld.xz * 2.4) - 0.5) * 0.035;
			depth = vYl - (vFull - below);
			if (depth < 0.0) discard;
		}
		gDist = length(cameraPosition - vWorld);
		if (vRow >= 0.0) {
			lake(depth, shoreN);
			return;
		}
		vec2 p = vWorld.xz * uScale;
		// Organic domain warp breaks up regular sine-wave grids into natural wind-driven chop.
		vec2 warp = vec2(wnoise(p * 0.75 + uTime * 0.08), wnoise(p * 0.75 + vec2(5.2, -3.1) - uTime * 0.06)) - 0.5;
		vec2 pw = p + warp * 0.95;
		// Wind-gust patches modulate ripple energy across the lake surface so it never looks uniform.
		float gust = 0.68 + 0.64 * wnoise(vWorld.xz * 0.19 + vec2(uTime * 0.04, -uTime * 0.02));
		vec3 g = wave(pw, normalize(vec2(0.83, 0.55)), 2.3, 1.15, 0.028)
			+ wave(pw, normalize(vec2(0.28, -0.96)), 3.7, 1.05, 0.024)
			+ wave(pw, normalize(vec2(-0.62, 0.78)), 5.3, 1.65, 0.02)
			+ wave(pw, normalize(vec2(0.95, -0.31)), 8.4, 2.1, 0.014)
			+ wave(pw, normalize(vec2(0.15, -0.99)), 13.1, 2.6, 0.009)
			+ wave(pw, normalize(vec2(-0.88, -0.47)), 19.3, 3.2, 0.006);
		g *= gust;
		vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
		vec3 V = normalize(cameraPosition - vWorld);
		float ndv = max(dot(n, V), 0.0);
		float fres = 0.035 + 0.965 * pow(1.0 - ndv, 4.8);
		vec3 R = reflect(-V, n);
		vec3 sky = mix(uSkyHorizon, uSkyTop, clamp(R.y * 1.4, 0.0, 1.0));
		// Drifting clouds in the reflection (High quality): the sky dome is a plain gradient, so
		// without them calm water looks painted.
		if (uHigh > 0.5) {
			vec2 cp = R.xz / max(R.y, 0.12) * 0.9 + vec2(uTime * 0.012, uTime * 0.005);
			float cl = wnoise(cp) * 0.62 + wnoise(cp * 2.7 + 3.1) * 0.38;
			sky = mix(sky, mix(vec3(0.97, 0.98, 1.0), uSkyHorizon, 0.25), smoothstep(0.52, 0.86, cl) * 0.55 * (1.0 - uLift));
		}
		float deepness = 0.6;
		vec3 shallowCol = uShallow * 1.05;
		vec3 body = mix(shallowCol, uDeep * mix(0.94, 0.6, uLift), deepness) * (0.94 + 0.12 * g.z / 0.1);
		// Keep the subtle % full tint for state overview; close up, water stays natural blue-teal (never muddy purple).
		body = mix(body, vTint, uTintMix * smoothstep(45.0, 220.0, gDist));
		// Night: the water body goes dark and the surface is mostly reflection.
		body *= 1.0 - 0.6 * uLift;
		vec3 col = mix(body, sky, fres * mix(0.72, 0.94, uLift));
		float spec = pow(max(dot(R, uSunDir), 0.0), 220.0);
		float specSoft = pow(max(dot(R, uSunDir), 0.0), 36.0);
		// The sun's glint + gentle wind-ripple shimmer; at night the moon's is much fainter.
		col += uSunColor * (spec * 2.3 + specSoft * 0.14 * gust) * (1.0 - 0.85 * uLift);
		col += vec3(0.9, 0.95, 1.0) * vHi * mix(0.05, 0.012, uLift);
		float fog = smoothstep(uFogNear, uFogFar, gDist);
		gl_FragColor = vec4(mix(col, uFogColor, fog), uAlpha);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

export function waterUniforms(THREE, quality = "high") {
	return {
		uTime: { value: 0 },
		uHigh: { value: quality === "high" ? 1 : 0 },
		uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.4).normalize() },
		uSunColor: { value: new THREE.Color(0xfff2d8) },
		uSkyTop: { value: new THREE.Color(0x5b8fd0) },
		uSkyHorizon: { value: new THREE.Color(0xcfe0ee) },
		uFogColor: { value: new THREE.Color(0xcfe0ee) },
		uFogNear: { value: 900 },
		uFogFar: { value: 2600 },
		uLift: { value: 0 },
		uPixel: { value: 0.001 },
		uMoonDir: { value: new THREE.Vector3(0, 0.3, -1).normalize() },
	};
}

function makeMaterial(THREE, shared, own) {
	return new THREE.ShaderMaterial({
		vertexShader: VERT,
		fragmentShader: FRAG,
		uniforms: { ...shared, ...own },
		transparent: own.uAlpha.value < 1,
	});
}

// Depth below the full pool for every lake, sampled over its water plane, packed one lake
// per band of rows into a byte texture (linear filtering works everywhere).
const BED_W = 64;
const BED_H = 48;
function bedAtlas(THREE, basins) {
	const list = basins.basins;
	const below = new Float32Array(BED_W * BED_H * list.length);
	let scale = 0.5;
	list.forEach((b, k) => {
		for (let j = 0; j < BED_H; j++) {
			for (let i = 0; i < BED_W; i++) {
				// Same mapping as the plane: uv.x along u from u0 to 1.45 Lu, uv.y across v.
				const u = b.u0 + (b.Lu * 1.45 - b.u0) * (i + 0.5) / BED_W;
				const v = (0.5 - (j + 0.5) / BED_H) * 2.9 * b.Lv;
				const [ x, z ] = b.toWorld(u, v);
				const sfc = basins.surfaceAt(x, z);
				const d = Math.max(0, b.P - (sfc ? sfc.h : b.P + 1));
				below[(k * BED_H + j) * BED_W + i] = d;
				scale = Math.max(scale, d);
			}
		}
	});
	const bytes = new Uint8Array(below.length * 4);
	below.forEach((d, n) => {
		bytes[n * 4] = Math.round(d / scale * 255);
		bytes[n * 4 + 3] = 255;
	});
	const tex = new THREE.DataTexture(bytes, BED_W, BED_H * list.length, THREE.RGBAFormat);
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearFilter;
	tex.needsUpdate = true;
	return { tex, scale };
}

export function createLakes(THREE, basins, shared) {
	const list = basins.basins;
	const geom = new THREE.PlaneGeometry(1, 1);
	geom.rotateX(-Math.PI / 2);
	geom.setAttribute("aHighlight", new THREE.InstancedBufferAttribute(new Float32Array(list.length), 1));
	geom.setAttribute("aRow", new THREE.InstancedBufferAttribute(new Float32Array(list.map((_, k) => k)), 1));
	geom.setAttribute("aFull", new THREE.InstancedBufferAttribute(new Float32Array(list.map((b) => b.P)), 1));
	// Arch clip in the plane's uv: bow depth along u, and the wall's half-width across v.
	const span = (b) => b.Lu * 1.45 - b.u0;
	geom.setAttribute("aArch", new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => [ b.dam.bulge * b.dam.halfWidth / span(b), b.dam.halfWidth / (2.9 * b.Lv) ])), 2));
	const bed = bedAtlas(THREE, basins);
	const mat = makeMaterial(THREE, shared, {
		uScale: { value: 0.9 },
		uTintMix: { value: 0.05 },
		uClip: { value: 1 },
		uAlpha: { value: 0.985 },
		uDeep: { value: new THREE.Color(0x134a66) },
		uShallow: { value: new THREE.Color(0x276a7d) },
		uBed: { value: bed.tex },
		uRows: { value: list.length },
		uBedScale: { value: bed.scale },
		uSand: { value: new THREE.Color(0xa69b7e) },
		uFoamCol: { value: new THREE.Color(0xf0f7f8) },
	});
	const mesh = new THREE.InstancedMesh(geom, mat, list.length);
	mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
	mesh.frustumCulled = false;
	mesh.renderOrder = 2;

	const m = new THREE.Matrix4();
	const basis = new THREE.Matrix4();
	const c = new THREE.Color();
	return {
		mesh,
		// levels[i]: water surface Y; tints[i]: hex/css colour per reservoir; visible[i]
		apply(levels, tints, visible) {
			list.forEach((b, i) => {
				const uMin = b.u0;
				const uMax = b.Lu * 1.45;
				const mid = (uMin + uMax) / 2;
				const [ x, z ] = b.toWorld(mid, 0);
				const sx = visible[i] ? uMax - uMin : 0.0001;
				const sz = visible[i] ? 2.9 * b.Lv : 0.0001;
				basis.makeBasis(new THREE.Vector3(b.eu[0], 0, b.eu[1]), new THREE.Vector3(0, 1, 0), new THREE.Vector3(b.ev[0], 0, b.ev[1]));
				m.makeScale(sx, 1, sz).premultiply(basis).setPosition(x, levels[i], z);
				mesh.setMatrixAt(i, m);
				mesh.instanceColor.setXYZ(i, ...c.set(tints[i]).toArray());
			});
			mesh.instanceMatrix.needsUpdate = true;
			mesh.instanceColor.needsUpdate = true;
		},
		setHighlight(index) {
			const arr = geom.attributes.aHighlight.array;
			arr.fill(0);
			if (index >= 0) arr[index] = 1;
			geom.attributes.aHighlight.needsUpdate = true;
		},
	};
}

export function createOcean(THREE, shared) {
	const geom = new THREE.PlaneGeometry(9000, 9000);
	geom.rotateX(-Math.PI / 2);
	const mat = makeMaterial(THREE, shared, {
		uScale: { value: 0.3 },
		uTintMix: { value: 0 },
		uClip: { value: 0 },
		uAlpha: { value: 1 },
		uDeep: { value: new THREE.Color(0x163a52) },
		uShallow: { value: new THREE.Color(0x2c6178) },
		uBed: { value: null },
		uRows: { value: 1 },
		uBedScale: { value: 1 },
		uSand: { value: new THREE.Color(0) },
		uFoamCol: { value: new THREE.Color(0) },
	});
	mat.depthWrite = false;
	const mesh = new THREE.Mesh(geom, mat);
	mesh.position.y = SEA_Y + 0.12;
	mesh.renderOrder = -5; // right after the sky, before any terrain
	return { mesh, material: mat };
}
