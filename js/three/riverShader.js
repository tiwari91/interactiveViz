// How river water, its bed and its banks are drawn. A river is a strip laid on the ground, a good
// deal wider than its water. Across the strip the shader works out the shape of the channel: a deep
// thread that swings to the outside of the bends, gravel bars on the inside, riffles and pools
// along it, and a cut bank. The month's release fills that channel to a level; everything else
// follows from the depth of water at each point (colour, foam on the shallow fast parts, wet stones
// at the edge, dry gravel above it), so a low month leaves a thin thread in a wide bed of stones.

// The channel fills this much of the strip when the river runs full; the rest is bank and margin.
const EDGE = 0.6;
// Half the strip's width, of the river's nominal half width.
export const BANK = 1.45;

// Half-width of the water for a release, by kind of strip (outflow, inflow, chute, main river).
export const widthFor = (kind, rel) => (kind === 0 ? 0.13 + 1.05 * rel : kind === 1 ? 0.3 + 0.25 * rel : kind === 2 ? 1 : 0.7 + 0.9 * rel);

const WIDTH_GLSL = `
	float widthFor(float kind, float rel) {
		return kind < 0.5 ? 0.13 + 1.05 * rel : kind < 1.5 ? 0.3 + 0.25 * rel : kind < 2.5 ? 1.0 : 0.7 + 0.9 * rel;
	}
	// How full the channel is, 0..1: the level at which the water is as wide as the release makes it.
	// (BRIM: a river that a smaller dam downstream holds at one level, see site.js)
	float stageOf(float kind, float rel) {
		return max(kind < 0.5 ? BRIM : 0.0, 0.045 * step(0.001, rel) + 0.955 * pow(widthFor(kind, rel) / widthFor(kind, 1.0), 1.9));
	}`;

const VERT = `
	attribute float aSide;
	attribute float aAlong;
	attribute vec4 aMeta; // dam, kind, total length, overview weight (big rivers 1; a chute: where its concrete ends)
	attribute vec2 aDir; // horizontal side vector of the strip
	attribute vec3 aShape; // half width of the strip, the bend (+ turns toward +side), fall along it (rise over run)
	attribute vec4 aBed; // where the deep thread runs across the strip, how much of a riffle this is, height of the hills on the - and + side (rise over run)
	attribute vec2 aJoin; // nearest other river: how far across its strip this point is (0 its middle, 1 its edge), its code (see joinRivers)
	uniform float uRelease[DAMS];
	uniform float uSpill[DAMS];
	uniform float uLevel[DAMS];
	varying vec4 vPos; // side, along, half width, bend
	varying vec4 vFlow; // release, how full, fall, riffle
	varying vec4 vEnds; // length left, past a chute's concrete, far view, kind
	varying vec4 vJoin; // across the other river, how full that one is, this one joins it, deep thread
	varying vec4 vSky; // side vector, hills on either side
	varying float vAbove; // height over the lake
	varying vec3 vWorld;
	${WIDTH_GLSL}
	#ifdef HIGH
		#include <common>
		#include <shadowmap_pars_vertex>
	#endif
	void main() {
		int k = int(aMeta.x + 0.5);
		float kind = aMeta.y;
		bool chute = kind > 1.5 && kind < 2.5;
		float rel = chute ? uSpill[k] : uRelease[k];
		vec3 p = position + vec3(0.0, 0.03, 0.0);
		// Seen from far away the big rivers widen to stay a few pixels wide, and lift a little
		// so the wider ribbon is not swallowed by the valley sides.
		float camD = distance(cameraPosition, (modelMatrix * vec4(position, 1.0)).xyz);
		float far = smoothstep(140.0, 700.0, camD) * aMeta.w * step(kind, 1.5);
		p.xz += aDir * aSide * camD * 0.0011 * far;
		p.y += camD * 0.004 * far;
		vPos = vec4(aSide, aAlong, aShape.x, aShape.y);
		vFlow = vec4(rel, stageOf(kind, rel), aShape.z, aBed.y);
		vEnds = vec4(aMeta.z - aAlong, chute ? aAlong - aMeta.w : -1.0 - 4.0 * aMeta.w * step(2.5, kind), far, kind);
		vSky = vec4(aDir, aBed.zw);
		vJoin = vec4(9.0, 0.0, 0.0, aBed.x);
		if (aJoin.y > -0.5) {
			float trib = step(512.0, aJoin.y);
			float code = aJoin.y - 512.0 * trib;
			float ok = floor(code / 64.0 + 0.001);
			// (A river that joins is told which side of the other it is on: below 0 it is past the middle.)
			vJoin.xyz = vec3(aJoin.x, stageOf(ok, uRelease[int(code - ok * 64.0 + 0.5)]), trib);
		}
		vAbove = position.y - uLevel[k];
		vec4 wp = modelMatrix * vec4(p, 1.0);
		vWorld = wp.xyz;
		#ifdef HIGH
			vec4 worldPosition = wp;
			vec3 transformedNormal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
			#include <shadowmap_vertex>
		#endif
		gl_Position = projectionMatrix * viewMatrix * wp;
	}`;

const FRAG = `
	uniform float uTime;
	uniform vec3 uWater;
	uniform float uNight;
	uniform vec3 uFogColor;
	uniform float uFogNear;
	uniform float uFogFar;
	uniform vec3 uSunDir;
	uniform vec3 uSunColor;
	uniform vec3 uSkyTop;
	uniform vec3 uSkyHorizon;
	uniform float uDryG;
	uniform float uReal;
	uniform sampler2D uNoise;
	uniform sampler2D uWaves;
	uniform sampler2D uPebbles;
	uniform sampler2D uGravel;
	varying vec4 vPos;
	varying vec4 vFlow;
	varying vec4 vEnds;
	varying vec4 vJoin;
	varying vec4 vSky;
	varying float vAbove;
	varying vec3 vWorld;
	#ifdef HIGH
		#include <common>
		#include <packing>
		#include <bsdfs>
		#include <lights_pars_begin>
		#include <shadowmap_pars_fragment>
		#include <shadowmask_pars_fragment>
	#endif

	float gThread; float gBend; float gAlong; float gHalf;
	vec4 gN1; vec4 gN2; // slow noise along the river, bars and edges

	// Depth below the brim of the full channel across the strip: 1 in the deep thread, 0 at the brim,
	// negative up the bank. Steep on the outside of a bend, a long shelving bar on the inside.
	float channel(float s) {
		float edge = ${EDGE.toFixed(2)} + (gN1.r - 0.5) * 0.16 * sign(s) + (gN2.r - 0.5) * 0.12;
		float d = s - gThread;
		float t = d > 0.0 ? d / max(0.12, edge - gThread) : -d / max(0.12, edge + gThread);
		float inner = smoothstep(0.04, 0.45, gBend * sign(d));
		float outer = smoothstep(0.04, 0.45, -gBend * sign(d));
		float z = 1.0 - pow(max(t, 0.0), 2.0 - 0.75 * inner + 1.6 * outer);
		// Bars and shoals, off the deep thread, so the river always keeps one way through.
		return z + (gN2.g - 0.5) * 0.7 * smoothstep(0.15, 0.6, t) * (1.0 - smoothstep(0.95, 1.25, t));
	}
	vec3 landLight(vec3 n, float shade) {
		vec3 amb = mix(uSkyHorizon, uSkyTop, 0.45) * mix(0.5, 1.3, uNight) * (0.75 + 0.25 * n.y);
		// Light off the open sky is whiter than the sky's own colour, which matters at sunrise and sunset.
		float lowSun = (1.0 - smoothstep(0.2, 0.55, uSunDir.y)) * (1.0 - uNight);
		amb = mix(amb, vec3(dot(amb, vec3(0.3, 0.55, 0.15))), 0.4) * (1.2 + 1.1 * lowSun);
		return amb + uSunColor * mix(1.5, 0.95, uNight) * max(dot(n, uSunDir), 0.0) * shade;
	}

	void main() {
		float kind = vEnds.w;
		float runOut = step(0.0, vEnds.y);
		float rel = vFlow.x;
		if (rel < (kind > 1.5 ? 0.02 : 0.001) && runOut < 0.5) discard;
		float camD = length(cameraPosition - vWorld);
		// Main stems hand over to the overview line far out (and skip the shading there).
		float mainFade = kind > 2.5 ? 1.0 - smoothstep(380.0, 560.0, camD) : 1.0;
		if (mainFade <= 0.0) discard;
		// An inflow runs on down the exposed lake bed and ends in the lake's own water.
		float inLake = 1.0;
		if (kind > 0.5 && kind < 1.5) {
			if (vAbove < -0.05) discard;
			inLake = smoothstep(-0.05, 0.04, vAbove);
		}
		float chute = step(1.5, kind) * step(kind, 2.5);
		float far = vEnds.z;
		float relief = (1.0 - chute) * (1.0 - far);
		float side = vPos.x;
		gAlong = vPos.y;
		gHalf = vPos.z;
		gBend = vPos.w;
		gThread = vJoin.w * (1.0 - chute);
		vec3 V = normalize(cameraPosition - vWorld);
		float shade = 1.0;
		#ifdef HIGH
			shade = getShadowMask();
		#endif

		float x = side * gHalf; // distance across, world units
		vec2 flowUv = vec2(gAlong, x);
		gN1 = texture2D(uNoise, vec2(gAlong * 0.045, side > 0.0 ? 0.17 : 0.61));
		gN2 = texture2D(uNoise, vec2(gAlong * 0.085 + 0.3, x * 0.14 + 0.4));

		// ---- The shape of the ground, and how full it is.
		float full = vFlow.y;
		// Where it falls fast the river comes down in steps: a lip, a drop, a pool.
		float fall = vFlow.z;
		float steps = smoothstep(0.05, 0.16, fall) * relief;
		float stepAt = gAlong * 1.7 + (gN2.r - 0.5) * 1.4 + (texture2D(uNoise, vec2(x * 0.5, gAlong * 0.08)).r - 0.5) * 1.1;
		float stepPh = fract(stepAt);
		float drop = smoothstep(0.0, 0.1, stepPh) * (1.0 - smoothstep(0.14, 0.62, stepPh)) * steps;
		float riffle = clamp(vFlow.w + steps * 0.35, 0.0, 1.0);
		// The line of sight meets water that lies below the banks further on than it would the ground.
		vec2 slant = V.xz / max(V.y, 0.3);
		float sideView = dot(slant, vSky.xy) / max(gHalf, 0.1);
		float cut = min(0.11, gHalf * 0.13) * relief;
		float s = side;
		float z = channel(s);
		#ifdef HIGH
			s = side - sideView * cut * clamp(z + 0.15, 0.0, 1.0);
			z = channel(s);
			s = side - sideView * cut * clamp(z + 0.15, 0.0, 1.0);
			z = channel(s);
		#endif
		float bed = z - riffle * 0.22 * full * (0.6 + 0.8 * gN2.b);
		float depth = bed - (1.0 - full);
		// Another river's water: where the two meet they share one surface and one bank line.
		float dOther = 1.0 - pow(abs(vJoin.x) / ${EDGE.toFixed(2)}, 2.0) - (1.0 - vJoin.y);
		float k = 0.22;
		float blend = clamp(0.5 + 0.5 * (depth - dOther) / k, 0.0, 1.0);
		if (vJoin.x < 2.5) depth = mix(dOther, depth, blend) + k * blend * (1.0 - blend);
		// Below its concrete a spillway runs in a stony channel of its own making.
		float lined = chute * (1.0 - runOut);
		depth = mix(depth, 1.0, lined);
		vec4 grain = texture2D(uNoise, vWorld.xz * 0.9);
		// The edge of the water follows the stones, and laps in and out a little.
		float lap = (grain.b - 0.5) * 0.09 + (grain.r - 0.5) * 0.07 + sin(uTime * 1.1 + gAlong * 5.0 + s * 3.0) * 0.006;
		float d = depth + lap * relief;
		float aa = max(fwidth(d), 0.004);
		float wet = smoothstep(-aa, aa, d);
		wet = mix(max(wet, lined), 1.0, far);

		// ---- Water
		// Speed: quick in the thread and over riffles, slack at the edges. Two copies of each pattern
		// are carried with the flow and take turns, so currents of different speeds never tear it.
		float mid = smoothstep(0.0, 0.45, depth);
		float speed = mix((0.16 + 0.62 * rel) * (0.35 + 0.65 * mid) * (1.0 + 1.3 * riffle) + 1.1 * steps, 3.4, chute);
		const float CYCLE = 1.7;
		float t0 = fract(uTime / CYCLE + gN2.r * 0.7);
		float t1 = fract(t0 + 0.5);
		float swap = abs(1.0 - 2.0 * t0);
		vec2 m0 = flowUv - vec2(speed * CYCLE * (t0 - 0.5), 0.0);
		vec2 m1 = flowUv - vec2(speed * CYCLE * (t1 - 0.5), 0.0) + vec2(3.7, 1.3);
		// Below a dam the water boils where it lands, over a length of a river's width or so; from
		// there the current carries the foam on in a few long lines, with clear dark water between.
		float wide = max(gHalf * ${EDGE.toFixed(2)}, 0.15);
		float tail = kind < 0.5 ? smoothstep(0.02, 0.35, rel) : 0.0;
		float reach = gAlong / wide + (gN2.b - 0.5) * 1.4 + 1.1 * abs(s - gThread);
		float churn = tail * (1.0 - smoothstep(0.6, 1.8 + 1.9 * rel, reach));
		float wake = tail * exp(-max(gAlong / wide - 1.0, 0.0) / (1.6 + 2.6 * rel)) * mid;
		// Ripples: long and glassy in the pools, short and steep where the river works.
		float rough = 0.05 + 0.13 * riffle + 0.25 * drop + 0.3 * churn + 0.08 * rel;
		#ifdef HIGH
			vec2 w0 = texture2D(uWaves, m0 * vec2(0.42, 0.6)).rg + texture2D(uWaves, m0.yx * vec2(1.9, 1.3) + 0.3).gr * 0.8;
			vec2 w1 = texture2D(uWaves, m1 * vec2(0.42, 0.6)).rg + texture2D(uWaves, m1.yx * vec2(1.9, 1.3) + 0.3).gr * 0.8;
			vec2 slope = (mix(w0, w1, swap) - 0.9) * 2.6 * rough;
		#else
			vec2 slope = (mix(texture2D(uWaves, m0 * vec2(0.5, 0.75)).rg, texture2D(uWaves, m1 * vec2(0.5, 0.75)).rg, swap) - 0.5) * 3.6 * rough;
		#endif
		vec2 alongDir = vec2(vSky.y, -vSky.x);
		vec2 sl = alongDir * slope.x + vSky.xy * slope.y;
		vec3 n = normalize(vec3(-sl.x, 1.0, -sl.y));
		float ndv = max(dot(n, V), 0.02);
		float fres = 0.022 + 0.978 * pow(1.0 - ndv, 4.6);
		vec3 R = reflect(-V, n);
		vec3 sky = mix(uSkyHorizon, uSkyTop, pow(clamp(R.y, 0.0, 1.0), 0.6));
		// The valley sides stand in the reflection, up to their own height.
		float toward = dot(normalize(R.xz + vec2(1e-4)), vSky.xy);
		float hills = mix(vSky.z, vSky.w, smoothstep(-0.5, 0.5, toward)) + 0.1 + 0.12 * gN2.b;
		vec3 land = mix(vec3(0.055, 0.075, 0.03), vec3(0.2, 0.155, 0.07), uDryG) * landLight(vec3(0.0, 1.0, 0.0), 0.7);
		// (At true scale the banks are woods and rock, mostly in their own shade, seen in broken water.)
		land = mix(land, mix(vec3(0.03, 0.055, 0.045) * landLight(vec3(0.0, 1.0, 0.0), 0.5), sky, 0.4), uReal);
		sky = mix(land, sky, smoothstep(hills - 0.1, hills + 0.08, R.y));
		// Looking down through it: stones in the shallows, then the water's own green to brown-green.
		#ifdef HIGH
			vec3 stones = mix(texture2D(uPebbles, vWorld.xz * 1.6).rgb, texture2D(uGravel, vWorld.xz * 0.8 + 0.3).rgb, smoothstep(0.35, 0.65, gN2.b + (grain.r - 0.5) * 0.5));
		#else
			vec3 stones = vec3(0.13, 0.115, 0.09) * (0.55 + 0.9 * grain.b);
		#endif
		float optic = max(d, 0.0) * mix(2.4, 4.2, full) * (0.8 + 0.4 * gN2.r);
		float silt = clamp(0.15 + 0.75 * rel, 0.0, 1.0);
		vec3 through = exp(-optic * mix(vec3(2.1, 1.0, 1.15), vec3(2.6, 1.9, 2.5), silt * 0.6));
		vec3 bodyC = mix(vec3(0.011, 0.042, 0.04), vec3(0.046, 0.068, 0.046), silt * 0.75);
		vec3 lightUp = landLight(vec3(0.0, 1.0, 0.0), 0.35 + 0.65 * shade);
		vec3 body = (stones * vec3(0.5, 0.5, 0.42) * through + bodyC * (1.0 - through)) * lightUp;
		vec3 col = mix(body, sky, fres);
		float rs = max(dot(R, uSunDir), 0.0);
		col += uSunColor * (pow(rs, 350.0) * 5.0 + pow(rs, 40.0) * 0.18) * shade * (1.0 - 0.75 * uNight) * (1.0 - far);

		// ---- White water. How much of the surface is white, then the lace of the foam itself.
		float shallow = 1.0 - smoothstep(0.04, 0.4, depth / max(full, 0.15));
		float white = riffle * (0.08 + 0.3 * rel) * (0.45 + 0.9 * shallow) + drop * (0.62 + 0.25 * rel) + churn * (0.62 + 0.34 * rel) * (0.5 + 0.5 * mid);
		// Threads of foam that drift on from it down the current.
		float threads = smoothstep(0.6, 0.95, texture2D(uNoise, vec2(m0.x * 0.13, x * 0.7 + gN1.r * 0.3)).a);
		white += threads * (0.02 + 0.07 * rel) * mid;
		float weave = texture2D(uNoise, vec2(gAlong * 0.05 - uTime * 0.012, 0.83)).r - 0.5;
		float line0 = texture2D(uNoise, vec2(m0.x * 0.055, x / wide * 0.21 + weave * 0.22)).b;
		float line1 = texture2D(uNoise, vec2(m1.x * 0.055, x / wide * 0.21 + weave * 0.22)).b;
		white += wake * smoothstep(0.52, 0.72, mix(line0, line1, swap)) * (0.5 + 0.2 * rel);
		white += (1.0 - smoothstep(0.0, 0.04 + 0.02 * rel, d)) * (0.06 + 0.35 * riffle);
		// It boils up in patches that ride down with the water.
		float boil = mix(texture2D(uNoise, m0 * vec2(0.24, 0.4)).r, texture2D(uNoise, m1 * vec2(0.24, 0.4)).r, swap);
		white *= 0.3 + 1.4 * smoothstep(0.2, 0.75, boil);
		// Down the chute: glassy and dark over the crest, then streaks of air that take over the sheet.
		float streak = smoothstep(0.3, 0.75, texture2D(uNoise, vec2(gAlong * 0.12 - uTime * 0.55, x * 1.7)).a);
		white = mix(white, 0.1 + 0.8 * smoothstep(0.2, 3.5, gAlong) * (0.5 + 0.6 * streak), lined);
		white += runOut * (0.3 + 0.35 * boil) * smoothstep(0.0, 0.3, d);
		white = clamp(white, 0.0, 0.92);
		if (white > 0.015) {
			vec2 fs = mix(vec2(0.55, 1.8), vec2(0.3, 2.3), chute);
			vec4 f0 = texture2D(uNoise, m0 * fs);
			vec4 f1 = texture2D(uNoise, m1 * fs);
			float lace = mix(f0.g, f1.g, swap);
			#ifdef HIGH
				float fine = mix(texture2D(uNoise, m0 * fs * 2.9 + 0.2).g, texture2D(uNoise, m1 * fs * 2.9 + 0.2).g, swap);
				lace = lace * 0.6 + fine * 0.4;
			#else
				float fine = lace;
			#endif
			// (Blending the copies narrows the range of the lace: stretch it back.)
			lace = clamp((lace - 0.5) * 1.5 + 0.5, 0.0, 1.0);
			float foam = smoothstep(1.0 - white - 0.16, 1.0 - white + 0.2, lace);
			// Air under the surface: the water round the foam is milky, paler and greener.
			vec3 milk = vec3(0.2, 0.3, 0.29) * landLight(n, 0.3 + 0.7 * shade);
			col = mix(col, milk, clamp(white * 1.05 - 0.08, 0.0, 0.8) * (1.0 - foam));
			vec3 foamN = normalize(vec3(-sl.x * 2.0, 1.0, -sl.y * 2.0));
			vec3 foamC = vec3(0.7, 0.74, 0.75) * (0.55 + 0.35 * lace + 0.25 * fine) * landLight(foamN, 0.25 + 0.75 * shade);
			col = mix(col, foamC, foam * (0.72 + 0.24 * white));
		}
		// From afar: a clean natural river blue so the network reads clearly on the state view (dimmer at night).
		col = mix(col, uWater * mix(1.6, 0.9, uNight) + vec3(0.03, 0.07, 0.11), far * 0.75);

		// ---- Bed and banks above the water
		float up = -d; // height above the water, in depths of the channel
		float gapUp = (channel(s + 0.02) - z) / 0.02 * (1.0 - 0.8 * smoothstep(-0.1, -0.7, z));
		vec3 bankN = normalize(vec3(vSky.x * gapUp * 0.32, 1.0, vSky.y * gapUp * 0.32));
		#ifdef HIGH
			float st = dot(stones, vec3(0.33));
			bankN = normalize(bankN + vec3(dFdx(st), 0.0, dFdy(st)) * 1.2);
		#endif
		float outside = 1.0 - smoothstep(-0.12, 0.12, z);
		vec3 sand = vec3(0.3, 0.26, 0.19) * (0.8 + 0.4 * grain.b);
		vec3 stoneC = stones * (1.0 + 0.35 * gN2.b);
		#ifndef HIGH
			stoneC *= 1.8;
		#endif
		vec3 ground = mix(stoneC, sand, smoothstep(0.55, 0.72, gN2.b * 0.6 + grain.r * 0.4) * 0.65);
		// Wet stones at the edge are dark, and dry out upward.
		float damp = 1.0 - smoothstep(0.01, 0.09 + 0.1 * gN2.r, up);
		ground *= mix(1.0, 0.4, damp);
		// Soil and roots in the cut bank, then grass that thins into the land.
		vec4 tuft = texture2D(uNoise, vWorld.xz * 0.55 + 0.11);
		vec3 soil = vec3(0.13, 0.095, 0.06) * (0.6 + 0.8 * grain.b);
		// (between canyon walls the bank is the wall's own broken rock instead, with hardly any grass)
		float hill = mix(vSky.z, vSky.w, smoothstep(-0.1, 0.1, side));
		float rocky = smoothstep(0.32, 0.62, hill + (tuft.g - 0.5) * 0.25) * (1.0 - step(2.5, kind));
		ground = mix(ground, mix(soil, stoneC * vec3(0.85, 0.82, 0.8), rocky), outside * 0.8);
		float grassy = smoothstep(0.42, 0.6, tuft.b * 0.45 + tuft.r * 0.35 + 0.3 * smoothstep(-0.05, -0.6, z) + 0.12 * smoothstep(0.12, 0.4, up));
		vec3 green = mix(vec3(0.082, 0.088, 0.048), vec3(0.17, 0.145, 0.085), uDryG * 0.85) * (0.5 + 1.0 * tuft.b);
		ground = mix(ground, green, grassy * smoothstep(0.1, 0.35, up) * (0.25 + 0.75 * outside) * (1.0 - 0.9 * rocky));
		ground *= landLight(bankN, shade);
		// Dry run-out below a spillway: a stony bed that wets as the spill starts.
		float dryRun = runOut * (1.0 - smoothstep(0.02, 0.2, rel));
		col = mix(col, stoneC * 0.8 * landLight(vec3(0.0, 1.0, 0.0), shade), dryRun);
		col = mix(ground, col, wet);

		// ---- Where the strip ends and the land begins
		float rim = 1.0 - abs(side);
		float thin = smoothstep(0.02, 0.36, rim + (tuft.r - 0.5) * 0.3);
		float margin = mix(thin * thin * (0.15 + 0.85 * grassy) * 0.6 * (1.0 - rocky), 1.0, smoothstep(mix(-0.5, -0.3, rocky), -0.12, z + (tuft.b - 0.5) * 0.25 * rocky));
		margin *= smoothstep(0.0, 0.08, rim);
		float edge = mix(mix(margin, 1.0, wet), 1.0 - smoothstep(0.97, 1.0, abs(side)), lined);
		// The river that joins another gives way to the bigger one's current.
		edge *= 1.0 - vJoin.z * relief * max(smoothstep(-0.02, 0.3, dOther), smoothstep(0.05, -0.05, vJoin.x));
		edge = mix(edge, 1.0 - smoothstep(0.55, 0.8, abs(side)), far);
		float ends = kind < 0.5 ? (vEnds.x > 1500.0 ? smoothstep(2000.0, 2001.0, vEnds.x) : smoothstep(0.0, 12.0, vEnds.x)) : kind < 1.5 ? smoothstep(0.0, uReal > 0.5 || vEnds.x > 500.0 ? 5.0 : min(14.0, 0.5 * (vEnds.x + gAlong)), gAlong) : kind > 2.5 ? smoothstep(0.0, vEnds.y < -2.0 ? 2.4 : 0.6, gAlong) : smoothstep(0.0, 0.5, vEnds.x);
		float chuteA = max(clamp(rel * 1.5, 0.0, 1.0), runOut * 0.9 * smoothstep(0.0, 0.4, vEnds.y));
		float a = edge * ends * mainFade * inLake * mix(1.0, chuteA, chute);
		if (a < 0.004) discard;
		float fog = smoothstep(uFogNear, uFogFar, camD);
		gl_FragColor = vec4(mix(col, uFogColor, fog), a);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

export function riverMaterial(THREE, { brim = 0, dams, high, shared, textures, release, spill, level, night, real = false }) {
	const fill = (glsl) => glsl.replace(/\bDAMS\b/g, String(dams)).replace(/\bBRIM\b/g, brim.toFixed(2));
	const own = {
		uTime: shared.uTime,
		uFogColor: shared.uFogColor,
		uFogNear: shared.uFogNear,
		uFogFar: shared.uFogFar,
		uSunDir: shared.uSunDir,
		uSunColor: shared.uSunColor,
		uSkyTop: shared.uSkyTop,
		uSkyHorizon: shared.uSkyHorizon,
		...textures,
		uRelease: { value: release },
		uSpill: { value: spill },
		uLevel: { value: level },
		uDryG: { value: 0.5 },
		uReal: { value: real ? 1 : 0 },
		uWater: { value: new THREE.Color(0x2f7186) },
		uNight: night,
	};
	return new THREE.ShaderMaterial({
		defines: high ? { HIGH: 1 } : {},
		vertexShader: fill(VERT),
		fragmentShader: fill(FRAG),
		// (The lights are only there for the sun's shadow: dams, trees and canyon walls fall across the river.)
		uniforms: high ? { ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), ...own } : own,
		lights: high,
		transparent: true,
		depthWrite: false,
		side: THREE.DoubleSide,
		extensions: { derivatives: true },
		polygonOffset: true,
		polygonOffsetFactor: -6,
		polygonOffsetUnits: -6,
	});
}
