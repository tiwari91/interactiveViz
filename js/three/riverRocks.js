// Boulders standing in the rivers and what the current does round them: a collar of foam on the
// upstream face, two lines of white water trailing off it and a slack eddy between (High quality only).
// The boulders themselves are drawn with the trees (riparian.js), cell by cell; the wakes are one mesh.
import { widthFor } from "./riverShader.js";
import { hash2 } from "./world.js";

const VERT = `
	attribute vec3 aAt;
	attribute vec4 aFlow; // downstream x, z, size of the boulder, a number of its own
	attribute vec3 aBed; // dam, kind, how deep the full channel is here (0 at its brim)
	uniform float uRelease[DAMS];
	varying vec2 vUv;
	varying float vWet;
	varying float vSeed;
	varying float vDist;
	float widthFor(float kind, float rel) {
		return kind < 0.5 ? 0.13 + 1.05 * rel : kind < 1.5 ? 0.3 + 0.25 * rel : 0.7 + 0.9 * rel;
	}
	void main() {
		float rel = uRelease[int(aBed.x + 0.5)];
		float depth = aBed.z - 1.0 + pow(widthFor(aBed.y, rel) / widthFor(aBed.y, 1.0), 1.9);
		vWet = smoothstep(0.02, 0.18, depth) * (0.45 + 0.55 * rel) * step(0.02, rel);
		// x: across, y: downstream, in sizes of the boulder.
		vUv = vec2(position.x * 2.6, position.z * 7.5 + 2.2) * 0.85;
		vSeed = aFlow.w;
		vec3 p = aAt;
		p.xz += (aFlow.xy * vUv.y + vec2(-aFlow.y, aFlow.x) * vUv.x) * aFlow.z;
		vec4 mv = modelViewMatrix * vec4(p, 1.0);
		vDist = -mv.z;
		gl_Position = vWet > 0.01 && vDist < 45.0 ? projectionMatrix * mv : vec4(0.0, 0.0, 2.0, 1.0);
	}`;

const FRAG = `
	uniform sampler2D uNoise;
	uniform float uTime;
	uniform vec3 uSunDir;
	uniform vec3 uSunColor;
	uniform vec3 uSkyTop;
	uniform vec3 uSkyHorizon;
	uniform float uNight;
	varying vec2 vUv;
	varying float vWet;
	varying float vSeed;
	varying float vDist;
	void main() {
		float y = vUv.y;
		float x = vUv.x + 0.12 * sin(y * 1.3 - uTime * 2.0 + vSeed * 9.0) * smoothstep(0.5, 3.0, y);
		float r = length(vec2(x, y * (y > 0.0 ? 0.75 : 1.0)));
		// Piled up on the upstream side, thin round the back.
		float collar = (1.0 - smoothstep(0.08, 0.34, abs(r - 1.02))) * smoothstep(0.9, -0.6, y);
		// The shear lines either side of the eddy, spreading and breaking up downstream.
		float arm = 0.95 + 0.13 * max(y, 0.0);
		float tail = (1.0 - smoothstep(0.05, 0.2 + 0.11 * max(y, 0.0), abs(abs(x) - arm))) * smoothstep(-0.1, 0.5, y) * (1.0 - smoothstep(1.8, 5.6, y));
		float inside = (1.0 - smoothstep(arm - 0.4, arm, abs(x))) * smoothstep(0.6, 1.1, y) * (1.0 - smoothstep(1.2, 4.0, y));
		float t = uTime * 0.55;
		float lace = texture2D(uNoise, vec2(y * 0.05 - t * 0.12 + vSeed, x * 0.1 + vSeed * 3.0)).g;
		collar *= 0.35 + 0.65 * smoothstep(0.35, 0.65, texture2D(uNoise, vec2(x * 0.17 + vSeed, y * 0.17 - t * 0.2)).r);
		float white = clamp(collar * 0.62 + tail * 0.5 + inside * 0.25, 0.0, 0.95) * vWet;
		float foam = smoothstep(1.0 - white - 0.15, 1.0 - white + 0.25, lace);
		float a = max(foam * smoothstep(0.02, 0.2, white), white * white * 0.4);
		vec3 light = uSunColor * mix(1.5, 0.95, uNight) * max(uSunDir.y, 0.0) + mix(uSkyHorizon, uSkyTop, 0.45) * mix(0.5, 1.3, uNight);
		a *= 1.0 - smoothstep(25.0, 45.0, vDist);
		if (a < 0.01) discard;
		gl_FragColor = vec4(vec3(0.66, 0.7, 0.71) * (0.6 + 0.4 * lace) * light, a * 0.9);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

// strips: the rivers of outflow.js with their rows' shape (halves, thread, riffle, fall), each with
// sample(x, z), the height of its water; inLake(x, z): ground some lake covers when it is full. Returns the boulders for riparian.js and the wakes' mesh.
export function createRiverRocks(THREE, strips, { dams, release, shared, textures, night, inLake }) {
	const rocks = [];
	const wakes = [];
	for (const st of strips) {
		if (st.kind > 1 || st.calm) continue;
		const full = widthFor(st.kind, 1);
		for (let i = 2; i < st.rows - 2; i++) {
			const d = st.alongs[i];
			const h = (n) => hash2(st.start + i * 7, n * 13 + 5);
			const rapid = Math.min(1, st.riffle[i] * 0.55 + st.fall[i] * 3.5);
			// Not on the sill under the dam, and few on the long quiet reaches far below it.
			if (st.kind === 0 && d < 0.8) continue;
			const n = h(1) < 0.12 + 0.85 * rapid ? 1 + Math.round(h(2) * 2.4 * rapid) : 0;
			for (let k = 0; k < n; k++) {
				const g = (m) => hash2(st.start + i * 7 + k * 1009, m * 17 + 3);
				const side = (g(1) * 2 - 1) * (g(2) < 0.45 ? 0.62 : 0.4);
				const t = side > st.thread[i] ? (side - st.thread[i]) / (0.6 - st.thread[i]) : (st.thread[i] - side) / (0.6 + st.thread[i]);
				const half = st.halves[i];
				const [ sx, sz ] = st.frames[i];
				const slip = (g(3) - 0.5) * 0.3;
				const x = st.centre[i][0] + sx * side * half + sz * slip;
				const z = st.centre[i][2] + sz * side * half - sx * slip;
				if (inLake(x, z)) continue;
				const y = st.sample(x, z, st.centre[i][1]) + 0.03;
				const size = (0.013 + 0.05 * Math.pow(g(4), 3.6)) * Math.min(1, 0.45 + half / (full * 1.2)) * (1 + 0.4 * rapid);
				rocks.push({ x, y, z, size, turn: g(5) * 6.28, tone: g(6) });
				if (t < 0.72 && size > 0.022 && st.fall[i] < 0.12) wakes.push({ x, y, z, size, dx: sz, dz: -sx, seed: g(7), dam: st.dam, kind: st.kind, bed: 1 - t * t });
			}
		}
	}
	const geom = new THREE.InstancedBufferGeometry();
	geom.setAttribute("position", new THREE.Float32BufferAttribute([ -0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5 ], 3));
	geom.setIndex([ 0, 2, 1, 1, 2, 3 ]);
	geom.setAttribute("aAt", new THREE.InstancedBufferAttribute(new Float32Array(wakes.flatMap((w) => [ w.x, w.y, w.z ])), 3));
	geom.setAttribute("aFlow", new THREE.InstancedBufferAttribute(new Float32Array(wakes.flatMap((w) => [ w.dx, w.dz, w.size, w.seed ])), 4));
	geom.setAttribute("aBed", new THREE.InstancedBufferAttribute(new Float32Array(wakes.flatMap((w) => [ w.dam, w.kind, w.bed ])), 3));
	geom.instanceCount = wakes.length;
	const mesh = new THREE.Mesh(geom, new THREE.ShaderMaterial({
		vertexShader: VERT.replace(/\bDAMS\b/g, String(dams)),
		fragmentShader: FRAG,
		uniforms: { uRelease: { value: release }, uTime: shared.uTime, uNoise: textures.uNoise, uSunDir: shared.uSunDir, uSunColor: shared.uSunColor, uSkyTop: shared.uSkyTop, uSkyHorizon: shared.uSkyHorizon, uNight: night },
		transparent: true,
		depthWrite: false,
		side: THREE.DoubleSide,
		polygonOffset: true,
		polygonOffsetFactor: -8,
		polygonOffsetUnits: -8,
	}));
	mesh.frustumCulled = false;
	mesh.renderOrder = 5;
	return { rocks, mesh };
}
