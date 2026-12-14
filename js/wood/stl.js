// On-demand binary STL generator for California Drought Impact (any month on the timeline).
// Produces a watertight 196 x 64 x 76 mm desktop sculpture of the 10 largest reservoirs:
//   - Base plate: 196 x 64 x 4 mm
//   - Back reference wall: 196 x 4 x 72 mm with embossed 25 / 50 / 75 / 100% scale ribs
//   - Ten round columns: height = % full (60 mm = 100%), cross-sectional area ~ capacity
import { pctAt } from "../data.js";

const BASE_W = 196;
const BASE_D = 64;
const BASE_H = 4;
const WALL_D = 4;
const WALL_H = 72;
const MAX_COL_H = 60;
const SEGMENTS = 36;

function pushTri(tris, a, b, c) {
	const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
	const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
	let nx = uy * vz - uz * vy;
	let ny = uz * vx - ux * vz;
	let nz = ux * vy - uy * vx;
	const len = Math.hypot(nx, ny, nz) || 1;
	nx /= len; ny /= len; nz /= len;
	tris.push([ nx, ny, nz, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2] ]);
}

function addBox(tris, x0, y0, z0, x1, y1, z1) {
	const p = [
		[ x0, y0, z0 ], [ x1, y0, z0 ], [ x1, y1, z0 ], [ x0, y1, z0 ],
		[ x0, y0, z1 ], [ x1, y0, z1 ], [ x1, y1, z1 ], [ x0, y1, z1 ],
	];
	// Bottom (-Z), Top (+Z), Front (-Y), Back (+Y), Left (-X), Right (+X)
	const faces = [
		[ 0, 3, 2, 1 ], [ 4, 5, 6, 7 ],
		[ 0, 1, 5, 4 ], [ 2, 3, 7, 6 ],
		[ 0, 4, 7, 3 ], [ 1, 2, 6, 5 ],
	];
	for (const [ a, b, c, d ] of faces) {
		pushTri(tris, p[a], p[b], p[c]);
		pushTri(tris, p[a], p[c], p[d]);
	}
}

function addCylinder(tris, cx, cy, z0, z1, r, segs = SEGMENTS) {
	if (z1 <= z0 + 0.05 || r <= 0.1) return;
	const bot = [ cx, cy, z0 ];
	const top = [ cx, cy, z1 ];
	for (let k = 0; k < segs; k++) {
		const a0 = (k / segs) * Math.PI * 2;
		const a1 = ((k + 1) / segs) * Math.PI * 2;
		const b0 = [ cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z0 ];
		const b1 = [ cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z0 ];
		const t0 = [ b0[0], b0[1], z1 ];
		const t1 = [ b1[0], b1[1], z1 ];
		// Side wall
		pushTri(tris, b0, b1, t1);
		pushTri(tris, b0, t1, t0);
		// Caps
		pushTri(tris, top, t0, t1);
		pushTri(tris, bot, b1, b0);
	}
}

export function buildReservoirSTL(data, monthIndex, monthLabel) {
	const top10 = data.reservoirs
		.filter((r) => r.hasData && !r.floodControl)
		.sort((a, b) => b.capacity - a.capacity)
		.slice(0, 10);

	const tris = [];
	// Base plate
	addBox(tris, 0, 0, 0, BASE_W, BASE_D, BASE_H);
	// Back wall
	addBox(tris, 0, BASE_D - WALL_D, BASE_H, BASE_W, BASE_D, BASE_H + WALL_H);
	// Embossed 25%, 50%, 75%, 100% scale ribs on front face of back wall
	for (const frac of [ 0.25, 0.5, 0.75, 1.0 ]) {
		const z = BASE_H + frac * MAX_COL_H;
		const thick = frac === 1.0 ? 1.4 : 0.9;
		addBox(tris, 4, BASE_D - WALL_D - 1.2, z - thick / 2, BASE_W - 4, BASE_D - WALL_D, z + thick / 2);
	}

	// Ten reservoir columns: area ~ capacity, height = % full (capped at 115% for surcharge)
	const maxCap = Math.max(...top10.map((r) => r.capacity), 1);
	const maxR = 8.2;
	const minR = 3.6;
	const marginX = 15;
	const spanX = BASE_W - marginX * 2;
	const colY = 28;

	top10.forEach((r, idx) => {
		const pct = pctAt(r, monthIndex);
		const frac = pct === null ? 0.04 : Math.max(0.04, Math.min(1.15, pct));
		const radius = Math.max(minR, maxR * Math.sqrt(r.capacity / maxCap));
		const cx = marginX + (top10.length > 1 ? (idx / (top10.length - 1)) * spanX : spanX / 2);
		const h = Math.max(2, frac * MAX_COL_H);
		// Slight pedestal collar + main water column
		addCylinder(tris, cx, colY, BASE_H, BASE_H + 1.2, radius + 0.8, 28);
		addCylinder(tris, cx, colY, BASE_H, BASE_H + h, radius, SEGMENTS);
	});

	// Pack IEEE-754 little-endian binary STL (80-byte header + uint32 count + 50 bytes/triangle)
	const buf = new ArrayBuffer(84 + tris.length * 50);
	const view = new DataView(buf);
	const header = `California Drought Impact — ${monthLabel || data.months[monthIndex]} (mm)`.slice(0, 79);
	for (let k = 0; k < header.length; k++) view.setUint8(k, header.charCodeAt(k) & 0x7f);
	view.setUint32(80, tris.length, true);
	let off = 84;
	for (const t of tris) {
		for (let j = 0; j < 12; j++) {
			view.setFloat32(off, t[j], true);
			off += 4;
		}
		view.setUint16(off, 0, true);
		off += 2;
	}
	return new Uint8Array(buf);
}

export function downloadSTL(bytes, name) {
	const url = URL.createObjectURL(new Blob([ bytes ], { type: "model/stl" }));
	const a = Object.assign(document.createElement("a"), { href: url, download: name });
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
