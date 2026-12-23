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
	#ifdef REAL
		attribute float aBed;
		uniform float uLevel;
		uniform float uPool;
		uniform float uPicked;
		uniform vec3 uTint;
		varying float vBed;
	#endif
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
		#ifdef REAL
			p.y = uLevel;
			vBed = aBed;
			vRow = 0.0;
			vFull = uPool;
			vHi = uPicked;
			vTint = uTint;
		#endif
		vec4 w = modelMatrix * p;
		vWorld = w.xyz;
		vYl = p.y; // height before the land's zoom-dependent vertical scale
		#ifdef USE_INSTANCING
			// A lake's sheet lies a touch high, so the edge of the water is drawn from its depth map
			// (with coves and points) and not where a flat sheet cuts the ground's triangles.
			w.y += 0.02;
		#endif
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
	uniform vec2 uBedCells;
	uniform float uHigh;
	uniform float uPixel; // world units across one pixel, one unit from the camera
	uniform sampler2D uNoise;
	uniform sampler2D uWaves;
	uniform sampler2D uRefl;
	uniform mat4 uReflMat;
	uniform float uReflLake;
	uniform float uReflOn;
	uniform float uGold;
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
	#ifdef REAL
		varying float vBed;
	#endif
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

	// The bed map read through a smooth (cubic) filter, so its cells never show in the shoreline.
	float bedBelow(vec2 uv) {
		vec2 size = vec2(uBedCells.x, uBedCells.y * uRows);
		vec2 p = vec2(uv.x, (vRow + clamp(uv.y, 0.5 / uBedCells.y, 1.0 - 0.5 / uBedCells.y)) / uRows) * size;
		if (uHigh < 0.5) return texture2D(uBed, p / size).r;
		vec2 i = floor(p - 0.5) + 0.5;
		vec2 f = p - i;
		vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
		vec2 w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f);
		vec2 w3 = f * f * f / 6.0;
		vec2 w2 = 1.0 - w0 - w1 - w3;
		vec2 g0 = w0 + w1;
		vec2 g1 = w2 + w3;
		vec2 a = (i - 1.0 + w1 / g0) / size;
		vec2 b = (i + 1.0 + w3 / g1) / size;
		return (texture2D(uBed, vec2(a.x, a.y)).r * g0.x + texture2D(uBed, vec2(b.x, a.y)).r * g1.x) * g0.y
			+ (texture2D(uBed, vec2(a.x, b.y)).r * g0.x + texture2D(uBed, vec2(b.x, b.y)).r * g1.x) * g1.y;
	}

	// One layer of wind waves: the slope of the shared wave surface, turned by an angle (as its cosine
	// and sine), at some number of tiles per unit, drifting with the wind.
	vec2 waves(vec2 p, vec2 turn, float freq, vec2 drift) {
		vec2 q = vec2(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x) * freq + drift * uTime;
		vec2 g = texture2D(uWaves, q).rg - 0.5;
		return vec2(g.x * turn.x + g.y * turn.y, -g.x * turn.y + g.y * turn.x);
	}

	// A reservoir. depth: of the water here; drawn: how far the lake is down from full, 0..1.
	void lake(float depth, float drawn) {
		vec3 V = normalize(cameraPosition - vWorld);
		vec2 p = vWorld.xz;
		vec4 slow = texture2D(uNoise, p * 0.021 + vec2(uTime * 0.0016, -uTime * 0.0009));
		vec4 grain = texture2D(uNoise, p * 0.35);
		float close = 1.0 - smoothstep(60.0, 220.0, gDist);
		// Wind: gusts ruffle the lake in patches with glassy lanes between, and it lies calm along the shore.
		float gust = smoothstep(0.3, 0.72, slow.r * 0.65 + texture2D(uNoise, p * 0.072 - vec2(uTime * 0.004, uTime * 0.002)).r * 0.35);
		float open = smoothstep(0.02, 0.7, depth);
		vec2 g = waves(p, vec2(0.921, 0.389), 0.13, vec2(0.011, 0.004)) * 0.6;
		g += waves(p, vec2(0.342, -0.94), 0.37, vec2(-0.02, 0.026));
		#ifdef HIGH
			g += waves(p, vec2(-0.72, 0.694), 1.13, vec2(0.06, -0.04)) * (0.35 + 0.9 * gust);
			g += waves(p, vec2(0.65, 0.76), 3.7, vec2(0.13, 0.17)) * (0.1 + 1.0 * gust) * (1.0 - smoothstep(6.0, 30.0, gDist));
		#endif
		float ruffle = (0.25 + 0.75 * gust) * (0.25 + 0.75 * open);
		g *= 0.3 * ruffle;
		vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
		float ndv = max(dot(n, V), 0.02);
		// Waves too small to see still tilt the water: seen low, a ruffled lake never quite mirrors.
		float fres = 0.025 + 0.975 * pow(1.0 - ndv, 4.4) * (1.0 - 0.22 * ruffle);
		vec3 R = reflect(-V, n);
		R.y = abs(R.y) + 0.05 * ruffle;
		vec3 sky = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y, 0.0, 1.0), 0.55));
		#ifdef HIGH
			vec2 cp = R.xz / max(R.y, 0.15) * 0.11 + vec2(uTime * 0.0012, uTime * 0.0005);
			float cl = texture2D(uNoise, cp).r;
			sky = mix(sky, mix(vec3(0.97, 0.98, 1.0), uSkyHorizon, 0.25), smoothstep(0.5, 0.8, cl) * 0.5 * (1.0 - uLift));
		#endif
		vec3 sun = uSunColor * mix(1.5, 0.3, uLift) * (0.18 + 0.82 * max(uSunDir.y, 0.0));
		vec3 light = sun + mix(uSkyHorizon, uSkyTop, 0.45) * mix(0.5, 1.6, uLift);
		// The hills stand in the water: their real picture on the lake in view, a plain dark band elsewhere.
		vec3 hills = mix(vec3(0.045, 0.06, 0.025), vec3(0.17, 0.13, 0.065), uGold) * light * 0.7;
		float band = (1.0 - smoothstep(0.05, 0.2, R.y + (grain.r - 0.5) * 0.08)) * close * 0.8;
		vec3 mirror = mix(sky, hills, band);
		#ifdef HIGH
			if (uReflOn > 0.0 && abs(vRow - uReflLake) < 0.5) {
				vec4 at = uReflMat * vec4(vWorld, 1.0);
				vec2 uv = at.xy / at.w;
				vec2 off = vec2(dot(g, vec2(V.z, -V.x)), dot(g, V.xz)) * vec2(0.10, 0.34);
				// Ripples smear a reflection up and down more than sideways.
				vec4 r = texture2D(uRefl, uv + off, 0.6 + 1.6 * ruffle) * 0.5
					+ texture2D(uRefl, uv + off * 1.9 + vec2(0.0, 0.006), 1.0 + 1.6 * ruffle) * 0.3
					+ texture2D(uRefl, uv + off * 0.4 - vec2(0.0, 0.008), 1.0 + 1.6 * ruffle) * 0.2;
				vec3 real = sky * (1.0 - clamp(r.a, 0.0, 1.0)) + r.rgb;
				mirror = mix(mirror, real, uReflOn);
			}
		#endif

		// Looking down into it: the bed near the edge, then the water's own colour. Rivers and bare
		// banks keep a low lake browner, most of all in its shallows.
		float silt = clamp(0.12 + 0.75 * drawn + (slow.g - 0.5) * 0.25, 0.0, 1.0);
		vec3 through = exp(-max(depth, 0.0) * mix(vec3(22.0, 12.0, 15.0), vec3(26.0, 21.0, 28.0), silt) * (0.6 + 0.9 * grain.g));
		vec3 deep = mix(vec3(0.007, 0.034, 0.05), vec3(0.021, 0.048, 0.05), silt);
		vec3 shelf = mix(vec3(0.014, 0.046, 0.05), vec3(0.038, 0.056, 0.045), silt);
		vec3 own = mix(shelf, deep, 1.0 - exp(-max(depth, 0.0) * mix(3.4, 2.2, silt)));
		own *= 0.84 + 0.25 * (slow.b - 0.5) + 0.34 * gust;
		#ifdef REAL
			// Over a wide deep lake seen from above there is little else to see: a little more light comes back out of it.
			own *= vec3(1.55, 1.8, 1.75);
		#endif
		vec3 bed = uSand * vec3(0.36, 0.35, 0.31) * (0.7 + 0.6 * grain.b);
		vec3 body = (own * (1.0 - through) + bed * through) * light;
		body = mix(body, vTint, uTintMix * smoothstep(45.0, 220.0, gDist));
		vec3 col = mix(body, mirror, fres);
		// Sun glitter: a spread of sparks where the ripples catch it, in a soft sheen.
		float rs = max(dot(normalize(R), uSunDir), 0.0);
		float spark = pow(rs, mix(500.0, 160.0, gust)) * mix(4.0, 2.2, gust) * smoothstep(0.35, 0.75, grain.b + 0.4 * g.x * 5.0);
		col += uSunColor * (spark + pow(rs, 24.0) * 0.1 * (0.4 + 0.6 * gust)) * (1.0 - 0.85 * uLift);
		col += vec3(0.9, 0.95, 1.0) * vHi * mix(0.03, 0.012, uLift);
		// Along the shore: a wet dark line, then small ripples coming in and a broken thread of foam.
		float swash = depth - 0.008 - 0.005 * sin(uTime * 0.8 + p.x * 2.1 + p.y * 1.6);
		float lap = (1.0 - smoothstep(0.004, 0.012, abs(swash - 0.008))) * smoothstep(0.55, 0.9, texture2D(uNoise, p * 1.1).g * 0.6 + slow.r * 0.5);
		float inRow = smoothstep(0.75, 1.0, sin((depth - uTime * 0.012) * 170.0)) * exp(-depth * 26.0) * smoothstep(0.45, 0.7, grain.r);
		col += (vec3(0.62, 0.66, 0.66) * light - col) * clamp(lap * 0.35 + inRow * 0.16, 0.0, 1.0) * close;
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
		// The water thins to nothing over its last few metres, a pixel or two wide.
		float edgeA = smoothstep(0.0, max(0.006, fwidth(depth) * 1.5), depth);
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
		gDist = length(cameraPosition - vWorld);
		#ifdef REAL
		{
			float depth = vYl - vBed;
			if (depth < 0.0) discard;
			lake(depth, clamp((vFull - vYl) / 3.0, 0.0, 1.0));
			return;
		}
		#endif
		if (vRow >= 0.0) {
			// Coves and points along the shore, from large to small: only ever inward, so the water never
			// climbs the bank.
			vec4 a = texture2D(uNoise, vWorld.xz * 0.055 + 0.2);
			vec4 b = texture2D(uNoise, vWorld.xz * 0.29);
			float cove = (1.0 - a.r) * 0.26 + (1.0 - b.r) * 0.12 + (1.0 - b.b) * 0.03;
			float depth = vYl - (vFull - bedBelow(vUv)) - cove * smoothstep(0.9, 0.0, vYl - (vFull - bedBelow(vUv))) + 0.03;
			if (depth < 0.0) discard;
			lake(depth, clamp((vFull - vYl) / 3.0, 0.0, 1.0));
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

// real: a lake drawn as the triangles of its own bed (site.js), each corner knowing how deep the bed lies.
export function makeMaterial(THREE, shared, own, real = false) {
	return new THREE.ShaderMaterial({
		vertexShader: VERT,
		fragmentShader: FRAG,
		uniforms: { ...shared, ...own },
		transparent: own.uAlpha.value < 1,
		defines: { ...(shared.uHigh.value ? { HIGH: 1 } : {}), ...(real ? { REAL: 1 } : {}) },
		extensions: { derivatives: true },
	});
}

// Depth below the full pool for every lake, sampled over its water plane, packed one lake per band
// of rows into a half-float texture.
function bedAtlas(THREE, basins, high) {
	const [ W, H ] = high ? [ 88, 66 ] : [ 64, 48 ];
	const list = basins.basins;
	const data = new Uint16Array(W * H * list.length * 4);
	list.forEach((b, k) => {
		for (let j = 0; j < H; j++) {
			for (let i = 0; i < W; i++) {
				// Same mapping as the plane: uv.x along u from u0 to 1.45 Lu, uv.y across v.
				const u = b.u0 + (b.Lu * 1.45 - b.u0) * (i + 0.5) / W;
				const v = (0.5 - (j + 0.5) / H) * 2.9 * b.Lv;
				const [ x, z ] = b.toWorld(u, v);
				const sfc = basins.surfaceAt(x, z);
				// (Water lies only in the lake's own bowl, not where a neighbour has dug lower beside it.)
				const own = Math.min(b.heightAt(x, z)?.h ?? b.P + 1, b.P + 1);
				// (Above the full pool counts as a bank rising from it, so a shore's slope runs on through it.)
				data[((k * H + j) * W + i) * 4] = THREE.DataUtils.toHalfFloat(Math.max(-0.6, b.P - Math.max(own, sfc ? sfc.h : b.P + 1)));
			}
		}
	});
	const tex = new THREE.DataTexture(data, W, H * list.length, THREE.RGBAFormat, THREE.HalfFloatType);
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearFilter;
	tex.needsUpdate = true;
	return { tex, cells: new THREE.Vector2(W, H) };
}

// textures: from waterTextures.js; the reflection (lakeReflection.js) fills in uRefl and its friends.
export function createLakes(THREE, basins, shared, textures) {
	const list = basins.basins;
	const geom = new THREE.PlaneGeometry(1, 1);
	geom.rotateX(-Math.PI / 2);
	geom.setAttribute("aHighlight", new THREE.InstancedBufferAttribute(new Float32Array(list.length), 1));
	geom.setAttribute("aRow", new THREE.InstancedBufferAttribute(new Float32Array(list.map((_, k) => k)), 1));
	geom.setAttribute("aFull", new THREE.InstancedBufferAttribute(new Float32Array(list.map((b) => b.P)), 1));
	// Arch clip in the plane's uv: bow depth along u, and the wall's half-width across v.
	const span = (b) => b.Lu * 1.45 - b.u0;
	geom.setAttribute("aArch", new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => [ b.dam.bulge * b.dam.halfWidth / span(b), b.dam.halfWidth / (2.9 * b.Lv) ])), 2));
	const bed = bedAtlas(THREE, basins, shared.uHigh.value > 0);
	const mat = makeMaterial(THREE, shared, {
		uScale: { value: 0.9 },
		uTintMix: { value: 0.05 },
		uClip: { value: 1 },
		uAlpha: { value: 0.985 },
		uDeep: { value: new THREE.Color(0x134a66) },
		uShallow: { value: new THREE.Color(0x276a7d) },
		uBed: { value: bed.tex },
		uRows: { value: list.length },
		uBedCells: { value: bed.cells },
		uNoise: textures.uNoise,
		uWaves: textures.uWaves,
		uRefl: { value: null },
		uReflMat: { value: new THREE.Matrix4() },
		uReflLake: { value: -1 },
		uReflOn: { value: 0 },
		uGold: { value: 0.5 },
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
		// How cured the land is this month (0 green, 1 golden): the hills' colour in the water.
		setGold(v) {
			mat.uniforms.uGold.value = v;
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
		uBedCells: { value: new THREE.Vector2(1, 1) },
		uSand: { value: new THREE.Color(0) },
		uFoamCol: { value: new THREE.Color(0) },
	});
	mat.depthWrite = false;
	const mesh = new THREE.Mesh(geom, mat);
	mesh.position.y = SEA_Y + 0.12;
	mesh.renderOrder = -5; // right after the sky, before any terrain
	return { mesh, material: mat };
}
