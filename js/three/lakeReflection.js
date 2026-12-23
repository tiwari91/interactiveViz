// What a lake mirrors: the hills and the dam round the lake in view, drawn upside down into a small
// texture that the water then ripples (High quality only). It is drawn again only when something it
// shows has changed, and every other frame while the camera moves.
const LAYER = 3;
const NEAR = [ 45, 80 ]; // the picture fades to plain sky between these distances to the lake

export function createReflection(THREE, renderer, scene, uniforms, { objects, lights, width = 640, height = 400 }) {
	const target = new THREE.WebGLRenderTarget(width, height, {
		type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
	});
	for (const o of [ ...objects, ...lights ]) o.layers.enable(LAYER);
	const cam = new THREE.PerspectiveCamera();
	cam.layers.set(LAYER);
	cam.matrixAutoUpdate = false;
	cam.matrixWorldAutoUpdate = false;
	const mirror = new THREE.Matrix4();
	const flip = new THREE.Matrix4().makeScale(1, -1, 1);
	const plane = new THREE.Plane();
	const clip = new THREE.Vector4();
	const q = new THREE.Vector4();
	const clearC = new THREE.Color();
	uniforms.uRefl.value = target.texture;
	let key = "";
	let skip = false;

	// planeY: the water's height in the world as drawn; lake: its row in the lakes' mesh.
	function draw(camera, planeY) {
		// The camera, mirrored in the water (and its picture flipped back, so faces keep their winding).
		mirror.makeTranslation(0, 2 * planeY, 0).multiply(flip);
		cam.matrixWorld.multiplyMatrices(mirror, camera.matrixWorld).multiply(flip);
		cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
		cam.projectionMatrix.copy(camera.projectionMatrix);
		cam.near = camera.near;
		cam.far = camera.far;
		uniforms.uReflMat.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
			.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
		// Cut off everything under the water with a slanted near plane (Lengyel's method).
		plane.setComponents(0, 1, 0, -planeY + 0.005).applyMatrix4(cam.matrixWorldInverse);
		clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
		const p = cam.projectionMatrix.elements;
		q.set((Math.sign(clip.x) + p[8]) / p[0], (Math.sign(clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
		clip.multiplyScalar(2 / clip.dot(q));
		p[2] = clip.x;
		p[6] = clip.y;
		p[10] = clip.z + 1;
		p[14] = clip.w;
		cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

		const old = { tone: renderer.toneMapping, shadow: renderer.shadowMap.autoUpdate, alpha: renderer.getClearAlpha() };
		renderer.getClearColor(clearC);
		renderer.toneMapping = THREE.NoToneMapping;
		renderer.shadowMap.autoUpdate = false;
		renderer.setClearColor(0x000000, 0);
		renderer.setRenderTarget(target);
		renderer.clear();
		renderer.render(scene, cam);
		renderer.setRenderTarget(null);
		renderer.setClearColor(clearC, old.alpha);
		renderer.toneMapping = old.tone;
		renderer.shadowMap.autoUpdate = old.shadow;
	}

	return {
		target,
		// Call before each frame is drawn. lake: { row, y (world height of its water), dist } or null;
		// state: anything whose change changes the picture (month, time of day).
		update(camera, lake, state) {
			const on = lake ? 1 - THREE.MathUtils.smoothstep(lake.dist, ...NEAR) : 0;
			// The first frame draws it whatever is in view, so its shaders are ready before any fly-in.
			const first = key === "";
			uniforms.uReflOn.value = on;
			uniforms.uReflLake.value = lake ? lake.row : -1;
			if (!on && !first) return;
			const e = camera.matrixWorld.elements;
			const now = [ lake?.row, lake?.y.toFixed(3), state, ...[ 0, 1, 2, 8, 9, 10, 12, 13, 14 ].map((i) => e[i].toFixed(4)) ].join();
			if (now === key && !first) return;
			const newLake = key.split(",")[0] !== String(lake?.row);
			skip = !skip && !newLake;
			if (skip && !first) return;
			key = now;
			draw(camera, lake ? lake.y : 0);
		},
		dispose: () => target.dispose(),
	};
}
