// Leaves for the trees seen close up (High quality): small cards that each carry a spray of leaves, a
// drooping bough or a tuft of grass, cut out by their alpha, set round a trunk. The picture is drawn
// here, one shade of grey, and each tree's own colour tints it.
import { hash2 } from "./world.js";

// Where each picture sits on the sheet: [u0, v0, u1, v1]. The trunk uses a plain white corner.
const LEAF = [ 0.02, 0.52, 0.48, 0.98 ];
const BOUGH = [ 0.52, 0.52, 0.98, 0.98 ];
const GRASS = [ 0.02, 0.02, 0.48, 0.48 ];
const PLAIN = [ 0.8, 0.2, 0.82, 0.22 ];

export function foliageTexture(THREE, aniso = 4) {
	const S = 512;
	const c = document.createElement("canvas");
	c.width = c.height = S;
	const g = c.getContext("2d", { willReadFrequently: true });
	const h = S / 2;
	const rnd = (k, m) => hash2(k * 3 + 1, m * 7 + 2);
	const grey = (v) => `rgb(${v},${v},${v})`;
	// Top left: a round spray of leaves, thick in the middle and ragged at the edge.
	for (let k = 0; k < 420; k++) {
		const a = rnd(k, 1) * 6.283;
		const r = Math.pow(rnd(k, 2), 0.6) * (0.72 + 0.28 * Math.sin(a * 5 + 1) * Math.sin(a * 3)) * h * 0.46;
		g.save();
		g.translate(h / 2 + Math.cos(a) * r, h / 2 + Math.sin(a) * r);
		g.rotate(rnd(k, 3) * 6.283);
		g.fillStyle = grey(Math.round(120 + 135 * rnd(k, 4)));
		g.beginPath();
		g.ellipse(0, 0, 9 + 5 * rnd(k, 5), 4 + 2.5 * rnd(k, 6), 0, 0, 6.283);
		g.fill();
		g.restore();
	}
	// Top right: a conifer bough from its root at the left, side shoots of needles sloping forward.
	g.lineCap = "round";
	for (let k = 0; k < 46; k++) {
		const t = k / 46;
		const x = h + h * (0.03 + 0.92 * t);
		const y = h * 0.5 + Math.sin(t * 2) * 5;
		const len = h * 0.44 * Math.pow(1 - t, 0.7) * (0.65 + 0.35 * rnd(k, 11)) * Math.min(1, 0.35 + t * 5);
		for (const s of [ -1, 1 ]) {
			for (let n = 0; n < 9; n++) {
				const q = n / 9;
				const bx = x + len * q * 0.75;
				const by = y + s * len * q * 0.9;
				g.strokeStyle = grey(Math.round(100 + 120 * rnd(k * 9 + n, 12) + 30 * q));
				g.lineWidth = 3.2;
				g.beginPath();
				g.moveTo(bx, by);
				g.lineTo(Math.min(S - 4, bx + 13), by + s * (3 + 9 * rnd(k * 9 + n, 13)));
				g.moveTo(bx, by);
				g.lineTo(Math.min(S - 4, bx + 11), by - s * 6 * rnd(k * 9 + n, 14));
				g.stroke();
			}
		}
	}
	// Bottom left: a tuft of grass or sedge.
	for (let k = 0; k < 90; k++) {
		const x0 = h * (0.3 + 0.4 * rnd(k, 21));
		const lean = (rnd(k, 22) - 0.5) * h * 0.75;
		const tall = h * (0.45 + 0.48 * rnd(k, 23));
		g.strokeStyle = grey(Math.round(110 + 145 * rnd(k, 24)));
		g.lineWidth = 2.2 + 2 * rnd(k, 25);
		g.beginPath();
		g.moveTo(x0, S - 6);
		g.quadraticCurveTo(x0 + lean * 0.2, S - 6 - tall * 0.7, Math.max(6, Math.min(h - 6, x0 + lean)), S - 6 - tall);
		g.stroke();
	}
	g.fillStyle = "#fff";
	g.fillRect(h * 1.4, h * 1.4, h * 0.6, h * 0.6);
	// See-through texels take a leaf grey, not black, so distant leaves get no dark rim.
	const img = g.getImageData(0, 0, S, S);
	const d = img.data;
	const out = new Uint8Array(S * S * 4);
	for (let y = 0; y < S; y++) {
		for (let x = 0; x < S; x++) {
			const i = (y * S + x) * 4;
			const o = ((S - 1 - y) * S + x) * 4;
			const v = d[i + 3] > 20 ? d[i] : 165;
			out[o] = out[o + 1] = out[o + 2] = v;
			out[o + 3] = d[i + 3];
		}
	}
	const tex = new THREE.DataTexture(out, S, S, THREE.RGBAFormat);
	tex.magFilter = THREE.LinearFilter;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.generateMipmaps = true;
	tex.anisotropy = aniso;
	tex.needsUpdate = true;
	return tex;
}

// Collects triangles with a position, normal, colour and place on the sheet.
function builder() {
	const [ pos, nrm, col, uvs ] = [ [], [], [], [] ];
	const quad = (corners, uv, normalAt, shadeAt) => {
		const [ u0, v0, u1, v1 ] = uv;
		const st = [ [ u0, v0 ], [ u1, v0 ], [ u1, v1 ], [ u0, v1 ] ];
		for (const k of [ 0, 1, 2, 0, 2, 3 ]) {
			const p = corners[k];
			pos.push(...p);
			nrm.push(...normalAt(p));
			const s = shadeAt(p);
			col.push(...(Array.isArray(s) ? s : [ s, s, s ]));
			uvs.push(...st[k]);
		}
	};
	const trunk = (r0, r1, y1, rgb, lean = [ 0, 0 ]) => {
		const N = 5;
		for (let k = 0; k < N; k++) {
			const at = (n, r, y) => {
				const a = n / N * 6.2832;
				return [ Math.cos(a) * r + lean[0] * y, y, Math.sin(a) * r + lean[1] * y ];
			};
			quad([ at(k, r0, 0), at(k + 1, r0, 0), at(k + 1, r1, y1), at(k, r1, y1) ], PLAIN, (p) => {
				const l = Math.hypot(p[0], p[2]) || 1;
				return [ p[0] / l, 0.2, p[2] / l ];
			}, () => rgb);
		}
	};
	const geometry = (THREE) => {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
		g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
		g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
		return g;
	};
	return { quad, trunk, geometry };
}

// A leafy crown: lobes ([x, y, z, radius] each) of crossing leaf cards. crown is the colour the cards
// carry (linear r, g, b); normals point out from the crown's middle, so it is lit as one round mass.
export function leafyTree(THREE, { lobes, squash = 0.85, trunk, crown, seed = 1, cards = 3 }) {
	const B = builder();
	for (const t of trunk) B.trunk(...t);
	const mid = lobes.reduce((a, l) => [ a[0] + l[0] / lobes.length, a[1] + l[1] / lobes.length, a[2] + l[2] / lobes.length ], [ 0, 0, 0 ]);
	const low = Math.min(...lobes.map((l) => l[1] - l[3]));
	const high = Math.max(...lobes.map((l) => l[1] + l[3]));
	lobes.forEach(([ x, y, z, r ], li) => {
		for (let k = 0; k < cards; k++) {
			const a = (k / cards + hash2(li + seed * 31, k) * 0.25) * Math.PI;
			const tilt = k === cards - 1 ? 1.25 : (hash2(li + seed * 31, k + 9) - 0.5) * 0.9;
			const w = [ Math.cos(a), 0, Math.sin(a) ];
			const up = [ -Math.sin(a) * Math.sin(tilt), Math.cos(tilt), Math.cos(a) * Math.sin(tilt) ];
			const R = r * 1.32;
			const at = (i, j) => [ x + (w[0] * i + up[0] * j) * R, y + (up[1] * j) * R * squash, z + (w[2] * i + up[2] * j) * R ];
			B.quad([ at(-1, -1), at(1, -1), at(1, 1), at(-1, 1) ], LEAF, (p) => {
				const d = [ p[0] - mid[0], (p[1] - mid[1]) * 0.8 + 0.18, p[2] - mid[2] ];
				const l = Math.hypot(...d) || 1;
				return d.map((v) => v / l);
			}, (p) => {
				// Darker low down and toward the middle of the crown.
				const t = Math.max(0, Math.min(1, (p[1] - low) / (high - low)));
				const outward = Math.min(1, Math.hypot(p[0] - mid[0], p[2] - mid[2]) / 0.45);
				const s = (0.5 + 0.75 * t) * (0.75 + 0.3 * outward) * 0.72;
				return crown.map((v) => v * s);
			});
		}
	});
	return B.geometry(THREE);
}

// A conifer: whorls of drooping boughs up a straight trunk, shorter toward the tip.
export function needleTree(THREE, { height = 1.62, crown, seed = 3, whorls = 10 }) {
	const B = builder();
	B.trunk(0.05, 0.012, height * 0.96, [ 0.07, 0.045, 0.03 ]);
	for (let w = 0; w < whorls; w++) {
		const t = w / (whorls - 1);
		const y = 0.26 + (height - 0.34) * t;
		const reach = 0.43 * Math.pow(1 - t, 0.8) + 0.05;
		const n = t > 0.7 ? 4 : 5;
		for (let k = 0; k < n; k++) {
			const a = (k / n) * 6.2832 + w * 1.13 + hash2(w + seed, k) * 0.5;
			const [ c, s ] = [ Math.cos(a), Math.sin(a) ];
			const long = reach * (0.8 + 0.4 * hash2(w + seed, k + 20));
			const droop = -0.32 * long + 0.1 * t;
			const wide = long * 0.72;
			// Every bough hangs over to one side or the other, so the tree is full from the side as well as from above.
			const roll = (k + w) % 2 ? 0.75 : -0.75;
			const at = (i, j) => [ c * long * i - s * wide * 0.75 * j, y + droop * i * i + roll * wide * j, s * long * i + c * wide * 0.75 * j ];
			B.quad([ at(0.02, -1), at(1, -1), at(1, 1), at(0.02, 1) ], BOUGH, (p) => {
				const l = Math.hypot(p[0], 0.35, p[2]);
				return [ p[0] / l, 0.35 / l, p[2] / l ];
			}, (p) => {
				const out = Math.min(1, Math.hypot(p[0], p[2]) / (reach + 0.02));
				return crown.map((v) => v * (0.45 + 0.75 * out) * (0.75 + 0.45 * t) * 0.95);
			});
		}
	}
	return B.geometry(THREE);
}

// A tuft of grass, sedge or rush: three crossing cards.
export function grassTuft(THREE) {
	const B = builder();
	for (let k = 0; k < 3; k++) {
		const a = k / 3 * Math.PI + 0.2;
		const [ c, s ] = [ Math.cos(a) * 0.5, Math.sin(a) * 0.5 ];
		B.quad([ [ -c, 0, -s ], [ c, 0, s ], [ c, 0.8, s ], [ -c, 0.8, -s ] ], GRASS, () => [ 0, 1, 0 ], (p) => 0.55 + 0.75 * p[1]);
	}
	return B.geometry(THREE);
}
