// Renderer, camera, orbit controls and lights for the 3D view.
import { poseToPosition } from "./camera.js";

const FOV = 36;
// Distance the lake-name ranges in labels.js were chosen for (the wide state view).
export const LABEL_DIST = 1180;
// The state view. A portrait stage keeps a fixed pose; a wide one turns the state a little, so its long
// axis uses the width, and comes as close as the free area allows (see fitPose).
const PORTRAIT = { target: [ -20, 0, 20 ], dist: 1700, polar: 0.78, az: 0.6 };
const WIDE = { polar: 0.8, az: -0.42 };
const wideAngles = (free) => {
	// A short, very wide area (a laptop's stage): turn and tilt further, or the state would be tiny.
	const extra = Math.min(1, Math.max(0, (free[2] - free[0]) / Math.max(1, free[3] - free[1]) - 2.3) / 0.8);
	return { polar: WIDE.polar + 0.08 * extra, az: WIDE.az - 0.2 * extra };
};

// The state view for a stage of w x h pixels. pts: the state's outline on the ground, [x, y, z] each;
// free: [x0, y0, x1, y1], the part of the stage no button covers.
export function homePose(THREE, w, h, pts, free) {
	return w < h ? PORTRAIT : fitPose(THREE, w, h, pts, free, wideAngles(free));
}

// The closest pose, at a given polar angle and azimuth, that shows every point inside the free area,
// centred in it. Each round scales the distance and slides the target by what is still off.
export function fitPose(THREE, w, h, pts, free, { polar, az }) {
	const cam = new THREE.PerspectiveCamera(FOV, w / h, 1, 12000);
	const v = new THREE.Vector3();
	const pose = { target: [ 0, 0, 0 ], dist: LABEL_DIST, polar, az };
	const [ fw, fh ] = [ free[2] - free[0], free[3] - free[1] ];
	for (let n = 0; n < 24; n++) {
		cam.position.copy(poseToPosition(THREE, pose));
		cam.lookAt(...pose.target);
		cam.updateMatrixWorld();
		let [ x0, y0, x1, y1 ] = [ Infinity, Infinity, -Infinity, -Infinity ];
		for (const p of pts) {
			v.set(...p).project(cam);
			const x = (v.x + 1) / 2 * w;
			const y = (1 - v.y) / 2 * h;
			x0 = Math.min(x0, x);
			x1 = Math.max(x1, x);
			y0 = Math.min(y0, y);
			y1 = Math.max(y1, y);
		}
		const units = 2 * pose.dist * Math.tan(FOV * Math.PI / 360) / h; // world units per pixel at the target
		const dx = ((x0 + x1) - (free[0] + free[2])) / 2 * units;
		const dy = ((y0 + y1) - (free[1] + free[3])) / 2 * units / Math.cos(polar);
		pose.target[0] += dx * Math.cos(az) + dy * Math.sin(az);
		pose.target[2] += -dx * Math.sin(az) + dy * Math.cos(az);
		pose.dist *= Math.max((x1 - x0) / fw, (y1 - y0) / fh);
	}
	return pose;
}

// Compare split on a wide stage: California's long axis runs across the screen (seen from
// the Pacific, Sierra behind), so both halves hold reservoirs instead of the right half
// being mostly Nevada and desert.
export function comparePose(aspect) {
	// Portrait: the split runs across the screen, so north goes straight up and the line falls
	// near the middle of the state (Sierra reservoirs above, the south below).
	if (aspect < 1) return { target: [ -40, 0, 10 ], dist: 1500 * Math.min(1.3, Math.max(1, 0.6 / aspect)), polar: 0.5, az: 0 };
	if (aspect < 1.2) return null;
	return { target: [ -60, 0, -20 ], dist: 950 * Math.min(1.5, Math.max(1, 2 / aspect)), polar: 0.7, az: -1.02 };
}

// Closest orbit distance (world units, about a kilometre each) near a reservoir, and elsewhere.
export const STREET_DIST = 0.3;
export const MIN_DIST = 7;

export function createScene(THREE, container, quality) {
	THREE.ColorManagement.legacyMode = false;
	const high = quality === "high";
	const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, high ? 2 : 1.25));
	renderer.outputEncoding = THREE.sRGBEncoding;
	// Filmic tone mapping: bright sky and sun glints roll off instead of clipping to white.
	renderer.toneMapping = THREE.ACESFilmicToneMapping;
	renderer.toneMappingExposure = 0.9;
	renderer.shadowMap.enabled = high;
	renderer.shadowMap.type = THREE.PCFSoftShadowMap;
	container.appendChild(renderer.domElement);
	renderer.domElement.setAttribute("aria-label", "3D terrain of California with reservoirs, dams and rivers");
	renderer.domElement.setAttribute("role", "img");

	const scene = new THREE.Scene();
	scene.fog = new THREE.Fog(0xd3e2ee, 900, 3000);
	const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 12000);

	const controls = new THREE.OrbitControls(camera, renderer.domElement);
	controls.enableDamping = true;
	controls.dampingFactor = 0.08;
	// Street level: a few hundred metres from the target, close enough to see boat ramps and
	// pump houses at the shore. view3d allows this only near a reservoir (MIN_DIST elsewhere,
	// where the terrain is too coarse to look at that close); the near plane follows the
	// distance (see view3d) so close views keep their depth precision.
	controls.minDistance = STREET_DIST;
	controls.maxDistance = 2600;
	controls.maxPolarAngle = Math.PI * 0.42;
	controls.screenSpacePanning = false;
	controls.zoomSpeed = 0.9;

	const hemi = new THREE.HemisphereLight(0xffffff, 0x7d725c, 0.6);
	scene.add(hemi);
	const sun = new THREE.DirectionalLight(0xfff3df, 1.2);
	sun.castShadow = high;
	sun.shadow.mapSize.set(2048, 2048);
	sun.shadow.bias = -0.0006;
	sun.shadow.normalBias = 0.6;
	sun.userData.dir = new THREE.Vector3(-0.4, 0.8, 0.45).normalize();
	scene.add(sun, sun.target);

	let shadowSize = 0;
	// Keep the sun's shadow frustum around what the camera is looking at.
	function updateSun() {
		const t = controls.target;
		const dist = camera.position.distanceTo(t);
		sun.target.position.copy(t);
		sun.position.copy(t).addScaledVector(sun.userData.dir, 900);
		if (!high) return;
		// Close in, a tighter frustum keeps shadow texels small; the normal bias (world units)
		// shrinks with it so it stays the same number of texels.
		const size = Math.min(700, Math.max(8, dist * 0.75));
		if (Math.abs(size - shadowSize) / size > 0.08) {
			shadowSize = size;
			sun.shadow.normalBias = 0.6 * Math.min(1, size / 40);
			Object.assign(sun.shadow.camera, { left: -size, right: size, top: size, bottom: -size, near: 100, far: 1900 });
			sun.shadow.camera.updateProjectionMatrix();
		}
	}

	function resize() {
		const w = container.clientWidth;
		const h = container.clientHeight;
		if (!w || !h) return false;
		renderer.setSize(w, h, false);
		camera.aspect = w / h;
		camera.updateProjectionMatrix();
		return true;
	}

	// Image-based lighting from the sky dome itself: the sky's colour, the bright sun side and
	// the darker ground below light every standard material (terrain, dams, trees).
	const pmrem = new THREE.PMREMGenerator(renderer);
	const envScene = new THREE.Scene();
	let envRT = null;
	function updateEnv(skyMesh, intensity = 0.5) {
		if (!envScene.children.length) envScene.add(new THREE.Mesh(skyMesh.geometry, skyMesh.material));
		const next = pmrem.fromScene(envScene, 0.02, 1, 10000);
		envRT?.dispose();
		envRT = next;
		scene.environment = envRT.texture;
		scene.traverse((o) => {
			const mats = o.material ? (Array.isArray(o.material) ? o.material : [ o.material ]) : [];
			for (const m of mats) if (m.isMeshStandardMaterial) m.envMapIntensity = intensity;
		});
	}
	function disposeEnv() {
		envRT?.dispose();
		pmrem.dispose();
	}

	return { renderer, scene, camera, controls, hemi, sun, resize, updateSun, updateEnv, disposeEnv };
}
