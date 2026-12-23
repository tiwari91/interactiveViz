// What the dams and the rock round them are made of: photo textures (CC0, see README) for High
// quality, and the dam material, which adds lift lines, block joints, seep streaks, damp and
// waterline marks from each face's own coordinates (see dams.js).
const FILES = {
	cliff: "cliff.jpg", cliffN: "cliff-normal.jpg", slope: "slope.jpg",
	rockfill: "rockfill.jpg", rockfillN: "rockfill-normal.jpg", concrete: "concrete.jpg",
};

// Material numbers in the dam meshes (attribute aMat).
export const MAT = { CONCRETE: 0, RIPRAP: 1, EARTH: 2, ROAD: 3, STEEL: 4, WINDOW: 5, FLOAT: 6, ROCKFILL: 7 };

// Uniforms for the photo textures; uTex goes from 0 to 1 when all have loaded (until then, and on
// Low quality for good, the shaders keep their plain procedural look).
export function photoTextures(THREE, quality) {
	const u = { uTex: { value: 0 } };
	for (const key of Object.keys(FILES)) u[`u_${key}`] = { value: null };
	if (quality !== "high") return u;
	const loader = new THREE.TextureLoader();
	const base = new URL("../../assets/textures/", import.meta.url).href;
	Promise.all(Object.entries(FILES).map(([ key, file ]) => loader.loadAsync(base + file).then((t) => {
		t.wrapS = t.wrapT = THREE.RepeatWrapping;
		t.anisotropy = 8;
		if (!key.endsWith("N")) t.encoding = THREE.sRGBEncoding;
		u[`u_${key}`].value = t;
	}))).then(() => (u.uTex.value = 1)).catch(() => { /* the plain look stays */ });
	return u;
}

const VERT_HEAD = `#include <common>
attribute float aMat;
attribute vec4 aInfo;
attribute float aDam;
uniform sampler2D uLevels;
varying vec3 vDamW;
varying float vMat;
varying vec4 vInfo;
varying float vOver;
varying vec3 vDamN;`;

const FRAG_HEAD = `#include <common>
varying vec3 vDamW;
varying float vMat;
varying vec4 vInfo; // metres-like face coordinates: along the wall, down from the crest, height over the ground, lake side
varying float vOver; // height over this month's water
varying vec3 vDamN;
uniform float uNight;
uniform float uGrass;
float gDamBump;
vec3 gPhotoN;
float gRough;
float dh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float dn(vec2 p) {
	vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(dh(i), dh(i + vec2(1.0, 0.0)), f.x), mix(dh(i + vec2(0.0, 1.0)), dh(i + vec2(1.0, 1.0)), f.x), f.y);
}
// A thin line every period, kept from shimmering by fading as it gets narrower than a pixel.
float ruled(float x, float period, float width) {
	float w = fwidth(x) / period;
	float d = abs(fract(x / period + 0.5) - 0.5);
	return (1.0 - smoothstep(width, width + max(w, 0.01), d)) * (1.0 - smoothstep(0.25, 0.7, w));
}
#ifdef PHOTO
uniform float uTex;
uniform sampler2D u_concrete;
uniform sampler2D u_rockfill;
uniform sampler2D u_rockfillN;
uniform sampler2D u_slope;
// A texture relative to its own mean, so it adds detail without changing the colour under it.
vec3 detailOf(sampler2D t, vec2 uv) { return texture2D(t, uv).rgb / max(textureLod(t, uv, 9.0).rgb, vec3(0.01)); }
#endif`;

const FRAG_COLOR = `#include <color_fragment>
{
	vec3 c = diffuseColor.rgb;
	float along = vInfo.x;
	float down = vInfo.y;
	float above = vInfo.z;
	float lake = vInfo.w;
	gDamBump = 0.0;
	gPhotoN = vec3(0.0);
	gRough = 0.9;
	if (vMat < 0.5) {
		// Concrete placed in 5 ft lifts and 50 ft blocks: each block a slightly different grey.
		vec2 block = vec2(0.13, 0.075);
		vec2 id = floor(vec2(along, down) / block);
		float tone = 0.88 + 0.1 * dh(id + 3.0) + 0.14 * dh(vec2(id.x, 7.0));
		float lift = ruled(down, 0.0375, 0.05);
		float joint = ruled(along, block.x, 0.022);
		float blotch = dn(vec2(along * 2.1, down * 3.0)) * 0.6 + dn(vec2(along * 7.0, down * 6.0)) * 0.4;
		// Water marks: dark seep streaks that start at a joint or a lift and fan down the face.
		float s1 = dn(vec2(along * 19.0, down * 1.3)) * dn(vec2(along * 5.0 + 9.0, down * 0.6));
		float s2 = dn(vec2(along * 47.0, down * 2.2 + 5.0));
		float streak = smoothstep(0.2, 0.55, s1) * (0.45 + 0.55 * s2) * smoothstep(0.0, 0.25, down);
		// Pale lime leached out below some lifts.
		float lime = smoothstep(0.72, 0.95, dn(vec2(along * 31.0 + 4.0, down * 1.7))) * smoothstep(0.55, 0.8, dn(vec2(along * 2.3, down * 4.0 + 8.0)));
		float edge = smoothstep(0.035, 0.0, down) * 0.10;
		float k = tone * (0.86 + 0.24 * blotch);
		#ifdef PHOTO
		vec3 photo = mix(vec3(1.0), detailOf(u_concrete, vec2(along * 0.62, -down * 0.5)) * 0.65 + detailOf(u_concrete, vec2(along * 2.9 + 0.3, -down * 2.6)) * 0.35, uTex);
		k *= mix(1.0, clamp(dot(photo, vec3(0.333)), 0.45, 1.5), 0.62);
		c *= mix(vec3(1.0), clamp(photo / max(dot(photo, vec3(0.333)), 0.2), 0.8, 1.2), 0.7);
		gDamBump += dot(photo, vec3(0.333)) * 0.0022;
		#endif
		k *= 1.0 - 0.11 * lift - 0.17 * joint;
		k = mix(k, k * 0.45, streak * 0.9 * (1.0 - lake));
		// Broad weathering: the upper face washed pale, the lower face darkened by years of seepage.
		k *= mix(1.0, 0.74, smoothstep(0.25, 0.8, dn(vec2(along * 1.3 + 3.0, down * 0.9)) * 0.7 + 0.35 * min(down, 1.2)) * (1.0 - lake));
		c *= k;
		c = mix(c, vec3(0.62, 0.6, 0.55), lime * 0.35 * (1.0 - lake));
		c *= (1.0 + edge) * (1.0 - 0.3 * uNight);
		// Damp, algae-dark foot where the wall meets rock and tailwater.
		float foot = 1.0 - smoothstep(0.0, 0.12 + 0.12 * dn(vec2(along * 6.0, 2.0)), above);
		c *= mix(vec3(1.0), vec3(0.46, 0.46, 0.42), foot * (1.0 - lake));
		gDamBump += -lift * 0.0013 - joint * 0.002 + blotch * 0.0015;
		gRough = 0.86 - 0.25 * foot;
	} else if (vMat < 1.5 || vMat > 6.5) {
		// Dumped rock: riprap on lake faces, coarser graded rock on a rockfill dam.
		vec2 rp = vec2(along, down * 1.15);
		float patches = dn(rp * 2.2) * 0.6 + dn(rp * 6.3) * 0.4;
		#ifdef PHOTO
		float s = vMat > 6.5 ? 1.5 : 2.1;
		vec3 p1 = texture2D(u_rockfill, rp * s).rgb;
		vec3 p2 = texture2D(u_rockfill, rp.yx * s * 0.37 + 0.31).rgb;
		vec3 photo = mix(p1, p2, 0.38);
		photo = mix(vec3(dot(photo, vec3(0.333))), photo, 0.45) * 1.12;
		c = mix(c * (0.75 + 0.5 * patches), photo * (0.72 + 0.5 * patches) * (c / max(dot(c, vec3(0.333)), 0.05)), uTex);
		gPhotoN = (mix(texture2D(u_rockfillN, rp * s).xyz, texture2D(u_rockfillN, rp.yx * s * 0.37 + 0.31).xyz, 0.4) * 2.0 - 1.0) * uTex;
		gDamBump += dot(photo, vec3(0.333)) * 0.03;
		#else
		float boulders = dn(rp * 21.0) * 0.6 + dn(rp * 47.0) * 0.4;
		c *= (0.62 + 0.62 * boulders) * (0.8 + 0.35 * patches);
		gDamBump += boulders * 0.02;
		#endif
		// Haul-road and lift traces across the face, and dust-pale rock where trucks tipped it.
		c *= 1.0 - 0.13 * ruled(down + 0.02 * dn(vec2(along * 3.0, 1.0)), 0.17, 0.09) * (1.0 - lake);
		c *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.1, above)) * (1.0 - lake);
		gRough = 0.95;
	} else if (vMat < 2.5) {
		// Earthfill's downstream shell: rock and soil dressed with grass that follows the season,
		// thicker low down and along the berms, rilled by rain, with stone drains at the groins.
		vec2 ep = vec2(along, down);
		float big = dn(ep * 1.7) * 0.4 + dn(ep * 4.6) * 0.3 + dn(ep * 13.0) * 0.2 + dn(ep * 31.0) * 0.1;
		float grain = dn(ep * 38.0);
		vec3 soil = mix(vec3(dot(c, vec3(0.34))) * vec3(1.03, 1.0, 0.94), c, 0.35) * (0.8 + 0.4 * grain);
		vec3 turf = mix(vec3(0.115, 0.135, 0.062), vec3(0.285, 0.245, 0.155), uGrass) * (0.7 + 0.6 * grain);
		// Bleached in one place, browner or still green in another.
		turf *= mix(vec3(0.72, 0.78, 0.74), vec3(1.12, 1.06, 1.0), dn(ep * 2.7 + 9.0));
		#ifdef PHOTO
		vec3 stone = detailOf(u_rockfill, ep * 2.6) * 0.6 + detailOf(u_rockfill, ep * 0.9 + 0.4) * 0.4;
		vec3 lawn = detailOf(u_slope, ep * 1.1);
		soil *= mix(vec3(1.0), stone, 0.75 * uTex);
		turf *= mix(vec3(1.0), clamp(vec3(dot(lawn, vec3(0.333))), 0.5, 1.7), 0.7 * uTex);
		gPhotoN = (texture2D(u_rockfillN, ep * 2.6).xyz * 2.0 - 1.0) * uTex * 0.7;
		#endif
		float rill = smoothstep(0.66, 0.9, dn(vec2(along * 26.0, down * 1.4)));
		// Placed in level lifts: the shell shows faint bands across the whole face.
		soil *= 0.88 + 0.2 * dn(vec2(along * 0.6, down * 24.0));
		float cover = smoothstep(0.44, 0.62, big + 0.1 * smoothstep(0.2, 1.0, down) - 0.12 * rill);
		c = mix(soil * (1.0 - 0.22 * rill), turf, cover * 0.72);
		float groin = (1.0 - smoothstep(0.02, 0.07, above)) * 0.7;
		c = mix(c, vec3(0.34, 0.32, 0.29) * (0.6 + 0.7 * dn(ep * 60.0)), groin * 0.85);
		gDamBump += grain * 0.006 - rill * 0.01;
	} else if (vMat < 3.5) {
		// Asphalt with a worn, paler wheel path, or a graded gravel road where it is light.
		float gr = dn(vDamW.xz * 90.0) * 0.5 + dn(vDamW.xz * 23.0) * 0.5;
		c *= 0.82 + 0.34 * gr;
	} else if (vMat < 4.5) {
		// Painted steel and roofing: faint runs of rust and sun fade.
		float w = dn(vec2(along * 30.0, down * 6.0));
		c = mix(c, c * vec3(0.8, 0.62, 0.5), smoothstep(0.6, 0.95, w) * 0.5) * (0.9 + 0.2 * dn(vDamW.xz * 9.0));
		gRough = 0.55;
	} else if (vMat < 5.5) {
		// Glass in steel frames: panes a hand wide, a few lit at night.
		vec2 pane = vec2(0.022, 0.026);
		float frame = max(ruled(along, pane.x, 0.09), ruled(down, pane.y, 0.09));
		c = mix(c * (0.7 + 0.7 * dh(floor(vec2(along, down) / pane))), vec3(0.3, 0.3, 0.29), frame);
		gRough = 0.25;
	}
	if (lake > 0.5 && vMat < 2.5) {
		// The lake face: dark and slimed at the water, then bleached bands up to the full-lake line.
		float full = smoothstep(-0.02, 0.05, down - 0.12);
		float damp = 1.0 - smoothstep(0.01, 0.07 + 0.05 * dn(vec2(along * 9.0, 3.0)), vOver);
		float rings = 0.94 + 0.1 * dn(vec2(along * 0.7, down * 42.0));
		// Above that line the face has only weathered; along it runs a thin dark scum mark.
		c = mix(c * 0.8, mix(c, vec3(0.74, 0.71, 0.63), 0.72) * rings, full);
		c *= 1.0 - 0.35 * full * (1.0 - smoothstep(0.02, 0.07, down - 0.12));
		c *= mix(vec3(1.0), vec3(0.42, 0.42, 0.38), damp);
	}
	diffuseColor.rgb = c;
}`;

export function damMaterial(THREE, photo, { quality, night }) {
	const uniforms = { uLevels: { value: null }, uGrass: { value: 0.5 }, uNight: night, ...photo };
	const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.02, side: THREE.DoubleSide });
	if (quality === "high") mat.defines = { ...mat.defines, PHOTO: "" };
	mat.onBeforeCompile = (sh) => {
		Object.assign(sh.uniforms, uniforms);
		sh.vertexShader = sh.vertexShader
			.replace("#include <common>", VERT_HEAD)
			.replace("#include <begin_vertex>", `#include <begin_vertex>
	float level = texture2D(uLevels, vec2((aDam + 0.5) / 64.0, 0.5)).r;
	// Booms and buoys ride on the water.
	if (aMat > 5.5 && aMat < 6.5) transformed.y += level;
	vOver = (transformed.y - level) * CLOSE_V;
	vDamW = (modelMatrix * vec4(transformed, 1.0)).xyz;
	vDamN = normal;
	vMat = aMat;
	vInfo = aInfo;`.replace("CLOSE_V", "0.42"));
		sh.fragmentShader = sh.fragmentShader
			.replace("#include <common>", FRAG_HEAD)
			.replace("#include <color_fragment>", FRAG_COLOR)
			.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n	roughnessFactor = gRough;")
			.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
	if (vMat > 4.5 && vMat < 5.5) totalEmissiveRadiance += uNight * vec3(1.0, 0.68, 0.32) * (0.35 + 0.65 * step(0.35, dh(floor(vInfo.xy / vec2(0.11, 0.06)) + 5.0))) * 2.4;
	// Lamplight on the crest and the top of the face.
	if (vMat < 0.5) totalEmissiveRadiance += uNight * diffuseColor.rgb * vec3(1.0, 0.7, 0.38) * exp(-max(vInfo.y, 0.0) * 11.0) * 0.5;`)
			.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
	{
		vec3 dpx = dFdx(-vViewPosition);
		vec3 dpy = dFdy(-vViewPosition);
		vec3 r1 = cross(dpy, normal);
		vec3 r2 = cross(normal, dpx);
		float det = dot(dpx, r1);
		// The photo normal is laid in the face's own frame: along the wall and down it.
		if (dot(gPhotoN, gPhotoN) > 0.01) {
			vec2 ax = vec2(dFdx(vInfo.x), dFdy(vInfo.x));
			vec2 ay = vec2(dFdx(vInfo.y), dFdy(vInfo.y));
			vec3 T = normalize(dpx * ay.y - dpy * ay.x + vec3(1e-6)) * sign(ax.x * ay.y - ax.y * ay.x + 1e-9);
			vec3 Bt = normalize(cross(normal, T));
			normal = normalize(normal + (T * gPhotoN.x + Bt * gPhotoN.y) * 0.75);
		}
		if (abs(det) > 1e-9) {
			vec3 grad = sign(det) * (dFdx(gDamBump) * r1 + dFdy(gDamBump) * r2);
			vec3 n2 = normalize(abs(det) * normal - grad);
			normal = normalize(mix(normal, n2, 0.7));
		}
	}`);
	};
	mat.customProgramCacheKey = () => `dams-${quality}`;
	return { mat, uniforms };
}
