// Water leaving every dam: an animated tailrace from the outlet down the canyon
// (always downhill, flat on the ground), an inflow river into each lake, foaming
// water down spillway chutes when a lake is above ~90% full, mist at the base,
// and small warm lights on the dam at night. Width, speed, foam and mist follow
// the same release value that drives the dam's sound (release.js).
import { createRouter, stripGeometry, placeStrip, smoothCourse, KIND, ACROSS, CLIMB } from "./outflowPaths.js";
import { stemLines, STEM_DAM, STEM_REACH } from "./mainRivers.js";

const RIBBON_VERT = `
	attribute float aSide;
	attribute float aAlong;
	attribute vec4 aMeta; // dam, kind, total length, overview weight (big rivers 1; a chute: where its concrete ends)
	attribute vec2 aDir; // horizontal side vector of the strip
	attribute vec3 aShape; // nominal half width before the month's release, the bend (+ turns toward +side), strip width over river width
	attribute vec4 aJoin; // nearest other river: signed offset, cosine across it, its shape, code (see joinRivers)
	varying float vFar;
	varying float vHalf;
	varying float vWater;
	varying float vBend;
	varying vec2 vDir;
	varying float vJoin;
	varying float vTrib;
	// Half-width factor per kind for a release value (the same as widthFor below).
	float widthFor(float kind, float rel) {
		return kind < 0.5 ? 0.38 + 0.8 * rel : kind < 1.5 ? 0.3 + 0.25 * rel : kind < 2.5 ? 1.0 : 0.7 + 0.9 * rel;
	}
	uniform float uRelease[DAMS];
	uniform float uSpill[DAMS];
	uniform float uLevel[DAMS];
	varying float vLevel;
	varying float vYl;
	varying float vSide;
	varying float vAlong;
	varying float vRel;
	varying float vKind;
	varying float vEnd;
	varying float vRun;
	varying vec3 vWorld;
	void main() {
		int k = int(aMeta.x + 0.5);
		float kind = aMeta.y;
		float rel = kind > 1.5 && kind < 2.5 ? uSpill[k] : uRelease[k];
		// Geometry is rebuilt on the ground for each month's width (see placeStrip).
		vec3 p = position + vec3(0.0, 0.03, 0.0);
		// Seen from far away the big rivers widen to stay a few pixels wide, and lift a little
		// so the wider ribbon is not swallowed by the valley sides.
		float camD = distance(cameraPosition, (modelMatrix * vec4(position, 1.0)).xyz);
		vFar = smoothstep(140.0, 700.0, camD) * aMeta.w * step(kind, 1.5);
		p.xz += aDir * aSide * camD * 0.0011 * vFar;
		p.y += camD * 0.004 * vFar;
		vSide = aSide;
		vAlong = aAlong;
		vRel = rel;
		vHalf = max(0.02, aShape.x * widthFor(kind, rel) * aShape.z);
		vWater = 0.82 / aShape.z;
		vBend = aShape.y;
		vDir = aDir;
		// Where another river runs under this one: how far across it this point is (1 = its outer edge).
		vJoin = 9.0;
		vTrib = 0.0;
		if (aJoin.w > -0.5) {
			vTrib = step(512.0, aJoin.w);
			float code = aJoin.w - 512.0 * vTrib;
			float ok = floor(code / 64.0 + 0.001);
			int od = int(code - ok * 64.0 + 0.5);
			vJoin = abs(aJoin.x + aSide * vHalf * aJoin.y) / max(0.02, aJoin.z * widthFor(ok, uRelease[od]) * BANK);
		}
		vLevel = uLevel[k];
		vYl = position.y;
		vKind = kind;
		vEnd = aMeta.z - aAlong;
		vRun = kind > 1.5 && kind < 2.5 ? aAlong - aMeta.w : -1.0;
		vec4 wp = modelMatrix * vec4(p, 1.0);
		vWorld = wp.xyz;
		gl_Position = projectionMatrix * viewMatrix * wp;
	}`;

const RIBBON_FRAG = `
	uniform float uTime;
	uniform vec3 uWater;
	uniform vec3 uFoam;
	uniform float uNight;
	uniform vec3 uFogColor;
	uniform float uFogNear;
	uniform float uFogFar;
	uniform vec3 uSunDir;
	uniform vec3 uSunColor;
	uniform vec3 uSkyTop;
	uniform vec3 uSkyHorizon;
	uniform vec3 uBank;
	uniform float uDryG;
	varying float vWater;
	varying float vBend;
	varying vec2 vDir;
	varying float vJoin;
	varying float vTrib;
	varying float vSide;
	varying float vAlong;
	varying float vRel;
	varying float vLevel;
	varying float vYl;
	varying float vKind;
	varying float vEnd;
	varying float vRun;
	varying vec3 vWorld;
	varying float vFar;
	float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
	float noise(vec2 p) {
		vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
		return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
	}
	// Multi-scale flowing ripples + subtle cross-chop so currents read as organic water, not stripes.
	float ripple(vec2 p) { return noise(p) * 0.5 + noise(p * 2.1 + vec2(3.7, -1.9)) * 0.32 + noise(p * 4.7 + vec2(-2.3, 5.1)) * 0.18; }
	void main() {
		// Past the foot of a chute its run-out to the river shows as a dry stony channel when
		// nothing is spilling, so the chute visibly leads into the river.
		float runOut = step(0.0, vRun);
		if (vRel < (vKind > 1.5 ? 0.02 : 0.001) && runOut < 0.5) discard;
		// Main stems hand over to the overview line far out (and skip the shading there).
		float mainFade = vKind > 2.5 ? 1.0 - smoothstep(380.0, 560.0, length(cameraPosition - vWorld)) : 1.0;
		if (mainFade <= 0.0) discard;
		// An inflow runs on down the exposed lake bed and blends smoothly under the current water.
		float lakeBlend = 1.0;
		if (vKind > 0.5 && vKind < 1.5) {
			if (vYl < vLevel - 0.05) discard;
			lakeBlend = smoothstep(-0.05, 0.05, vYl - vLevel);
		}
		float chute = step(1.5, vKind) * step(vKind, 2.5);
		float speed = mix(0.85 + 2.4 * vRel, 6.8, chute);
		vec3 V = normalize(cameraPosition - vWorld);
		// The river runs in a cut: its water lies a little below the banks, so the line of sight meets
		// it further on than the ground would be. The near bank hides some of it, the far bank shows its face.
		float cut = (1.0 - chute) * (1.0 - vFar);
		float par = clamp(dot(V.xz, vDir) / max(V.y, 0.3) * 0.2, -0.24, 0.24) * cut;
		// The channel swings to the outside of a bend and leaves a gravel bar on the inside.
		float across = vSide - par + 0.13 * vBend * cut;
		float side = abs(across);
		// Ground slope under the ribbon (from screen-space derivatives): white water where
		// the river runs steeply over riffles and drops.
		vec3 gN = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
		float steep = 1.0 - abs(gN.y);
		// Wandering shoreline: a slow swell and narrowing (its mean is the month's width), small bank
		// wobble and gravel bars.
		float bankSeed = across > 0.0 ? 1.7 : 5.3;
		float wob = (noise(vec2(vAlong * 0.45, bankSeed)) - 0.5) * 0.65
			+ (noise(vec2(vAlong * 1.45, bankSeed + 3.1)) - 0.5) * 0.35
			+ (noise(vec2(vAlong * 0.17 + 7.0, 2.9)) - 0.5) * 0.7;
		float waterEdge = mix(vWater, 0.96, chute) + wob * 0.17 * (1.0 - chute);
		float aa = min(0.08, fwidth(side)) + 0.012;
		float wet = 1.0 - smoothstep(waterEdge - aa, waterEdge + aa, side);
		wet = mix(wet, 1.0, vFar);
		// Flowing ripples: two angled octaves carried downstream at slightly different speeds.
		vec2 q1 = vec2(vAlong * 1.55 - uTime * speed, across * 2.6 + sin(vAlong * 0.6) * 0.25);
		vec2 q2 = vec2(vAlong * 2.6 - uTime * speed * 1.35 + across * 0.9, across * 3.6 - vAlong * 0.55);
		float h0 = ripple(q1) * 0.62 + ripple(q2) * 0.38;
		float hx = ripple(q1 + vec2(0.08, 0.0)) * 0.62 + ripple(q2 + vec2(0.08, 0.0)) * 0.38;
		float hy = ripple(q1 + vec2(0.0, 0.08)) * 0.62 + ripple(q2 + vec2(0.0, 0.08)) * 0.38;
		float rough = 2.0 + 2.8 * vRel + 5.5 * steep;
		vec3 n = normalize(vec3((h0 - hx) * rough, 1.0, (h0 - hy) * rough * 0.85));
		float ndv = max(dot(n, V), 0.0);
		float fres = 0.04 + 0.96 * pow(1.0 - ndv, 4.5);
		vec3 R = reflect(-V, n);
		// Reflection of the sky the scene is lit by: crisp by day, dim at night.
		vec3 sky = mix(uSkyHorizon, uSkyTop, clamp(R.y * 1.35, 0.0, 1.0));
		// Translucent river colour from depth: sunlit river-cobble shallows near banks -> rich Sierra blue-teal mid-channel.
		float depth = clamp(1.0 - side / max(0.22, waterEdge), 0.0, 1.0);
		float cobble = noise(vWorld.xz * 12.0) * 0.6 + noise(vWorld.xz * 26.0) * 0.4;
		float caustic = smoothstep(0.42, 0.78, h0) * (1.0 - depth * 0.7);
		vec3 bedC = mix(uBank * 0.52, uBank * 0.82, cobble) + vec3(0.05, 0.055, 0.04) * caustic;
		vec3 shallowC = mix(bedC, vec3(0.09, 0.22, 0.23), 0.52);
		vec3 deepC = vec3(0.032, 0.115, 0.145);
		vec3 body = mix(shallowC, deepC, smoothstep(0.06, 0.78, depth)) * (1.0 - 0.76 * uNight);
		vec3 col = mix(body, sky, fres * mix(0.68, 0.9, uNight));
		// Sunlit water sparkles dancing on the moving ripples.
		float specTight = pow(max(dot(R, uSunDir), 0.0), 180.0);
		float specBroad = pow(max(dot(R, uSunDir), 0.0), 28.0);
		col += uSunColor * (specTight * 1.55 + specBroad * 0.16) * (1.0 - 0.7 * uNight);
		// White water: turbulent boil right below the outlet, broken rapids over steep riffles, aeration on chutes.
		float churn = vKind < 0.5 ? exp(-vAlong / (0.9 + 2.2 * vRel)) : 0.0;
		float foamN = noise(vec2(vAlong * 1.7 - uTime * speed * 0.85, vSide * 4.2)) * 0.55
			+ noise(vec2(vAlong * 4.1 - uTime * speed * 1.3, vSide * 8.5)) * 0.45;
		float rapids = smoothstep(0.14, 0.42, steep) * (0.45 + 0.55 * vRel);
		float bankLap = smoothstep(waterEdge - 0.1, waterEdge - 0.02, side) * wet * (0.18 + 0.25 * vRel);
		float foam = smoothstep(0.56, 0.86, h0 * 0.35 + foamN * 0.65) * (rapids * 1.1 + churn * 0.95);
		foam += churn * 0.42 * smoothstep(0.28, 0.72, foamN);
		foam += bankLap * smoothstep(0.42, 0.78, foamN) * (1.0 - chute);
		// Chute: fast aerated sheet streaking down the concrete.
		float sheet = smoothstep(0.25, 0.8, noise(vec2(vSide * 8.0, vAlong * 0.65 - uTime * 6.0)) * 0.6 + foamN * 0.4);
		foam = mix(foam, (0.35 + 0.65 * sheet) * (0.5 + 0.5 * smoothstep(0.1, 0.35, steep)), chute);
		vec3 foamC = uFoam * mix(1.0, 0.18, uNight);
		col = mix(col, foamC, clamp(foam, 0.0, 1.0) * 0.88);
		// The bank: a wet foot, a cut face lit by the sun on one side and in shade on the other, then a
		// low margin that thins into the land itself, with grass and scrub along it (green even in a
		// dry year, when the river is what keeps it alive).
		float grit = noise(vWorld.xz * 15.0) * 0.6 + noise(vWorld.xz * 5.0) * 0.4;
		float up = clamp((side - waterEdge) / (0.08 + 0.2 * noise(vec2(vAlong * 0.9, bankSeed + 5.7))), 0.0, 1.0);
		float face = 1.0 - smoothstep(0.75, 1.0, up);
		vec3 faceN = normalize(vec3(-sign(across) * vDir.x * 0.75, 1.0, -sign(across) * vDir.y * 0.75));
		float lit = mix(1.0, clamp(dot(faceN, uSunDir), 0.0, 1.0) * 1.05 + 0.2, face * cut);
		vec3 soil = uBank * mix(0.62, 1.4, smoothstep(0.0, 0.6, up)) * (0.72 + 0.5 * grit);
		float bar = smoothstep(0.15, 0.7, vBend * sign(across)) * cut;
		soil = mix(soil, uBank * 1.45 * (0.75 + 0.45 * grit), bar * smoothstep(0.1, 0.4, up));
		float tuft = noise(vWorld.xz * 7.0 + 3.0) * 0.6 + noise(vWorld.xz * 19.0) * 0.4;
		float grass = smoothstep(0.42, 0.56, tuft + 0.16 * up - 0.25 * bar) * smoothstep(0.1, 0.7, up);
		vec3 green = mix(vec3(0.075, 0.12, 0.035), vec3(0.15, 0.15, 0.055), uDryG) * (0.65 + 0.7 * tuft);
		vec3 bank = mix(soil, green, grass * 0.85) * lit * (1.0 - 0.7 * uNight);
		col = mix(bank, col, wet);
		// Dry run-out: stony bed, darker down the middle, wetting as the spill starts.
		vec3 bed = uBank * mix(0.36, 0.62, smoothstep(0.2, 0.9, side)) * (0.72 + 0.46 * grit) * (1.0 - 0.7 * uNight);
		col = mix(col, bed, runOut * (1.0 - smoothstep(0.02, 0.2, vRel)));
		// From afar: a clean natural river blue so the network reads clearly on the state view (dimmer at night).
		col = mix(col, uWater * mix(1.6, 0.9, uNight) + vec3(0.03, 0.07, 0.11), vFar * 0.75);
		// The margin breaks up into tufts and thins out before the strip's edge, so the land shows
		// through it and there is no outline.
		float rim = (1.0 - abs(vSide)) / 0.3 + (noise(vec2(vAlong * 1.1, bankSeed + 9.2)) - 0.5) * 0.5;
		float thin = smoothstep(0.0, 1.0, rim);
		float margin = mix(thin * 0.3 + 0.62 * smoothstep(0.0, 0.2, tuft - 0.72 + 0.5 * thin) * grass, 0.96, face);
		margin *= smoothstep(0.0, 0.06, 1.0 - abs(vSide));
		float edge = mix(mix(margin, 1.0, wet), 1.0 - smoothstep(0.97, 1.0, abs(vSide)), chute);
		// Joins: inside the other river's water neither bank is drawn, so the two run together, and the
		// one that joins fades into the bigger one's current.
		float inJoin = 1.0 - smoothstep(WATER - 0.12, WATER + 0.1, vJoin);
		edge *= 1.0 - inJoin * (1.0 - wet) * cut;
		edge *= 1.0 - vTrib * cut * (1.0 - smoothstep(0.08, WATER, vJoin));
		edge = mix(edge, 1.0 - smoothstep(0.75, 1.0, abs(vSide)), vFar);
		float ends = vKind < 0.5 ? smoothstep(0.0, 12.0, vEnd) : vKind < 1.5 ? smoothstep(0.0, 5.0, vAlong) : vKind > 2.5 ? smoothstep(0.0, 1.0, vAlong) : 1.0;
		float chuteA = max(clamp(vRel * 1.5, 0.0, 1.0), runOut * 0.9 * smoothstep(0.0, 0.4, vRun));
		float a = edge * ends * mainFade * lakeBlend * mix(1.0, chuteA, chute) * mix(0.95, 0.98, wet);
		float fog = smoothstep(uFogNear, uFogFar, length(cameraPosition - vWorld));
		gl_FragColor = vec4(mix(col, uFogColor, fog), a);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

const MIST_VERT = `
	attribute vec3 aBase;
	attribute float aDam;
	attribute vec3 aSeed;
	uniform float uTime;
	uniform float uMist[DAMS];
	uniform float uPx;
	varying float vA;
	void main() {
		int k = int(aDam + 0.5);
		float m = uMist[k];
		float surge = smoothstep(0.6, 1.3, m);
		float t = fract(uTime * (0.18 + 0.16 * aSeed.z + 0.1 * surge) + aSeed.x);
		float spread = (0.45 + t) * (1.0 + 0.85 * surge);
		vec3 p = aBase + vec3((aSeed.y - 0.5) * 2.0 * spread, t * (0.85 + 2.6 * m + 1.8 * surge), (aSeed.z - 0.5) * 2.0 * spread);
		vec4 mv = modelViewMatrix * vec4(p, 1.0);
		vA = min(1.0, (0.28 + 0.78 * m) * sin(3.14159 * t)) * step(0.02, m);
		gl_PointSize = min(64.0, uPx * (0.65 + 1.55 * m + 0.7 * surge) * (0.5 + t) * 400.0 / -mv.z);
		gl_Position = projectionMatrix * mv;
	}`;

const MIST_FRAG = `
	uniform vec3 uColor;
	varying float vA;
	void main() {
		vec2 c = gl_PointCoord - 0.5;
		float d = dot(c, c) * 4.0;
		if (d > 1.0 || vA < 0.01) discard;
		gl_FragColor = vec4(uColor, (1.0 - d) * (1.0 - d) * vA * 0.3);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

const LIGHT_VERT = `
	attribute float aSeed;
	uniform float uTime;
	uniform float uOn;
	uniform float uPx;
	varying float vA;
	void main() {
		vec4 mv = modelViewMatrix * vec4(position, 1.0);
		vA = uOn * (0.8 + 0.2 * sin(uTime * 2.0 + aSeed * 40.0));
		gl_PointSize = uPx * clamp(260.0 / -mv.z, 2.0, 9.0);
		gl_Position = projectionMatrix * mv;
	}`;

const LIGHT_FRAG = `
	varying float vA;
	void main() {
		vec2 c = gl_PointCoord - 0.5;
		float d = length(c) * 2.0;
		if (d > 1.0 || vA < 0.01) discard;
		float core = smoothstep(1.0, 0.0, d);
		gl_FragColor = vec4(vec3(1.0, 0.82, 0.55) * (0.6 + core), core * core * vA);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

// Strips are drawn wider than the river to hold its cut bank and a grassy margin on each side; the
// water itself fills WATER of the strip, 0.82 of the nominal half width for the month's release.
const BANK = 1.5;
// At a dam's foot the canyon walls stand close, so the strip starts narrow and its banks open out.
const bankAt = (st, along) => {
	if (st.kind === KIND.CHUTE) return 1;
	const t = st.kind === KIND.OUTFLOW ? Math.min(1, along / 2.5) : 1;
	return 1.2 + (BANK - 1.2) * t;
};
const WATER = 0.82 / BANK;
const consts = (glsl, n) => glsl.replace(/DAMS/g, String(n)).replace(/\bBANK\b/g, BANK.toFixed(3)).replace(/\bWATER\b/g, WATER.toFixed(4));

// Joins between rivers. For every strip row close to another river: this row's offset from that
// river's centreline, how squarely the two cross, and the other river's nominal half width, so the
// shader knows how far across the other river each point lies for any month's widths. The code holds
// the other river's dam and kind, plus 512 when this river is the one that joins (it ends there).
export function joinRivers(strips, count) {
	const R = 3.2;
	const out = new Float32Array(count * 4);
	for (let v = 0; v < count; v++) out[v * 4 + 3] = -1;
	const riv = strips.filter((st) => st.kind !== KIND.CHUTE);
	const cells = new Map();
	const key = (x, z) => Math.floor(x / R) * 100003 + Math.floor(z / R);
	riv.forEach((st, si) => st.centre.forEach((p, i) => {
		const k = key(p[0], p[2]);
		if (!cells.has(k)) cells.set(k, []);
		cells.get(k).push(si, i);
	}));
	const near = (x, z, self) => {
		let best = null;
		let bd = R;
		for (let a = -1; a <= 1; a++) {
			for (let b = -1; b <= 1; b++) {
				const c = cells.get(key(x + a * R, z + b * R));
				if (!c) continue;
				for (let n = 0; n < c.length; n += 2) {
					if (c[n] === self) continue;
					const p = riv[c[n]].centre[c[n + 1]];
					const d = Math.hypot(p[0] - x, p[2] - z);
					if (d < bd) {
						bd = d;
						best = [ c[n], c[n + 1] ];
					}
				}
			}
		}
		return best;
	};
	// A river joins another when one of its ends lies on it.
	const touches = (a, b) => [ a.centre[0], a.centre[a.centre.length - 1] ].some((e) => b.centre.some((p) => Math.hypot(p[0] - e[0], p[2] - e[2]) < 0.9));
	const memo = new Map();
	const joinsInto = (a, b) => {
		const k = a * 1000 + b;
		if (!memo.has(k)) memo.set(k, touches(riv[a], riv[b]) && (!touches(riv[b], riv[a]) || a > b));
		return memo.get(k);
	};
	riv.forEach((st, si) => st.centre.forEach((p, i) => {
		const hit = near(p[0], p[2], si);
		if (!hit) return;
		const [ oi, j ] = hit;
		const o = riv[oi];
		// Past the other river's own end there is nothing to join.
		const q = o.centre[j];
		const [ nx, nz ] = o.frames[j];
		const along = (p[0] - q[0]) * nz - (p[2] - q[2]) * nx;
		if ((j === 0 || j === o.centre.length - 1) && Math.abs(along) > 0.35) return;
		const [ sx, sz ] = st.frames[i];
		const row = [ (p[0] - q[0]) * nx + (p[2] - q[2]) * nz, sx * nx + sz * nz, o.shape(j, o.alongs[j]), o.dam + 64 * o.kind + (joinsInto(si, oi) ? 512 : 0) ];
		for (let c = 0; c < ACROSS.length; c++) out.set(row, (st.start + i * ACROSS.length + c) * 4);
	}));
	return out;
}

// Per row: the strip's nominal half width and how sharply it bends (-1..1, + toward its +side).
function rowShapes(strips, count) {
	const out = new Float32Array(count * 3);
	for (const st of strips) {
		const c = st.centre;
		const raw = c.map((p, i) => {
			const a = c[Math.max(0, i - 4)];
			const b = c[Math.min(c.length - 1, i + 4)];
			const [ ux, uz ] = [ p[0] - a[0], p[2] - a[2] ];
			const [ vx, vz ] = [ b[0] - p[0], b[2] - p[2] ];
			const l = Math.hypot(ux, uz) * Math.hypot(vx, vz);
			return l > 1e-6 ? Math.max(-1, Math.min(1, (ux * vz - uz * vx) / l * 1.6)) : 0;
		});
		for (let i = 0; i < c.length; i++) {
			let bend = 0;
			for (let k = -3; k <= 3; k++) bend += raw[Math.max(0, Math.min(c.length - 1, i + k))] / 7;
			for (let k = 0; k < ACROSS.length; k++) out.set([ st.shape(i, st.alongs[i]), bend, bankAt(st, st.alongs[i]) ], (st.start + i * ACROSS.length + k) * 3);
		}
	}
	return out;
}

export function createOutflow(THREE, basins, dams, world, shared, quality) {
	const list = basins.basins;
	const n = list.length;
	const router = createRouter(basins, world);
	const out = { count: 0, side: [], along: [], meta: [], index: [], dir: [] };
	// Overview weight: the big reservoirs' rivers stay visible from far away.
	const weightOf = (b) => smooth(0.4e6, 1.2e6, b.r.capacity);
	const strips = [];
	const lengths = new Array(n).fill(0);
	// The downstream lake an outflow runs into, if any (e.g. Courtright -> Wishon).
	const into = new Array(n).fill(null);
	const scales = list.map((b) => Math.max(0.7, Math.min(1.6, dams.info.get(b.r.id).scale)));
	const smooth = (a, b, x) => {
		const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
		return t * t * (3 - 2 * t);
	};
	const ground = (x, z) => router.surface(x, z) + router.OFFSET;

	// Outflow paths first, biggest rivers first: a smaller river that reaches one already
	// laid down ends at the confluence instead of crossing it.
	const outSeq = new Array(n).fill(null);
	const joins = new Array(n).fill(null);
	const JOIN = 1.1;
	const cell = (x, z) => `${Math.floor(x / JOIN)},${Math.floor(z / JOIN)}`;
	const trunk = new Map();
	const endings = [];

	// Main-stem rivers and Delta channels on a coarse grid. An outflow never stops dead on a
	// slope: it runs on down the valley floor to the main stem it really feeds, into a lake, or
	// (far from any main stem, e.g. the Kings and Kern sinking into the Tulare basin) out onto
	// flat valley ground, where it fades.
	const STEM_CELL = 4;
	const ONWARD_MAX = 140;
	const stemGrid = new Map();
	const stemPts = [];
	const stems = stemLines(world);
	for (const line of stems) {
		for (const p of line) {
			p.reach = STEM_REACH[line.name] ?? Infinity;
			stemPts.push(p);
			const key = `${Math.floor(p[0] / STEM_CELL)},${Math.floor(p[1] / STEM_CELL)}`;
			if (!stemGrid.has(key)) stemGrid.set(key, []);
			stemGrid.get(key).push(p);
		}
	}
	const nearStem = (x, z, r) => {
		const cx = Math.floor(x / STEM_CELL);
		const cz = Math.floor(z / STEM_CELL);
		let best = null;
		let bd = r;
		for (let i = -1; i <= 1; i++) {
			for (let j = -1; j <= 1; j++) {
				for (const p of stemGrid.get(`${cx + i},${cz + j}`) ?? []) {
					const d = Math.hypot(p[0] - x, p[1] - z);
					if (d < bd) {
						bd = d;
						best = p;
					}
				}
			}
		}
		return best;
	};
	const lakeAt = (x, z, own, s = 1.0) => list.find((o) => o !== own && Math.abs(x - o.cx) < o.reach && Math.abs(z - o.cz) < o.reach && o.sOf(...o.toLocal(x, z)) < s);
	const nearestStem = (x, z) => {
		let best = null;
		let bd = Infinity;
		for (const p of stemPts) {
			const d = Math.hypot(p[0] - x, p[1] - z);
			if (d < bd && d < p.reach) {
				bd = d;
				best = p;
			}
		}
		return [ best, bd ];
	};
	const ground2 = (x, z) => router.surface(x, z);
	// The open sea or a bay (west of the Delta, whose islands also sit below sea level).
	const atSea = (x, z) => {
		const [ lon, lat ] = world.unproject(x, z);
		return lon < -121.86 && world.metresAt(lon, lat) <= 0;
	};
	const slopeAt = (x, z) => Math.hypot(ground2(x + 1, z) - ground2(x - 1, z), ground2(x, z + 1) - ground2(x, z - 1)) / 2;
	// Lowest ground a little way round a point, relative to it: >= 0 means water there sits in a
	// hollow with nowhere lower to go.
	const dropAt = (x, z) => {
		let drop = Infinity;
		for (let k = 0; k < 16; k++) drop = Math.min(drop, ground2(x + Math.cos(k * Math.PI / 8) * 1.5, z + Math.sin(k * Math.PI / 8) * 1.5) - ground2(x, z));
		return drop;
	};
	const dangles = (x, z) => dropAt(x, z) < -0.2 && slopeAt(x, z) >= 0.1;
	// Carry a ground path on from where steepest descent gave up: down the valley floor
	// (lowest ground in a cone around the way to the nearest main stem), never climbing.
	function onward(pts, own) {
		// A river that reaches another lake ends at its shore.
		const enters = pts.findIndex(([ x, z ], i) => i > 2 && lakeAt(x, z, own));
		if (enters > 0) return pts.slice(0, enters + 1);
		// A river whose own descent already crosses a small coastal main stem ends where it meets it
		// (the Central Valley rivers' outflows run on down their canyons to where they join).
		const meets = pts.findIndex(([ x, z ], i) => i > 2 && nearStem(x, z, 1.2)?.reach < Infinity);
		if (meets > 0) return [ ...pts.slice(0, meets + 1), nearStem(...pts[meets], 1.2) ];
		const out = pts.slice();
		let [ px, pz ] = out[out.length - 1];
		if (nearStem(px, pz, 1.2) || lakeAt(px, pz, own)) return out;
		const prev = out[Math.max(0, out.length - 3)];
		let hx = px - prev[0];
		let hz = pz - prev[1];
		let [ tgt, td ] = nearestStem(px, pz);
		const reach = td < ONWARD_MAX;
		if (Math.hypot(hx, hz) < 1e-6) [ hx, hz ] = [ tgt[0] - px, tgt[1] - pz ];
		let l = Math.hypot(hx, hz) || 1;
		hx /= l;
		hz /= l;
		let low = ground2(px, pz);
		const STEP = router.STEP;
		const steps = Math.ceil((reach ? td * 2.5 : 90) / STEP);
		for (let s = 0; s < steps; s++) {
			// Far from any main stem: run on until the ground levels out onto a valley floor.
			if (!reach && s * STEP > 10) {
				const sl = Math.hypot(ground2(px + 1, pz) - ground2(px - 1, pz), ground2(px, pz + 1) - ground2(px, pz - 1)) / 2;
				if (sl < 0.08) break;
			}
			if (reach && s % 20 === 19) [ tgt ] = nearestStem(px, pz);
			let bx = hx;
			let bz = hz;
			if (reach) {
				const tl = Math.hypot(tgt[0] - px, tgt[1] - pz) || 1;
				bx = hx * 0.45 + ((tgt[0] - px) / tl) * 0.55;
				bz = hz * 0.45 + ((tgt[1] - pz) / tl) * 0.55;
				l = Math.hypot(bx, bz) || 1;
				bx /= l;
				bz /= l;
			}
			let best = null;
			for (let a = -1.4; a <= 1.4001; a += 0.2) {
				const dx = bx * Math.cos(a) - bz * Math.sin(a);
				const dz = bx * Math.sin(a) + bz * Math.cos(a);
				const q = [ px + dx * STEP, pz + dz * STEP ];
				const g = ground2(...q);
				const score = g + Math.abs(a) * (reach ? 0.05 : 0.02);
				if (!best || score < best.score) best = { q, g, score, dx, dz };
			}
			// Never back over the dam into its own lake.
			{
				const [ uq, vq ] = own.toLocal(...best.q);
				if (uq > own.dam.u - 0.3 && own.sOf(uq, vq) < 1.3) best.g = Infinity;
			}
			if (best.g > low + CLIMB * 0.8) {
				// Blocked ahead: any way round that does not climb, short of turning back on itself.
				for (let a = -2.6; a <= 2.6001; a += 0.2) {
					const dx = hx * Math.cos(a) - hz * Math.sin(a);
					const dz = hx * Math.sin(a) + hz * Math.cos(a);
					const q = [ px + dx * STEP, pz + dz * STEP ];
					const g = ground2(...q);
					const [ uq, vq ] = own.toLocal(...q);
					if (uq > own.dam.u - 0.3 && own.sOf(uq, vq) < 1.3) continue;
					if (g < best.g) best = { q, g, score: g, dx, dz };
				}
				if (best.g > low + CLIMB * 0.8) break;
			}
			[ px, pz ] = best.q;
			out.push(best.q);
			hx = hx * 0.5 + best.dx * 0.5;
			hz = hz * 0.5 + best.dz * 0.5;
			l = Math.hypot(hx, hz) || 1;
			hx /= l;
			hz /= l;
			low = Math.min(low, best.g);
			const hit = nearStem(px, pz, 1.2);
			if (hit) {
				out.push(hit);
				break;
			}
			if (lakeAt(px, pz, own) || atSea(px, pz)) break;
		}
		return out;
	}
	// Where a mapped main river starts at a dam (the American at Folsom, the Stanislaus at New
	// Melones, the Yuba a little below New Bullards Bar), the dam's outflow is that river: it eases
	// onto the mapped course and ends on it, instead of running down the valley beside it as a second one.
	function ontoOwnStem(toe, own) {
		const line = stems.find((l) => STEM_DAM[l.name] === own.r.id);
		if (!line) return null;
		let at = 0;
		let bd = Infinity;
		line.forEach((p, i) => {
			const d = Math.hypot(p[0] - toe[0], p[1] - toe[1]);
			if (d < bd) [ bd, at ] = [ d, i ];
		});
		if (bd > 3) return null;
		const [ ox, oz ] = [ toe[0] - line[at][0], toe[1] - line[at][1] ];
		const pts = [ toe ];
		let run = 0;
		for (let i = at + 1; i < line.length && run < 11; i++) {
			const seg = Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
			for (let k = 1, m = Math.max(1, Math.round(seg / router.STEP)); k <= m; k++) {
				const t = k / m;
				const ease = 1 - smooth(0, 9, run + seg * t);
				const p = [ line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t + ox * ease, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t + oz * ease ];
				// Stays on the downstream side of its dam.
				if (own.toLocal(...p)[0] < own.dam.u - 0.6) pts.push(p);
			}
			run += seg;
		}
		return pts.length > 12 ? pts : null;
	}
	function upValley(own, maxLen) {
		let u = 0;
		while (u < own.Lu * 2 && own.sOf(u, 0) < 1) u += 0.2;
		let [ px, pz ] = own.toWorld(u + 0.3, 0);
		const path = [ [ px, pz ] ];
		let high = ground2(px, pz);
		let [ hx, hz ] = own.eu;
		const STEP = router.STEP;
		for (let walked = 0; walked < maxLen; walked += STEP) {
			let best = null;
			for (let a = -1.2; a <= 1.2001; a += 0.2) {
				const dx = hx * Math.cos(a) - hz * Math.sin(a);
				const dz = hx * Math.sin(a) + hz * Math.cos(a);
				const q = [ px + dx * STEP, pz + dz * STEP ];
				const g = ground2(...q);
				if (g < high - CLIMB * 0.8 || own.sOf(...own.toLocal(...q)) < 1) continue;
				const score = g + Math.abs(a) * 0.05;
				if (!best || score < best.score) best = { q, g, score, dx, dz };
			}
			if (!best) break;
			[ px, pz ] = best.q;
			path.push(best.q);
			high = Math.max(high, best.g);
			hx = hx * 0.55 + best.dx * 0.3 + own.eu[0] * 0.15;
			hz = hz * 0.55 + best.dz * 0.3 + own.eu[1] * 0.15;
			const l = Math.hypot(hx, hz) || 1;
			hx /= l;
			hz /= l;
		}
		return path.reverse();
	}
	// Carry an inflow on from the full-pool shore down the lake bed toward the dam, so it always
	// reaches the water however low the lake is (the part under water is hidden).
	// Carry an inflow on from the full-pool shore across the lake bed to its deepest point, so it
	// meets the water however low the lake is (the part under water is hidden). The route is the
	// one water itself would take: a priority flood from the shore (lowest pass first) to the bottom.
	function intoBed(pts, own) {
		const out = pts.slice();
		const H = 0.4;
		const [ ua, ub ] = [ own.u0 - 0.5, own.Lu * 1.4 ];
		const [ va, vb ] = [ -own.Lv * 1.4, own.Lv * 1.4 ];
		const nu = Math.ceil((ub - ua) / H) + 1;
		const nv = Math.ceil((vb - va) / H) + 1;
		const N = nu * nv;
		const hgt = new Float32Array(N).fill(Infinity);
		let bottom = -1;
		for (let i = 0; i < nu; i++) {
			for (let j = 0; j < nv; j++) {
				const u = ua + i * H;
				const v = va + j * H;
				const sv = own.sOf(u, v);
				if (sv > 1.1 || u < own.dam.u + 0.4) continue;
				const k = i * nv + j;
				hgt[k] = ground2(...own.toWorld(u, v));
				if (sv < 1 && (bottom < 0 || hgt[k] < hgt[bottom])) bottom = k;
			}
		}
		const [ sx, sz ] = out[out.length - 1];
		const [ su, sv ] = own.toLocal(sx, sz);
		let start = -1;
		let sd = Infinity;
		for (let k = 0; k < N; k++) {
			if (hgt[k] === Infinity) continue;
			const d = Math.hypot(ua + Math.floor(k / nv) * H - su, va + (k % nv) * H - sv);
			if (d < sd) {
				sd = d;
				start = k;
			}
		}
		if (start < 0 || bottom < 0) return out;
		const key = new Float32Array(N).fill(Infinity);
		const prev = new Int32Array(N).fill(-1);
		const done = new Uint8Array(N);
		const heap = [];
		const push = (k) => {
			heap.push(k);
			let c = heap.length - 1;
			while (c > 0) {
				const p = (c - 1) >> 1;
				if (key[heap[p]] <= key[heap[c]]) break;
				[ heap[p], heap[c] ] = [ heap[c], heap[p] ];
				c = p;
			}
		};
		const pop = () => {
			const top = heap[0];
			const last = heap.pop();
			if (heap.length) {
				heap[0] = last;
				let c = 0;
				for (;;) {
					const l = c * 2 + 1;
					const r = l + 1;
					let m = c;
					if (l < heap.length && key[heap[l]] < key[heap[m]]) m = l;
					if (r < heap.length && key[heap[r]] < key[heap[m]]) m = r;
					if (m === c) break;
					[ heap[m], heap[c] ] = [ heap[c], heap[m] ];
					c = m;
				}
			}
			return top;
		};
		key[start] = hgt[start];
		push(start);
		while (heap.length) {
			const k = pop();
			if (done[k]) continue;
			done[k] = 1;
			if (k === bottom) break;
			const i = Math.floor(k / nv);
			const j = k % nv;
			for (const [ di, dj ] of [ [ 1, 0 ], [ -1, 0 ], [ 0, 1 ], [ 0, -1 ], [ 1, 1 ], [ 1, -1 ], [ -1, 1 ], [ -1, -1 ] ]) {
				const ii = i + di;
				const jj = j + dj;
				if (ii < 0 || jj < 0 || ii >= nu || jj >= nv) continue;
				const q = ii * nv + jj;
				if (done[q] || hgt[q] === Infinity) continue;
				// Lowest pass first; among equal passes, the lower ground.
				const kq = Math.max(key[k], hgt[q]) + hgt[q] * 1e-3;
				if (kq < key[q]) {
					key[q] = kq;
					prev[q] = k;
					push(q);
				}
			}
		}
		if (!done[bottom]) return out;
		const route = [];
		for (let k = bottom; k >= 0 && k !== start; k = prev[k]) route.push(own.toWorld(ua + Math.floor(k / nv) * H, va + (k % nv) * H));
		return out.concat(route.reverse());
	}
	// Where (well down the line) it turns by more than about 70 degrees over 1.5 units either side
	// just after its lowest point so far, i.e. it can only go on by climbing round a corner: the
	// last point on that low flat.
	function sharpLow(seq) {
		const al = [ 0 ];
		for (let i = 1; i < seq.length; i++) al.push(al[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][2] - seq[i - 1][2]));
		let low = Infinity;
		for (let i = 0, j = 0, k = 0; i < seq.length; i++) {
			low = Math.min(low, seq[i][1]);
			while (j < i && al[i] - al[j] > 1.5) j++;
			while (k < seq.length - 1 && al[k] - al[i] < 1.5) k++;
			if (j === i || k === i || al[i] < 12) continue;
			const ax = seq[i][0] - seq[j][0];
			const az = seq[i][2] - seq[j][2];
			const bx = seq[k][0] - seq[i][0];
			const bz = seq[k][2] - seq[i][2];
			const cos = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1);
			if (cos >= 0.34) continue;
			// Fade out on the flat just before the corner, if it climbs there from its low.
			for (let m = i; m >= j; m--) if (seq[m][1] < low + 0.08) return m;
		}
		return -1;
	}
	// Smoothing radius: about one cell of the elevation grid (finer grid at high quality).
	const SMOOTH = quality === "low" ? 2.2 : 2;
	const order = list.map((_, i) => i).sort((a, b) => list[b].r.capacity - list[a].r.capacity);
	for (const di of order) {
		const b = list[di];
		const info = dams.info.get(b.r.id);
		// From the downstream toe, along the canyon floor, then downhill.
		// Arch dams bulge upstream, so start below the dam line, never in the lake.
		// The search starts from the foot of the face's full run (info.routeFrom), which can lie
		// out beyond where the face goes under high ground downstream (Perris).
		const foot = [ info.toePoint[0], info.toePoint[2] ];
		const from = info.routeFrom ?? foot;
		const fromU = info.routeU ?? info.toeU;
		const toe = fromU <= b.dam.u - 0.6 ? from : b.toWorld(b.dam.u - 0.6, b.toLocal(...from)[1]);
		const raw0 = router.downhill(toe, [ -b.eu[0], -b.eu[1] ], 24 + b.Lu * 2.4, { avoid: b });
		const pts = ontoOwnStem(toe, b) ?? onward(raw0, b);
		let seq = router.drape(pts);
		// The river itself leaves from the foot of the face as it shows, running straight (never
		// below where it starts) to where the search began.
		if (Math.hypot(toe[0] - foot[0], toe[1] - foot[1]) > 0.05 && seq.length) {
			const steps = Math.ceil(Math.hypot(toe[0] - foot[0], toe[1] - foot[1]) / 0.3);
			for (let k = steps - 1; k >= 0; k--) {
				const x = foot[0] + (toe[0] - foot[0]) * k / steps;
				const z = foot[1] + (toe[1] - foot[1]) * k / steps;
				seq.unshift([ x, Math.max(seq[0][1], ground(x, z)), z ]);
			}
		}
		for (let k = 6; k < seq.length; k++) {
			const [ x, , z ] = seq[k];
			let hit = null;
			for (let i = -1; i <= 1 && !hit; i++) {
				for (let j = -1; j <= 1 && !hit; j++) {
					for (const t of trunk.get(`${Math.floor(x / JOIN) + i},${Math.floor(z / JOIN) + j}`) ?? []) {
						if (t.di !== di && Math.hypot(t.p[0] - x, t.p[2] - z) < JOIN) {
							hit = t;
							break;
						}
					}
				}
			}
			if (hit) {
				seq = seq.slice(0, k);
				const last = seq[seq.length - 1];
				// Run on into the bigger river, unless that point lies back the way it came.
				const prev = seq[Math.max(0, seq.length - 4)];
				const ax = last[0] - prev[0];
				const az = last[2] - prev[2];
				const bx = hit.p[0] - last[0];
				const bz = hit.p[2] - last[2];
				if ((ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1) > -0.34) seq.push([ hit.p[0], Math.min(last[1], hit.p[1]), hit.p[2] ]);
				joins[di] = list[hit.di].r.id;
				break;
			}
		}
		// The traced course follows the elevation grid cell by cell: smooth it at that scale (and blend
		// the lead-in from the dam into it), keeping both ends and never letting it climb.
		seq = smoothCourse(seq, ground, { radius: SMOOTH, climb: CLIMB * 0.97 });
		outSeq[di] = seq;
		for (const p of seq) {
			const key = cell(p[0], p[2]);
			if (!trunk.has(key)) trunk.set(key, []);
			trunk.get(key).push({ p, di });
		}
	}

	// Inflow of each lake: traced from its upstream shore up the valley floor (lowest ground that
	// never drops going upstream, so the river never climbs going down), then carried from the shore
	// across the lake bed toward the dam, so it meets the water at any level.
	const inSeqs = list.map((b) => smoothCourse(router.drape(intoBed(upValley(b, b.Lu * 1.6 + 12), b)), ground, { radius: SMOOTH, climb: CLIMB * 0.97 }));
	// Near a point of another line? (its bounding box first, so far-off lines cost nothing)
	const boxOf = (sq) => sq.reduce((o, p) => [ Math.min(o[0], p[0]), Math.min(o[1], p[2]), Math.max(o[2], p[0]), Math.max(o[3], p[2]) ], [ Infinity, Infinity, -Infinity, -Infinity ]);
	const MEET = 0.45;
	const meetAt = (sq, box, x, z) => (x < box[0] - MEET || z < box[1] - MEET || x > box[2] + MEET || z > box[3] + MEET ? undefined : sq.find((q) => Math.hypot(q[0] - x, q[2] - z) < MEET));
	// Two inflows that share a valley above their lakes (Courtright's and Wishon's) must not weave
	// over each other: one of them begins below the last place they meet on open ground.
	const lastMeet = (a, b) => {
		const box = boxOf(b);
		for (let k = a.length - 1; k >= 0; k--) {
			if (meetAt(b, box, a[k][0], a[k][2]) && !lakeAt(a[k][0], a[k][2], null, 1.0)) return k;
		}
		return -1;
	};
	for (let a = 0; a < n; a++) {
		for (let b = a + 1; b < n; b++) {
			if (Math.hypot(list[a].cx - list[b].cx, list[a].cz - list[b].cz) > list[a].Lu * 3 + list[b].Lu * 3) continue;
			const ka = lastMeet(inSeqs[a], inSeqs[b]);
			if (ka < 0) continue;
			const kb = lastMeet(inSeqs[b], inSeqs[a]);
			const [ seq, k ] = inSeqs[a].length - ka >= inSeqs[b].length - kb ? [ inSeqs[a], ka ] : [ inSeqs[b], kb ];
			if (seq.length - k > 8) seq.splice(0, k);
		}
	}
	// A river that runs into a lake and meets that lake's own inflow on the way ends there, as a
	// confluence, instead of crossing it.
	const inBoxes = inSeqs.map(boxOf);
	outSeq.forEach((seq, di) => {
		if (!seq || seq.length < 8 || joins[di]) return;
		let cut = null;
		for (let k = 6; k < seq.length && !cut; k++) {
			for (const [ oi, other ] of inSeqs.entries()) {
				if (oi === di || other.length <= 6) continue;
				const q = meetAt(other, inBoxes[oi], seq[k][0], seq[k][2]);
				if (q) cut = [ k, q ];
			}
		}
		// Another dam's river may already end further down this one.
		if (!cut || outSeq.some((o, oi) => joins[oi] === list[di].r.id && seq.findIndex((p) => Math.hypot(p[0] - o[o.length - 1][0], p[2] - o[o.length - 1][2]) < 1.2) >= cut[0])) return;
		seq.length = cut[0];
		const last = seq[seq.length - 1];
		seq.push([ cut[1][0], Math.min(last[1], cut[1][1]), cut[1][2] ]);
	});

	list.forEach((b, di) => {
		const info = dams.info.get(b.r.id);
		const sc = scales[di];
		const seq = outSeq[di];
		if (seq.length > 2) {
			// A river that stops just short of a main stem runs on onto it, so the two ribbons meet:
			// from the point of its last stretch closest to the stem, and never turning back.
			let onto = null;
			if (!joins[di] && nearStem(seq[seq.length - 1][0], seq[seq.length - 1][2], 1.6)) {
				let bestK = seq.length - 1;
				let bestD = Infinity;
				// Over its last few units (the course is evenly spaced, about 0.3 apart).
				for (let k = seq.length - 1, d0 = 0; k >= 3 && d0 < 9; d0 += Math.hypot(seq[k][0] - seq[k - 1][0], seq[k][2] - seq[k - 1][2]), k--) {
					const q = nearStem(seq[k][0], seq[k][2], 2.5);
					const d = q ? Math.hypot(q[0] - seq[k][0], q[1] - seq[k][2]) : Infinity;
					if (d < bestD - 0.02) {
						bestD = d;
						bestK = k;
					}
				}
				seq.length = bestK + 1;
				const t = seq[bestK];
				const h = seq[bestK - 3];
				const q = nearStem(t[0], t[2], 2.5);
				const dx = t[0] - h[0];
				const dz = t[2] - h[2];
				if (q && (q[0] - t[0]) * dx + (q[1] - t[2]) * dz >= -0.26 * Math.hypot(q[0] - t[0], q[1] - t[2]) * Math.hypot(dx, dz)) onto = q;
				// Meet the stem at a slant, a little way down it, rather than square on to the nearest point.
				if (onto) {
					const hl = Math.hypot(dx, dz) || 1;
					let bestCos = -2;
					for (let i = -1; i <= 1; i++) {
						for (let j = -1; j <= 1; j++) {
							for (const p of stemGrid.get(`${Math.floor(t[0] / STEM_CELL) + i},${Math.floor(t[2] / STEM_CELL) + j}`) ?? []) {
								const d = Math.hypot(p[0] - t[0], p[1] - t[2]);
								if (d < 0.5 || d > 3) continue;
								const cos = ((p[0] - t[0]) * dx + (p[1] - t[2]) * dz) / (d * hl);
								if (cos > bestCos + 0.02) {
									bestCos = cos;
									onto = p;
								}
							}
						}
					}
				}
			}
			const tail = seq[seq.length - 1];
			if (onto && Math.hypot(onto[0] - tail[0], onto[1] - tail[2]) > 0.3) {
				const n = Math.ceil(Math.hypot(onto[0] - tail[0], onto[1] - tail[2]) / 0.4);
				for (let k = 1; k <= n; k++) {
					const x = tail[0] + (onto[0] - tail[0]) * k / n;
					const z = tail[2] + (onto[1] - tail[2]) * k / n;
					seq.push([ x, ground(x, z), z ]);
				}
				// Curve into that last reach rather than turning onto it at a corner (only the tail moves:
				// other rivers may already end on the line further up).
				const m = seq.length - n - 1;
				const a0 = seq.map((_, i) => smooth(m - 20, m - 4, i));
				const s2 = smoothCourse(seq, ground, { radius: SMOOTH, climb: CLIMB * 0.97, alpha0: a0 });
				seq.length = 0;
				seq.push(...s2);
			}
			// A river that would fade out anyway, and whose only way on from a flat low turns sharply
			// back up over a rise (the grid's ridges are too coarse to show where it really goes), fades
			// out on that flat instead of climbing round a square corner.
			if (!joins[di] && !nearStem(seq[seq.length - 1][0], seq[seq.length - 1][2], 1.6) && !lakeAt(seq[seq.length - 1][0], seq[seq.length - 1][2], b, 1.4) && !atSea(seq[seq.length - 1][0], seq[seq.length - 1][2])) {
				const cut = sharpLow(seq);
				// Rivers that join this one must all join above the cut.
				const joinAt = (sq) => {
					const e = sq[sq.length - 1];
					let bi = 0;
					seq.forEach((p, i) => {
						if (Math.hypot(p[0] - e[0], p[2] - e[2]) < Math.hypot(seq[bi][0] - e[0], seq[bi][2] - e[2])) bi = i;
					});
					return bi;
				};
				if (cut > 0 && list.every((o, oi) => joins[oi] !== b.r.id || (outSeq[oi] && joinAt(outSeq[oi]) < cut - 3))) seq.length = cut + 1;
			}
			// One that would still fade out on a slope with lower ground beside it stops a little sooner,
			// at the last place the ground levels out or holds the water.
			if (!joins[di] && !list.some((o, oi) => joins[oi] === b.r.id)) {
				const [ x, , z ] = seq[seq.length - 1];
				if (!nearStem(x, z, 1.6) && !lakeAt(x, z, b, 1.4) && !atSea(x, z)) {
					let k = seq.length - 1;
					while (k > seq.length * 0.7 && dangles(seq[k][0], seq[k][2])) k--;
					if (k > seq.length * 0.7) seq.length = k + 1;
				}
			}
			// How the river ends: at another dam's river, a main stem, a lake, or fading out on
			// flat valley ground. Only the last fades; the others run on into what they meet.
			const [ ex, , ez ] = seq[seq.length - 1];
			const ending = joins[di] ? "river" : nearStem(ex, ez, 1.6) ? "stem" : lakeAt(ex, ez, b, 1.4) ? "lake" : atSea(ex, ez) ? "sea" : "fade";
			const slope = slopeAt(ex, ez);
			const drop = dropAt(ex, ez);
			endings.push({ id: b.r.id, ending, x: +ex.toFixed(2), z: +ez.toFixed(2), slope: +slope.toFixed(3), drop: +drop.toFixed(3), length: 0 });
			const st = stripGeometry(seq, out, { dam: di, kind: KIND.OUTFLOW, joins: ending !== "fade", weight: weightOf(b) });
			endings[endings.length - 1].length = +st.length.toFixed(1);
			// Narrow at the outlet, wide tailrace, then a natural river width.
			// A river that fades out (sinking into the valley floor) dwindles over its last stretch.
			const total = st.length;
			const dwindle = ending === "fade" ? (d) => 0.06 + 0.94 * smooth(0, 14, total - d) : () => 1;
			const shape = (i, d) => sc * (0.55 + 0.45 * smooth(0, 3, d)) * (1 - 0.5 * smooth(5, 16, d)) * dwindle(d);
			strips.push({ ...st, kind: KIND.OUTFLOW, dam: di, taper: [ false, ending === "fade" ], centre: seq, shape, sample: ground });
			lengths[di] = st.length;
			const end = seq[seq.length - 1];
			const next = list.find((o) => o !== b && o.sOf(...o.toLocal(end[0], end[2])) < 1.4);
			if (next) into[di] = next.r.id;
		}

		const inSeq = inSeqs[di];
		if (inSeq.length > 6) {
			const st = stripGeometry(inSeq, out, { dam: di, kind: KIND.INFLOW, weight: weightOf(b) });
			const shape = (i) => sc * (0.6 + 0.4 * (i / inSeq.length));
			strips.push({ ...st, kind: KIND.INFLOW, dam: di, centre: inSeq, shape, sample: ground });
		}

		// Spillway chute (embankment dams): white water on the chute floor itself.
		// The chute's water runs on from the stilling basin over the ground to the dam's own river
		// (or the nearest river below), so it never ends in a field.
		if (info.chute) {
			const line = info.chute.slice();
			const tail = line[line.length - 1];
			// Target: the river point that is near and reachable without climbing over a rise
			// (the climb along the straight run is penalised heavily).
			const climb = (p) => {
				const len = Math.hypot(p[0] - tail[0], p[2] - tail[2]);
				const steps = Math.max(1, Math.ceil(len / 0.5));
				let top = -Infinity;
				for (let k = 1; k < steps; k++) top = Math.max(top, ground2(tail[0] + (p[0] - tail[0]) * k / steps, tail[2] + (p[2] - tail[2]) * k / steps));
				return Math.max(0, top - Math.max(tail[1] - 0.17, p[1]));
			};
			const cands = [];
			for (const [ si, sq ] of outSeq.entries()) {
				if (!sq || sq.length < 3) continue;
				for (const p of sq) {
					const d = Math.hypot(p[0] - tail[0], p[2] - tail[2]) + (si === di ? 0 : 2);
					if (d < 16) cands.push([ d, p ]);
				}
			}
			cands.sort((a, b) => a[0] - b[0]);
			let q = null;
			let qd = Infinity;
			// Prefer a target ahead of the chute, so the water bends on rather than doubling back.
			const prev = line[Math.max(0, line.length - 4)];
			const hx = tail[0] - prev[0];
			const hz = tail[2] - prev[2];
			const hl = Math.hypot(hx, hz) || 1;
			for (const [ d, p ] of cands.slice(0, 160)) {
				const dl = Math.hypot(p[0] - tail[0], p[2] - tail[2]) || 1;
				const cos = ((p[0] - tail[0]) * hx + (p[2] - tail[2]) * hz) / (dl * hl);
				const score = d * (1 + 0.9 * (1 - cos)) + 12 * climb(p);
				if (score < qd) {
					qd = score;
					q = p;
				}
			}
			if (q) {
				const len = Math.hypot(q[0] - tail[0], q[2] - tail[2]);
				const steps = Math.max(1, Math.ceil(len / 0.3));
				for (let k = 1; k <= steps; k++) {
					const x = tail[0] + (q[0] - tail[0]) * k / steps;
					const z = tail[2] + (q[2] - tail[2]) * k / steps;
					line.push([ x, ground(x, z), z ]);
				}
			}
			info.chuteLine = line;
			info.chuteMeets = q ? [ q[0], q[1], q[2] ] : null;
			// Overview weight slot carries where the concrete ends (the run-out shows dry past it).
			const concreteEnd = info.chute.reduce((acc, p, i) => (i ? acc + Math.hypot(p[0] - info.chute[i - 1][0], p[2] - info.chute[i - 1][2]) : 0), 0);
			const st = stripGeometry(line, out, { dam: di, kind: KIND.CHUTE, weight: line.length > info.chute.length ? concreteEnd : 1e6 });
			// On the concrete the floor height stands; past it the water lies on the ground.
			strips.push({ ...st, kind: KIND.CHUTE, dam: di, centre: line, shape: (i) => info.chuteWidth * (i >= info.chute.length ? 1.25 : 1), sample: (x, z, y) => Math.max(y, ground(x, z)) });
		}
	});

	// Main stems and Delta channels as the same ribbon, so close up a river below a dam runs on
	// into the Sacramento or San Joaquin instead of meeting a line that has faded out. Each
	// carries the release of the big dam above it; on the valley floor it never fades.
	const damIndex = new Map(list.map((b, i) => [ b.r.id, i ]));
	const mainRuns = [];
	for (const line of stems) {
		const di = damIndex.get(STEM_DAM[line.name] ?? "SHA");
		if (di === undefined) continue;
		// Only on the valley floor and away from the reservoirs' carved ground: in the foothill
		// canyons and around the lakes the outflow ribbons already run.
		// Start where the first dam's river joins it, so a dam's outflow and the main stem do not
		// run side by side below the dam.
		let from = 0;
		const joinsHere = endings.filter((e) => e.ending === "stem").map((e) => line.findIndex(([ x, z ]) => Math.hypot(x - e.x, z - e.z) < 1.7)).filter((i) => i >= 0);
		if (joinsHere.length) from = Math.min(...joinsHere);
		const runs = [];
		let run = [];
		for (const [ x, z ] of line.slice(from)) {
			if (!lakeAt(x, z, null, 1.0)) run.push([ x, ground2(x, z) + router.OFFSET, z ]);
			else if (run.length) {
				runs.push(run);
				run = [];
			}
		}
		if (run.length) runs.push(run);
		const wide = line.name in STEM_DAM ? 0.85 : 0.6;
		for (const seq of runs) if (seq.length >= 3) mainRuns.push({ line, di, wide, seq, taper: [ false, false ] });
	}
	// The waypoints are approximate, so a tributary can end (or a Delta channel start) a few
	// kilometres short of the river it meets. Close any such gap with a short reach to the nearest
	// point of the other ribbon; an end with no ribbon near it (a river whose dam is not drawn)
	// narrows to nothing instead of stopping square.
	const REACH = 9;
	// Rivers join rivers (or a dam's outflow); a Delta channel joins those first and another
	// channel only when no river is near, so two channels that start at one junction never
	// just hook onto each other, adrift from the river they leave.
	const outflowLines = strips.filter((st) => st.kind === KIND.OUTFLOW).map((st) => st.centre);
	const isRiver = (r) => r.line.name in STEM_DAM;
	const others = (self, any) => [ ...mainRuns.filter((r) => r !== self && (any || isRiver(r))).map((r) => r.seq), ...outflowLines ];
	for (const r of mainRuns) {
		for (const atEnd of [ false, true ]) {
			const end = atEnd ? r.seq[r.seq.length - 1] : r.seq[0];
			// (a main stem that starts beside its own dam runs out of that dam's river, below)
			const lake = lakeAt(end[0], end[2], null, 1.6);
			if ((lake && (atEnd || STEM_DAM[r.line.name] !== lake.r.id)) || atSea(end[0], end[2])) continue;
			let pool = others(r, false);
			// Nearest point of another river that the line can reach without turning back on itself
			// (the reach leaves within about 105 degrees of the line's own heading at that point).
			const nearest = (p, i) => {
				const j = Math.max(0, Math.min(r.seq.length - 1, i + (atEnd ? -3 : 3)));
				const hx = p[0] - r.seq[j][0];
				const hz = p[2] - r.seq[j][2];
				const hl = Math.hypot(hx, hz) || 1;
				let best = null;
				let bd = Infinity;
				for (const seq of pool) {
					for (const q of seq) {
						const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
						if (d > 0.5 && ((q[0] - p[0]) * hx + (q[2] - p[2]) * hz) / (d * hl) < 0.34) continue;
						if (d < bd) {
							bd = d;
							best = q;
						}
					}
				}
				return [ bd, best ];
			};
			// Where along its last (or first) stretch the line comes closest to another river: a
			// waypoint end that overshoots past the junction is cut back there, so the join never
			// doubles back into a hook.
			const span = Math.min(40, Math.floor(r.seq.length / 3));
			let pick = { i: atEnd ? r.seq.length - 1 : 0, d: Infinity, q: null };
			for (let k = 0; k <= span; k++) {
				const i = atEnd ? r.seq.length - 1 - k : k;
				const [ d, q ] = nearest(r.seq[i], i);
				if (d < pick.d - 0.05) pick = { i, d, q };
			}
			if (pick.d > REACH && !isRiver(r)) {
				pool = others(r, true);
				pick = { i: atEnd ? r.seq.length - 1 : 0, d: Infinity, q: null };
				for (let k = 0; k <= span; k++) {
					const i = atEnd ? r.seq.length - 1 - k : k;
					const [ d, q ] = nearest(r.seq[i], i);
					if (d < pick.d - 0.05) pick = { i, d, q };
				}
			}
			if (pick.d > REACH) {
				r.taper[atEnd ? 1 : 0] = true;
				continue;
			}
			if (atEnd) r.seq.length = pick.i + 1;
			else r.seq.splice(0, pick.i);
			if (pick.d <= 0.5) continue;
			const p = r.seq[atEnd ? r.seq.length - 1 : 0];
			const n = Math.ceil(pick.d / 0.5);
			const link = [];
			for (let k = 1; k <= n; k++) {
				const x = p[0] + (pick.q[0] - p[0]) * k / n;
				const z = p[2] + (pick.q[2] - p[2]) * k / n;
				link.push([ x, ground2(x, z) + router.OFFSET, z ]);
			}
			if (atEnd) r.seq.push(...link);
			else r.seq.unshift(...link.reverse());
		}
	}
	// Gap links are straight reaches: let each main stem curve into them.
	for (const r of mainRuns) r.seq = smoothCourse(r.seq, (x, z) => ground2(x, z) + router.OFFSET, { radius: SMOOTH * 1.5, spacing: 0.5 });
	for (const { line, di, wide, seq, taper } of mainRuns) {
		{
			// The ribbon carries the main stem from close up to the state view (where a cheap line
			// takes over), so a river below a dam always has the main stem it runs into. Narrower where the ground slopes
			// steeply across it, so it never bridges a valley side.
			const st = stripGeometry(seq, out, { dam: di, kind: KIND.MAIN, joins: true, weight: 0 });
			const narrow = seq.map((p, i) => {
				const [ sx, sz ] = st.frames[i];
				const cross = Math.abs(ground2(p[0] + sx * 1.5, p[2] + sz * 1.5) - ground2(p[0] - sx * 1.5, p[2] - sz * 1.5)) / 3;
				return Math.max(0.45, 1 - cross * 1.6);
			});
			const along = [ 0 ];
			for (let i = 1; i < seq.length; i++) along.push(along[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][2] - seq[i - 1][2]));
			const total = along[along.length - 1];
			const ends = (i) => (taper[0] ? smooth(0, 6, along[i]) : 1) * (taper[1] ? smooth(0, 6, total - along[i]) : 1);
			strips.push({ ...st, kind: KIND.MAIN, dam: di, name: line.name, taper, centre: seq, shape: (i) => wide * narrow[i] * (0.04 + 0.96 * ends(i)), sample: ground });
		}
	}

	const positions = new Float32Array(out.count * 3);
	const geom = new THREE.BufferGeometry();
	geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	geom.setAttribute("aSide", new THREE.Float32BufferAttribute(out.side, 1));
	geom.setAttribute("aAlong", new THREE.Float32BufferAttribute(out.along, 1));
	geom.setAttribute("aMeta", new THREE.Float32BufferAttribute(out.meta, 4));
	geom.setAttribute("aDir", new THREE.Float32BufferAttribute(out.dir, 2));
	geom.setAttribute("aShape", new THREE.BufferAttribute(rowShapes(strips, out.count), 3));
	geom.setAttribute("aJoin", new THREE.BufferAttribute(joinRivers(strips, out.count), 4));
	geom.setIndex(out.index);
	const release = new Array(n).fill(0);
	const levelU = new Array(n).fill(-100);
	const spill = new Array(n).fill(0);
	const night = { value: 0 };
	const ribbonMat = new THREE.ShaderMaterial({
		vertexShader: consts(RIBBON_VERT, n),
		fragmentShader: consts(RIBBON_FRAG, n),
		uniforms: {
			uTime: shared.uTime,
			uFogColor: shared.uFogColor,
			uFogNear: shared.uFogNear,
			uFogFar: shared.uFogFar,
			uRelease: { value: release },
			uLevel: { value: levelU },
			uSpill: { value: spill },
			uSunDir: shared.uSunDir,
			uSunColor: shared.uSunColor,
			uSkyTop: shared.uSkyTop,
			uSkyHorizon: shared.uSkyHorizon,
			uDryG: { value: 0.5 },
			uBank: { value: new THREE.Color(0x6e6352) },
			uWater: { value: new THREE.Color(0x2f7186) },
			uFoam: { value: new THREE.Color(0xf2fbff) },
			uNight: night,
		},
		transparent: true,
		depthWrite: false,
		side: THREE.DoubleSide,
		extensions: { derivatives: true },
		polygonOffset: true,
		polygonOffsetFactor: -6,
		polygonOffsetUnits: -6,
	});
	const ribbon = new THREE.Mesh(geom, ribbonMat);
	ribbon.renderOrder = 4;
	ribbon.frustumCulled = false;

	// Mist at each outlet and a billowing spray plume at the foot of active spillways.
	const perDam = quality === "high" ? 32 : 12;
	const mBase = [];
	const mDam = [];
	const mSeed = [];
	list.forEach((b, di) => {
		const info = dams.info.get(b.r.id);
		for (let k = 0; k < perDam; k++) {
			const at = k % 2 === 1 && info.spillBottom ? info.spillBottom : info.toePoint;
			mBase.push(at[0], at[1] + 0.22, at[2]);
			mDam.push(di);
			mSeed.push(Math.random(), Math.random(), Math.random());
		}
	});
	const mGeom = new THREE.BufferGeometry();
	mGeom.setAttribute("position", new THREE.Float32BufferAttribute(mBase, 3));
	mGeom.setAttribute("aBase", new THREE.Float32BufferAttribute(mBase, 3));
	mGeom.setAttribute("aDam", new THREE.Float32BufferAttribute(mDam, 1));
	mGeom.setAttribute("aSeed", new THREE.Float32BufferAttribute(mSeed, 3));
	const mist = new Array(n).fill(0);
	const px = { value: Math.min(window.devicePixelRatio || 1, 2) };
	const mistMat = new THREE.ShaderMaterial({
		vertexShader: MIST_VERT.replace(/DAMS/g, String(n)),
		fragmentShader: MIST_FRAG,
		uniforms: { uTime: shared.uTime, uMist: { value: mist }, uColor: { value: new THREE.Color(0xf4fbff) }, uPx: px },
		transparent: true,
		depthWrite: false,
	});
	const mistPoints = new THREE.Points(mGeom, mistMat);
	mistPoints.frustumCulled = false;
	mistPoints.renderOrder = 5;

	// Warm lights on crests and powerhouses, visible at night.
	const lPos = [];
	const lSeed = [];
	list.forEach((b) => {
		for (const p of dams.info.get(b.r.id).lights) {
			lPos.push(...p);
			lSeed.push(Math.random());
		}
	});
	const lGeom = new THREE.BufferGeometry();
	lGeom.setAttribute("position", new THREE.Float32BufferAttribute(lPos, 3));
	lGeom.setAttribute("aSeed", new THREE.Float32BufferAttribute(lSeed, 1));
	const lightOn = { value: 0 };
	const lights = new THREE.Points(lGeom, new THREE.ShaderMaterial({
		vertexShader: LIGHT_VERT,
		fragmentShader: LIGHT_FRAG,
		uniforms: { uTime: shared.uTime, uOn: lightOn, uPx: px },
		transparent: true,
		depthWrite: false,
		blending: THREE.AdditiveBlending,
	}));
	lights.frustumCulled = false;
	lights.renderOrder = 6;

	const group = new THREE.Group();
	group.add(ribbon, mistPoints, lights);

	// Half-width scale per kind for a release value.
	const widthFor = (kind, rel) => (kind === KIND.OUTFLOW ? 0.38 + 0.8 * rel : kind === KIND.INFLOW ? 0.3 + 0.25 * rel : kind === KIND.MAIN ? 0.7 + 0.9 * rel : 1);
	// Ground heights under each strip at five release levels. They are sampled in idle time
	// after the first frame; from then on a month change only interpolates between them
	// instead of re-sampling the terrain for every vertex, which used to cost a dropped
	// frame on every step of the drought replay.
	const LEVELS = [ 0, 0.25, 0.5, 0.75, 1 ];
	let groundSamples = 0;
	const pending = [];
	for (const st of strips) {
		const sample = st.sample;
		st.sample = (x, z, y) => {
			groundSamples++;
			return sample(x, z, y);
		};
		pending.push(st);
	}
	function fillLevels(st) {
		st.ys = LEVELS.map((rel) => {
			const k = widthFor(st.kind, rel);
			const tmp = new Float32Array(st.rows * ACROSS.length * 3);
			placeStrip({ ...st, start: 0 }, st.centre, (i, d) => st.shape(i, d) * k * bankAt(st, d), st.sample, tmp);
			const ys = new Float32Array(st.rows * ACROSS.length);
			for (let v = 0; v < ys.length; v++) ys[v] = tmp[v * 3 + 1];
			return ys;
		});
	}
	// Safari has no requestIdleCallback: fall back to short timer slices with a real budget.
	const idle = window.requestIdleCallback ?? ((fn) => setTimeout(() => {
		const t0 = performance.now();
		fn({ timeRemaining: () => 8 - (performance.now() - t0) });
	}, 50));
	const work = (deadline) => {
		while (pending.length && deadline.timeRemaining() > 2) fillLevels(pending.shift());
		if (pending.length) idle(work);
	};
	idle(work);
	function place(outlet, pos = positions) {
		for (const st of strips) {
			const rel = Math.min(1, Math.max(0, outlet[st.dam]));
			const k = widthFor(st.kind, rel);
			if (!st.ys) {
				placeStrip(st, st.centre, (i, d) => st.shape(i, d) * k * bankAt(st, d), st.sample, pos);
				continue;
			}
			const seg = Math.min(LEVELS.length - 2, Math.floor(rel * (LEVELS.length - 1)));
			const lo = st.ys[seg];
			const hi = st.ys[seg + 1];
			const t = rel * (LEVELS.length - 1) - seg;
			let local = 0;
			placeStrip(st, st.centre, (i, d) => st.shape(i, d) * k * bankAt(st, d), () => {
				const y = lo[local] + (hi[local] - lo[local]) * t;
				local++;
				return y;
			}, pos);
		}
	}
	place(new Array(n).fill(0.5));
	geom.attributes.position.needsUpdate = true;
	geom.computeBoundingSphere();
	// Second set of positions for the left half of the compare split, placed for that month.
	const mainAttr = geom.attributes.position;
	let compareAttr = null;
	let compareOutlet = null;

	// Points along both banks of every river, for riparian trees and boulders (`main` adds the
	// valley main stems, which carry no groves of their own).
	function bankPoints(step = 1.1, main = false) {
		const pts = [];
		for (const st of strips) {
			if (st.kind === KIND.CHUTE || (st.kind === KIND.MAIN && !main)) continue;
			const full = widthFor(st.kind, 1);
			for (let i = 0; i < st.centre.length; i++) {
				const d = st.alongs[i];
				if (Math.floor(d / step) === Math.floor((st.alongs[i - 1] ?? -1) / step)) continue;
				// (A main stem's ends taper out over ground its water still covers when it joins another.)
				const half = (st.kind === KIND.MAIN ? Math.max(st.shape(i, d), 0.8) : st.shape(i, d)) * full * bankAt(st, d);
				const [ sx, sz ] = st.frames[i];
				pts.push({ x: st.centre[i][0], z: st.centre[i][2], sx, sz, half, kind: st.kind, along: d });
			}
		}
		return pts;
	}

	// True when a point is on or beside a spillway chute.
	// Trees and wildlife ask this for every candidate point, so each chute keeps a bounding box of
	// its centreline and is skipped unless the point is inside it (plus the width and pad).
	let chuteBoxes = null;
	function nearChute(x, z, pad = 0.8) {
		if (!chuteBoxes) {
			chuteBoxes = strips.filter((st) => st.kind === KIND.CHUTE).map((st) => {
				let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
				for (const p of st.centre) {
					x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
					z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
				}
				return { st, half: st.shape(), x0, x1, z0, z1 };
			});
		}
		for (const c of chuteBoxes) {
			const w = c.half + pad;
			if (x < c.x0 - w || x > c.x1 + w || z < c.z0 - w || z > c.z1 + w) continue;
			const w2 = w * w;
			for (const p of c.st.centre) {
				const dx = p[0] - x;
				const dz = p[2] - z;
				if (dx * dx + dz * dz < w2) return true;
			}
		}
		return false;
	}

	return {
		group,
		lengths,
		// For tests: how each dam's river ends (river, stem, lake or fade) and the ground slope there.
		endings,
		// For tests: each strip's dam, kind, first and last centre point, lowest point and the
		// biggest step between neighbouring centre points (a gap in the line).
		// For tests: centre points of the main-stem ribbons.
		// Each dam's outflow centreline (for the flow pulses).
		centreOf: (di) => outSeq[di],
		outflowLines: () => strips.filter((st) => st.kind === KIND.OUTFLOW).map((st) => ({ dam: st.dam, pts: st.centre })),
		inflowLines: () => strips.filter((st) => st.kind === KIND.INFLOW).map((st) => ({ dam: st.dam, pts: st.centre })),
		stemPoints: () => strips.filter((st) => st.kind === KIND.MAIN).flatMap((st) => st.centre.map((p) => [ p[0], p[2] ])),
		links: () => strips.filter((st) => st.kind !== KIND.CHUTE && st.kind !== KIND.MAIN).map((st) => {
			let gap = 0;
			let minY = Infinity;
			st.centre.forEach((p, i) => {
				if (i) gap = Math.max(gap, Math.hypot(p[0] - st.centre[i - 1][0], p[2] - st.centre[i - 1][2]));
				minY = Math.min(minY, p[1]);
			});
			// Lowest point of the line inside its own lake outline (Infinity if it never gets there).
			const own = list[st.dam];
			let inLake = Infinity;
			for (const p of st.centre) if (own.sOf(...own.toLocal(p[0], p[2])) < 1.05) inLake = Math.min(inLake, p[1]);
			// Sharpest turn along the line, between headings about 1.5 units apart (a hook or U-turn
			// shows as a turn near 180 degrees).
			let turn = 0;
			const c = st.centre;
			for (let i = 0, j = 0, k = 0; i < c.length; i++) {
				while (j < i && st.alongs[i] - st.alongs[j] > 1.5) j++;
				while (k < c.length - 1 && st.alongs[k] - st.alongs[i] < 1.5) k++;
				if (j === i || k === i) continue;
				const a = [ c[i][0] - c[j][0], c[i][2] - c[j][2] ];
				const b = [ c[k][0] - c[i][0], c[k][2] - c[i][2] ];
				const cos = (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
				turn = Math.max(turn, Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI);
			}
			// First cross-section row as drawn (mean of its vertices in the position buffer).
			const cols = ACROSS.length;
			const drawn = [ 0, 0, 0 ];
			for (let c = 0; c < cols; c++) for (let a = 0; a < 3; a++) drawn[a] += positions[(st.start + c) * 3 + a] / cols;
			return { drawn, dam: st.dam, kind: st.kind, start: st.centre[0], end: st.centre[st.centre.length - 1], gap, minY, inLake, turn, weight: weightOf(own) };
		}),
		// For tests: the sharpest turn along each outflow, main-stem and chute run-out line, between
		// headings over a window of win units either side, and where it is.
		turns(win = 1.5) {
			return strips.filter((st) => st.kind !== KIND.INFLOW).map((st) => {
				const c = st.centre;
				const al = st.alongs;
				let turn = 0;
				let at = null;
				for (let i = 0, j = 0, k = 0; i < c.length; i++) {
					while (j < i && al[i] - al[j] > win) j++;
					while (k < c.length - 1 && al[k] - al[i] < win) k++;
					if (j === i || k === i) continue;
					const a = [ c[i][0] - c[j][0], c[i][2] - c[j][2] ];
					const b = [ c[k][0] - c[i][0], c[k][2] - c[i][2] ];
					const cos = (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
					const t = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
					if (t > turn) {
						turn = t;
						at = [ +c[i][0].toFixed(2), +c[i][2].toFixed(2), +al[i].toFixed(2) ];
					}
				}
				return { kind: [ "outflow", "inflow", "chute", "main" ][st.kind], name: st.name ?? list[st.dam].r.id, turn: +turn.toFixed(1), at, length: +st.length.toFixed(1) };
			});
		},
		bankPoints,
		nearChute,
		router,
		// For tests: each end of every outflow and main-stem ribbon, and how far it is from any
		// other ribbon (a free end far from everything, not in a lake or at sea, looks cut off).
		ribbonEnds() {
			const rib = strips.filter((st) => st.kind === KIND.OUTFLOW || st.kind === KIND.MAIN);
			const res = [];
			rib.forEach((st, si) => {
				for (const [ which, p, tapered ] of [ [ "start", st.centre[0], st.taper[0] ], [ "end", st.centre[st.centre.length - 1], st.taper[1] ] ]) {
					let near = Infinity;
					let to = null;
					rib.forEach((o, oi) => {
						if (oi === si) return;
						for (const q of o.centre) {
							const d = Math.hypot(q[0] - p[0], q[2] - p[2]);
							if (d < near) {
								near = d;
								to = o.name ?? list[o.dam].r.id;
							}
						}
					});
					res.push({ kind: st.kind === KIND.MAIN ? "main" : "outflow", name: st.name ?? list[st.dam].r.id, which, x: +p[0].toFixed(2), y: +p[1].toFixed(2), z: +p[2].toFixed(2), near: +near.toFixed(2), to, tapered, lake: Boolean(lakeAt(p[0], p[2], null, 1.6)), sea: atSea(p[0], p[2]) });
				}
			});
			return res;
		},
		// For tests: places where two river lines cut across each other and both run on past the
		// crossing (a plus shape), instead of one ending in the other as a confluence.
		crossings(past = 1.5) {
			const rib = strips.filter((st) => st.kind === KIND.OUTFLOW || st.kind === KIND.INFLOW);
			const cross = (ax, az, bx, bz) => ax * bz - az * bx;
			const res = [];
			for (let a = 0; a < rib.length; a++) {
				for (let b = a + 1; b < rib.length; b++) {
					const [ A, B ] = [ rib[a], rib[b] ];
					for (let i = 1; i < A.centre.length; i++) {
						const [ p, q ] = [ A.centre[i - 1], A.centre[i] ];
						for (let j = 1; j < B.centre.length; j++) {
							const [ u, v ] = [ B.centre[j - 1], B.centre[j] ];
							if (Math.abs(p[0] - u[0]) > 1 || Math.abs(p[2] - u[2]) > 1) continue;
							const d1 = cross(q[0] - p[0], q[2] - p[2], u[0] - p[0], u[2] - p[2]);
							const d2 = cross(q[0] - p[0], q[2] - p[2], v[0] - p[0], v[2] - p[2]);
							const d3 = cross(v[0] - u[0], v[2] - u[2], p[0] - u[0], p[2] - u[2]);
							const d4 = cross(v[0] - u[0], v[2] - u[2], q[0] - u[0], q[2] - u[2]);
							if (d1 * d2 >= 0 || d3 * d4 >= 0) continue;
							// (Wishon's inflow and Courtright's share a stretch down on Courtright's bed.)
							if (lakeAt(p[0], p[2], null, 1.0)) continue;
							const rest = Math.min(A.alongs[i], A.length - A.alongs[i], B.alongs[j], B.length - B.alongs[j]);
							if (rest > past) res.push({ a: `${list[A.dam].r.id}/${A.kind}`, b: `${list[B.dam].r.id}/${B.kind}`, x: +p[0].toFixed(1), z: +p[2].toFixed(1), rest: +rest.toFixed(1) });
						}
					}
				}
			}
			return res;
		},
		// The drawn river below a dam as world [x, z] points from the dam toe, followed on into
		// the river it joins (another dam's outflow line), as far as the drawn lines go.
		riverPath(di) {
			const pts = [];
			const via = [];
			const seen = new Set();
			let i = di;
			let from = 0;
			while (i >= 0 && !seen.has(i) && outSeq[i] && outSeq[i].length > 2) {
				seen.add(i);
				if (i !== di) via.push(list[i].r.id);
				const seq = outSeq[i];
				for (let k = from; k < seq.length; k++) pts.push([ seq[k][0], seq[k][2] ]);
				const j = joins[i] ? list.findIndex((b) => b.r.id === joins[i]) : -1;
				if (j < 0 || !outSeq[j]) break;
				const [ ex, ez ] = pts[pts.length - 1];
				let best = 0;
				let bd = Infinity;
				outSeq[j].forEach((p, k) => {
					const d = Math.hypot(p[0] - ex, p[2] - ez);
					if (d < bd) {
						bd = d;
						best = k;
					}
				});
				i = j;
				from = best + 1;
			}
			const lastId = list[seen.size ? [ ...seen ].pop() : di].r.id;
			const last = endings.find((e) => e.id === lastId);
			// Where the last dam's outflow ends on the main river that starts below it, follow that river on.
			const own = last?.ending === "stem" ? strips.find((st) => st.kind === KIND.MAIN && STEM_DAM[st.name] === lastId) : null;
			if (own) {
				const k = own.centre.findIndex((p) => Math.hypot(p[0] - last.x, p[2] - last.z) < 1.7);
				if (k >= 0) for (const p of own.centre.slice(k + 1)) pts.push([ p[0], p[2] ]);
			}
			return { pts, via, ending: last ? last.ending : null };
		},
		// For tests: terrain samples taken so far while placing strips (a month change takes none).
		groundSamples: () => groundSamples,
		levelsReady: () => pending.length === 0,
		// Rebuild the strips on the ground for a month's release (called on month change).
		setWidths(outlet) {
			place(outlet);
			geom.attributes.position.needsUpdate = true;
		},
		compareState: () => ({ placed: compareOutlet !== null, mainBound: geom.attributes.position === mainAttr }),
		// Compare: draw with the left month's river widths (outlet array), or back to the main ones (null).
		useCompare(outlet) {
			if (!outlet) {
				geom.setAttribute("position", mainAttr);
				return;
			}
			if (!compareAttr) compareAttr = new THREE.BufferAttribute(new Float32Array(positions.length), 3);
			if (outlet !== compareOutlet) {
				compareOutlet = outlet;
				place(outlet, compareAttr.array);
				compareAttr.needsUpdate = true;
			}
			geom.setAttribute("position", compareAttr);
		},
		// Current water surface per lake: inflows show only above it.
		setLevels(levels) {
			for (let i = 0; i < n; i++) levelU[i] = levels[i];
		},
		apply(outlet, spillNow) {
			for (let i = 0; i < n; i++) {
				release[i] = outlet[i];
				spill[i] = spillNow[i];
				mist[i] = Math.min(1, outlet[i] * 0.75 + spillNow[i] * 0.9);
			}
		},
		// How cured the land is this month (0 green, 1 golden): the banks' grass follows it part way.
		setGold(v) {
			ribbonMat.uniforms.uDryG.value = v;
		},
		setNight(v) {
			night.value = v;
			lightOn.value = v;
			ribbonMat.uniforms.uWater.value.set(v > 0.5 ? 0x3f8fb8 : 0x2f7186);
			ribbonMat.uniforms.uBank.value.set(v > 0.5 ? 0x4a4a50 : 0x6e6352);
		},
		state: () => list.map((b, i) => ({
			id: b.r.id,
			width: release[i] > 0.001 && lengths[i] > 0 ? widthFor(KIND.OUTFLOW, release[i]) * scales[i] : 0,
			length: lengths[i],
			into: into[i],
			joins: joins[i],
			mist: mist[i],
			chuteSpill: strips.some((s) => s.dam === i && s.kind === KIND.CHUTE) ? spill[i] : null,
		})),
		// For tests: worst gap between drawn water and the ground, and worst climb along a path.
		verify() {
			let maxGap = 0;
			let maxClimb = 0;
			let worst = null;
			let climbAt = null;
			const P = positions;
			const cols = ACROSS.length;
			for (const st of strips) {
				if (st.kind === KIND.CHUTE) continue;
				for (let r = 0; r < st.rows; r++) {
					for (let c = 0; c < cols; c++) {
						const v = st.start + r * cols + c;
						const pts = [ [ P[v * 3], P[v * 3 + 1], P[v * 3 + 2] ] ];
						if (c < cols - 1) {
							// Midpoint of each cross-section segment, as the GPU draws it.
							const w = v + 1;
							pts.push([ (P[v * 3] + P[w * 3]) / 2, (P[v * 3 + 1] + P[w * 3 + 1]) / 2, (P[v * 3 + 2] + P[w * 3 + 2]) / 2 ]);
						}
						for (const [ x, y, z ] of pts) {
							const gap = Math.abs(y - (router.surface(x, z) + router.OFFSET));
							if (gap > maxGap) {
								maxGap = gap;
								worst = `${list[st.dam].r.id} ${[ "outflow", "inflow", "chute", "main stem" ][st.kind]} at ${x.toFixed(0)},${z.toFixed(0)}`;
							}
						}
					}
				}
				// Main stems follow mapped courses across the flat valley floor, not a computed descent.
				if (st.kind === KIND.MAIN) continue;
				let low = Infinity;
				for (const p of st.centre) {
					if (p[1] - low > maxClimb) {
						maxClimb = p[1] - low;
						climbAt = `${list[st.dam].r.id} ${[ "outflow", "inflow", "chute", "main stem" ][st.kind]} at ${p[0].toFixed(0)},${p[2].toFixed(0)}`;
					}
					low = Math.min(low, p[1]);
				}
			}
			return { maxGap: +maxGap.toFixed(3), maxClimb: +Math.max(0, maxClimb).toFixed(3), worst, climbAt, strips: strips.length };
		},
	};
}
