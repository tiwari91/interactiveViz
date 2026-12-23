// Textures every water surface shares, made in code (all tile, all mipmapped):
// - noise: R soft cloud noise, G foam lace, B fine grain, A streaks along u.
//   Lace is levelled so that "lace > 1 - c" covers a share c of the surface: a small c gives thin
//   broken threads, a large one a white sheet with dark holes in it, as real foam does.
// - waves: RG the slope of a wind-wave surface, B its height.
// Plus two CC0 photo textures of river gravel (see README).
import { hash2 } from "./world.js";

const GRAVEL = { pebbles: "assets/river/pebbles.jpg", gravel: "assets/river/gravel.jpg" };

function tiled(THREE, data, size, aniso) {
	const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = aniso;
	tex.needsUpdate = true;
	return tex;
}

// Smooth value noise with period p on both axes, sampled from a table of random numbers.
function valueNoise(p, seed) {
	const t = new Float32Array(p * p);
	for (let i = 0; i < p * p; i++) t[i] = hash2(i % p + seed * 31, Math.floor(i / p) + seed * 57);
	return (x, y) => {
		const xi = Math.floor(x);
		const yi = Math.floor(y);
		const fx = x - xi;
		const fy = y - yi;
		const sx = fx * fx * (3 - 2 * fx);
		const sy = fy * fy * (3 - 2 * fy);
		const x0 = xi % p;
		const x1 = (xi + 1) % p;
		const y0 = (yi % p) * p;
		const y1 = ((yi + 1) % p) * p;
		const a = t[y0 + x0] + (t[y0 + x1] - t[y0 + x0]) * sx;
		const b = t[y1 + x0] + (t[y1 + x1] - t[y1 + x0]) * sx;
		return a + (b - a) * sy;
	};
}

// Distance to the nearest edge between cells (0 on the edge), tiled with p cells a side.
function cells(p, seed) {
	const px = new Float32Array(p * p);
	const py = new Float32Array(p * p);
	for (let i = 0; i < p * p; i++) {
		px[i] = hash2(i + seed * 101, 3);
		py[i] = hash2(i + seed * 101, 7);
	}
	return (x, y) => {
		const xi = Math.floor(x);
		const yi = Math.floor(y);
		let d1 = 9;
		let d2 = 9;
		for (let j = -1; j <= 1; j++) {
			for (let i = -1; i <= 1; i++) {
				const k = ((yi + j + p) % p) * p + (xi + i + p) % p;
				const dx = xi + i + px[k] - x;
				const dy = yi + j + py[k] - y;
				const d = dx * dx + dy * dy;
				if (d < d1) {
					d2 = d1;
					d1 = d;
				} else if (d < d2) d2 = d;
			}
		}
		return Math.sqrt(d2) - Math.sqrt(d1);
	};
}

function noiseTexture(THREE, size, aniso) {
	const n = size * size;
	const data = new Uint8Array(n * 4);
	const soft = [ 4, 8, 16, 32, 64 ].map((p, k) => valueNoise(p, k + 1));
	const fine = [ 48, 96 ].map((p, k) => valueNoise(p, k + 11));
	const c1 = cells(9, 1);
	const c2 = cells(23, 2);
	const streakA = valueNoise(64, 21);
	const streakB = valueNoise(128, 23);
	const lace = new Float32Array(n);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const u = x / size;
			const v = y / size;
			const i = y * size + x;
			let f = 0;
			for (let k = 0, amp = 0.5; k < 5; k++, amp *= 0.55) f += soft[k](u * (4 << k), v * (4 << k)) * amp;
			f /= 1.08;
			// The lace's cells are pushed about by the soft noise, so no cell looks like a polygon.
			const wx = (soft[2](u * 16, v * 16) - 0.5) * 0.06 + (soft[3](u * 32, v * 32) - 0.5) * 0.025;
			const wy = (soft[2](v * 16, u * 16) - 0.5) * 0.06 + (soft[3](v * 32, u * 32) - 0.5) * 0.025;
			const a = c1((u + wx + 1) * 9, (v + wy + 1) * 9);
			const b = c2((u + wx + 1) * 23, (v + wy + 1) * 23);
			const g = fine[0](u * 48, v * 48) * 0.6 + fine[1](u * 96, v * 96) * 0.4;
			lace[i] = (1 - Math.min(1, a * 1.5)) * 0.5 + (1 - Math.min(1, b * 1.3)) * 0.34 + g * 0.2 + f * 0.5;
			data[i * 4] = Math.max(0, Math.min(255, (f - 0.5) * 360 + 128));
			data[i * 4 + 2] = g * 255;
			// Streaks: long along u, thin across it.
			const w = (soft[1](u * 8, v * 8) - 0.5) * 0.03;
			const s = streakAt(streakA, u, v + w, 4, 64) * 0.6 + streakAt(streakB, u, v + w, 8, 128) * 0.4;
			data[i * 4 + 3] = Math.max(0, Math.min(255, (s - 0.5) * 380 + 128));
		}
	}
	// Level the lace: its value becomes its rank.
	const bins = new Uint32Array(4096);
	for (let i = 0; i < n; i++) bins[Math.min(4095, Math.floor(lace[i] / 1.6 * 4096))]++;
	const rank = new Float32Array(4096);
	for (let k = 0, sum = 0; k < 4096; k++) {
		sum += bins[k];
		rank[k] = sum / n;
	}
	for (let i = 0; i < n; i++) data[i * 4 + 1] = rank[Math.min(4095, Math.floor(lace[i] / 1.6 * 4096))] * 255;
	return tiled(THREE, data, size, aniso);
}
// Value noise stretched along u: nu cells along it, nv across, still tiling.
function streakAt(noise, u, v, nu, nv) {
	const x = u * nu;
	const xi = Math.floor(x);
	const t = x - xi;
	const s = t * t * (3 - 2 * t);
	const row = (((v % 1) + 1) % 1) * nv;
	const a = noise(xi % nu * 5 + 0.0, row);
	const b = noise((xi + 1) % nu * 5 + 0.0, row);
	return a + (b - a) * s;
}

// Wind waves: a few dozen sine waves with whole numbers of crests across the tile, longer ones
// higher, mostly running one way.
function waveTexture(THREE, size, aniso) {
	const W = [];
	for (let k = 0; k < 44; k++) {
		const len = 2 + Math.pow(hash2(k, 71), 1.6) * 26;
		const dir = (hash2(k, 72) - 0.5) * 2.5 + 0.6;
		const fx = Math.round(Math.cos(dir) * len);
		const fy = Math.round(Math.sin(dir) * len);
		const f = Math.hypot(fx, fy);
		if (f) W.push([ fx * 2 * Math.PI, fy * 2 * Math.PI, hash2(k, 73) * 6.283, Math.pow(f, -1.15) ]);
	}
	const n = size * size;
	const h = new Float32Array(n);
	const gx = new Float32Array(n);
	const gy = new Float32Array(n);
	let gm = 0;
	let hm = 0;
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const i = y * size + x;
			for (const [ kx, ky, ph, amp ] of W) {
				const a = kx * x / size + ky * y / size + ph;
				const s = Math.sin(a);
				const c = Math.cos(a);
				h[i] += (s + 0.25 * s * s) * amp;
				gx[i] += c * (1 + 0.5 * s) * amp * kx;
				gy[i] += c * (1 + 0.5 * s) * amp * ky;
			}
			gm += gx[i] * gx[i] + gy[i] * gy[i];
			hm += h[i] * h[i];
		}
	}
	gm = Math.sqrt(gm / n);
	hm = Math.sqrt(hm / n);
	const data = new Uint8Array(n * 4);
	const b8 = (v) => Math.max(0, Math.min(255, Math.round(v * 127.5 + 127.5)));
	for (let i = 0; i < n; i++) {
		data[i * 4] = b8(gx[i] / gm / 3);
		data[i * 4 + 1] = b8(gy[i] / gm / 3);
		data[i * 4 + 2] = b8(h[i] / hm / 3);
		data[i * 4 + 3] = 255;
	}
	return tiled(THREE, data, size, aniso);
}

export function waterTextures(THREE, quality, aniso = 4) {
	const high = quality === "high";
	const loader = new THREE.TextureLoader();
	// Until a photo has loaded (or if it cannot be), its average colour stands in for it.
	const photo = (url, rgb) => {
		const uniform = { value: tiled(THREE, new Uint8Array([ ...rgb, 255 ]), 1, 1) };
		if (high) {
			loader.load(url, (tex) => {
				tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
				tex.anisotropy = aniso;
				tex.encoding = THREE.sRGBEncoding;
				uniform.value = tex;
			});
		}
		return uniform;
	};
	return {
		uNoise: { value: noiseTexture(THREE, high ? 512 : 256, high ? aniso : 1) },
		uWaves: { value: waveTexture(THREE, high ? 256 : 128, high ? aniso : 1) },
		uPebbles: photo(GRAVEL.pebbles, [ 60, 56, 50 ]),
		uGravel: photo(GRAVEL.gravel, [ 48, 43, 35 ]),
	};
}
