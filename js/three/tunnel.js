// The Angeles Tunnel: State Water Project water runs underground from Pyramid Lake to Castaic Lake, 7.2 miles
// (Federal Register 2020-02809). mainRivers.js draws its line, dashed, because no water shows on the ground. Here:
// the works where it comes out at Castaic's north end, and its name.
export function createTunnel(THREE, container, line, vScale) {
	const group = new THREE.Group();
	group.name = "tunnel";
	const [ x, y, z ] = line[line.length - 1];
	const [ px, , pz ] = line[line.length - 3];
	const l = Math.hypot(x - px, z - pz) || 1;
	const [ dx, dz ] = [ (x - px) / l, (z - pz) / l ];
	const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9 });
	const box = (w, h, d, along, up, c) => {
		const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(c));
		m.position.set(along, up, 0);
		m.castShadow = m.receiveShadow = true;
		group.add(m);
	};
	// The power plant's hall, the dark mouths below it and the apron into the lake.
	box(0.45, 0.55, 1.2, -0.35, 0.27, 0x9a958a);
	box(0.52, 0.07, 1.3, -0.35, 0.58, 0x6f6d69);
	for (const k of [ -0.36, 0, 0.36 ]) {
		const m = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.3, 0.26), mat(0x20262b));
		m.position.set(-0.1, 0.16, k);
		group.add(m);
	}
	box(0.8, 0.5, 1.2, 0.3, -0.2, 0x8b867c);
	group.position.set(x, y, z);
	group.rotation.y = Math.atan2(-dz, dx);

	const el = document.createElement("div");
	el.className = "tunnel-tag no-room";
	el.setAttribute("aria-hidden", "true");
	el.innerHTML = "<span>Angeles Tunnel (underground)</span>";
	container.appendChild(el);
	const text = el.firstChild;
	const mem = {};
	const mid = line[Math.round(line.length * 0.5)];
	const v = new THREE.Vector3();
	return {
		group, el,
		at: { mid, end: line[line.length - 1] },
		// The name's box for the label layer (labels.js), or null when it is too far off or off the screen.
		tag(camera, bounds, hidden) {
			v.set(mid[0], mid[1] * vScale(), mid[2]);
			const far = camera.position.distanceTo(v);
			v.project(camera);
			const sx = (v.x + 1) / 2 * container.clientWidth;
			const sy = (1 - v.y) / 2 * container.clientHeight;
			const on = !hidden && far < 150 && v.z < 1 && sx > bounds[0] && sx < bounds[1] && sy > bounds[2] && sy < bounds[3];
			el.style.display = on ? "" : "none";
			if (!on) return null;
			el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
			return { x: sx, y: sy, w: text.offsetWidth, h: text.offsetHeight, gap: 10, worth: 6, strong: false, mem, put(box) {
				el.classList.toggle("no-room", !box);
				if (!box) return;
				text.style.left = `${(box[0] - sx).toFixed(1)}px`;
				text.style.top = `${(box[1] - sy).toFixed(1)}px`;
			} };
		},
	};
}
