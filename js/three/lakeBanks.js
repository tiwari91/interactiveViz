// The bare banks of a lake that is down (High quality only): the ground a full lake covers, drawn once
// more over the terrain with what falling water leaves on it. Waves cut a small bench wherever the
// level rested, so the slope is ruled with fine level steps, paler treads over dark risers; silt cracks
// as it dries on the flats, and a line of driftwood lies along the old high water.
const VERT = `
	attribute float lake;
	uniform sampler2D uLevels;
	uniform float uFull[LAKES];
	varying vec3 vWorld;
	varying float vY;
	varying float vAbove;
	varying float vDown;
	varying vec3 vN;
	void main() {
		vec4 w = modelMatrix * vec4(position, 1.0);
		vWorld = w.xyz;
		vY = position.y;
		vAbove = position.y - texture2D(uLevels, vec2((lake + 0.5) / 64.0, 0.5)).r;
		vDown = uFull[int(lake + 0.5)] - position.y;
		vN = normal;
		gl_Position = projectionMatrix * viewMatrix * w;
	}`;

const FRAG = `
	uniform sampler2D uNoise;
	uniform sampler2D uGravel;
	uniform vec3 uSunDir;
	uniform vec3 uSunColor;
	uniform vec3 uSkyTop;
	uniform vec3 uSkyHorizon;
	uniform float uNight;
	varying vec3 vWorld;
	varying float vY;
	varying float vAbove;
	varying float vDown;
	varying vec3 vN;
	void main() {
		if (vAbove < -0.03 || vDown < -0.02) discard;
		float dist = length(cameraPosition - vWorld);
		float near = 1.0 - smoothstep(45.0, 90.0, dist);
		if (near <= 0.0) discard;
		vec4 n1 = texture2D(uNoise, vWorld.xz * 0.06);
		vec4 n2 = texture2D(uNoise, vWorld.xz * 0.6);
		vec3 N = normalize(vN);
		float slope = 1.0 - N.y;
		// Benches: level steps, not quite evenly spaced, waving a little and broken where gullies cut them.
		float y = vY + (n1.r - 0.5) * 0.10 + (n2.r - 0.5) * 0.02;
		float at = y * 9.0 + sin(y * 7.0) * 0.9;
		float px = max(fwidth(at), 1e-4);
		float f = fract(at);
		float riser = smoothstep(0.0, 0.10 + px, f) * (1.0 - smoothstep(0.22, 0.34 + px, f));
		float tread = smoothstep(0.45, 0.6, f) * (1.0 - smoothstep(0.92, 1.0, f));
		float strong = 0.4 + 0.6 * fract(sin(floor(at) * 12.99) * 437.5);
		float show = strong * smoothstep(0.01, 0.07, slope) * (1.0 - smoothstep(0.35, 0.9, px)) * (0.35 + 0.65 * smoothstep(0.3, 0.6, n2.g * 0.4 + n1.b * 0.6));
		vec3 light = uSunColor * mix(1.5, 0.95, uNight) * max(dot(N, uSunDir), 0.0) + mix(uSkyHorizon, uSkyTop, 0.45) * mix(0.5, 1.3, uNight);
		// Stones and silt. The lower the bank, the longer it lay under water and the greyer its mud.
		vec3 grit = texture2D(uGravel, vWorld.xz * 0.9).rgb;
		vec3 c = mix(grit * 1.35, vec3(0.31, 0.245, 0.175) * (0.75 + 0.5 * n2.b), smoothstep(0.3, 0.65, n1.r * 0.6 + n2.r * 0.4));
		c = mix(c, vec3(dot(c, vec3(0.34))) * vec3(1.06, 1.0, 0.9), 0.35 * smoothstep(0.3, 2.5, vDown));
		// Dried mud on the flats, cracked.
		float flat_ = 1.0 - smoothstep(0.015, 0.06, slope);
		c = mix(c, vec3(0.34, 0.29, 0.22) * (0.7 + 0.45 * (1.0 - smoothstep(0.72, 0.9, texture2D(uNoise, vWorld.xz * 1.7).g))), flat_ * 0.6);
		c *= 1.0 - 0.5 * riser * show;
		c *= 1.0 + 0.32 * tread * show;
		// Wet at the water's edge, in a narrow uneven band.
		float damp = 1.0 - smoothstep(0.02, 0.07 + 0.09 * n2.r + 0.05 * n1.g, vAbove);
		c *= mix(1.0, 0.42, damp);
		// Driftwood and litter along the high-water line.
		float wrack = (1.0 - smoothstep(0.02, 0.06, abs(vDown - 0.07 - 0.05 * n1.r))) * smoothstep(0.72, 0.86, texture2D(uNoise, vWorld.xz * vec2(1.3, 1.1)).a * 0.5 + n2.g * 0.5);
		c = mix(c, vec3(0.42, 0.37, 0.3), wrack * 0.8);
		float a = near * smoothstep(-0.02, 0.1 + 0.12 * n2.r, vDown) * (0.72 + 0.2 * damp);
		gl_FragColor = vec4(c * light, a);
		#include <tonemapping_fragment>
		#include <encodings_fragment>
	}`;

// patches: the terrain's mesh of ground round the lakes; levels: its texture of water levels.
export function createLakeBanks(THREE, patches, basins, levels, shared, textures) {
	const src = patches.geometry;
	const bare = src.attributes.bare.array;
	const all = src.index.array;
	const index = [];
	for (let i = 0; i < all.length; i += 3) if (bare[all[i]] + bare[all[i + 1]] + bare[all[i + 2]] > 0) index.push(all[i], all[i + 1], all[i + 2]);
	const geom = new THREE.BufferGeometry();
	for (const name of [ "position", "normal", "lake" ]) geom.setAttribute(name, src.attributes[name]);
	geom.setIndex(index);
	const mat = new THREE.ShaderMaterial({
		vertexShader: VERT.replace("LAKES", String(basins.basins.length)),
		fragmentShader: FRAG,
		uniforms: {
			uLevels: levels, uFull: { value: basins.basins.map((b) => b.P) }, uNoise: textures.uNoise, uGravel: textures.uGravel,
			uSunDir: shared.uSunDir, uSunColor: shared.uSunColor, uSkyTop: shared.uSkyTop, uSkyHorizon: shared.uSkyHorizon, uNight: shared.uLift,
		},
		transparent: true,
		depthWrite: false,
		extensions: { derivatives: true },
		polygonOffset: true,
		polygonOffsetFactor: -3,
		polygonOffsetUnits: -3,
	});
	const mesh = new THREE.Mesh(geom, mat);
	mesh.renderOrder = 1;
	mesh.frustumCulled = false;
	return {
		mesh,
		// Not drawn at all from far off.
		update(dist) {
			mesh.visible = dist < 110;
		},
	};
}
