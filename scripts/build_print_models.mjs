// Builds the 3D-printable reservoir models in assets/print/: one piece per September (the end of
// the water year), with the ten largest reservoirs as round columns on a base plate.
//   column height = % full (60 mm = 100%), column area = capacity, so a column's volume follows
//   the water stored. A back wall carries 25/50/75/100% lines, the month and a caption.
//
// Run offline, by hand, after a data refresh:
//   node scripts/build_print_models.mjs            (all Septembers in the data)
//   node scripts/build_print_models.mjs 2014-09    (named months only)
// Needs Sculta (npm package sculta-3d, GPL-3.0). It is a build tool only: it is not bundled into the
// page, and only its output (STL files and PNG previews) is committed. Point SCULTA at its
// bin/sculta.mjs if it is not at the default path below.
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "assets/print");
const SCULTA = process.env.SCULTA || path.join(os.homedir(), "floodlit-assets-src/sculta-0.4.6/package/bin/sculta.mjs");

// js/data.js reads window.d3 when it loads; only its plain helpers are used here.
globalThis.window ??= {};
const { fillGaps } = await import(path.join(ROOT, "js/data.js"));

// ---- Data -------------------------------------------------------------------------------------

function parseCSV(text) {
	const rows = [];
	let row = [], field = "", quoted = false;
	for (let k = 0; k < text.length; k++) {
		const c = text[k];
		if (quoted) {
			if (c === "\"" && text[k + 1] === "\"") { field += "\""; k++; }
			else if (c === "\"") quoted = false;
			else field += c;
		} else if (c === "\"") quoted = true;
		else if (c === ",") { row.push(field); field = ""; }
		else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[k + 1] === "\n") k++;
			row.push(field); field = "";
			if (row.length > 1 || row[0] !== "") rows.push(row);
			row = [];
		} else field += c;
	}
	if (field !== "" || row.length) { row.push(field); rows.push(row); }
	const [ head, ...body ] = rows;
	return body.map((r) => Object.fromEntries(head.map((h, i) => [ h, r[i] ?? "" ])));
}
const readCSV = (name) => parseCSV(fs.readFileSync(path.join(ROOT, "data", name), "utf8"));

function loadReservoirs() {
	const storage = readCSV("reservoir_storage_monthly.csv");
	const meta = new Map(readCSV("reservoir_meta.csv").map((m) => [ m.ID, m ]));
	const months = [ ...new Set(storage.map((d) => d.date)) ].sort();
	const idx = new Map(months.map((m, i) => [ m, i ]));
	const byId = new Map();
	for (const row of readCSV("reservoir_filtered_data.csv")) {
		if (byId.has(row.ID)) continue; // Clear Lake is listed twice
		const m = meta.get(row.ID);
		byId.set(row.ID, {
			id: row.ID,
			station: row.Station,
			capacity: m?.capacity_af ? +m.capacity_af : +row.Capacity,
			floodControl: m?.purpose === "flood-control",
			series: new Array(months.length).fill(null),
		});
	}
	for (const row of storage) {
		const r = byId.get(row.ID), i = idx.get(row.date);
		if (r && i !== undefined) r.series[i] = +row.storage_af;
	}
	const reservoirs = [ ...byId.values() ].filter((r) => r.series.some((v) => v !== null));
	for (const r of reservoirs) fillGaps(r.series); // same gap rules as the page
	return { months, reservoirs };
}

// ---- Model ------------------------------------------------------------------------------------

// Sculta's built-in font has A-Z, 0-9, space and - . _ : only.
const LABELS = {
	SHA: "SHASTA", ORO: "OROVILLE", CLE: "TRINITY", NML: "NEW MELONES", DNP: "DON PEDRO", BER: "BERRYESSA",
	ALM: "ALMANOR", PNF: "PINE FLAT", FOL: "FOLSOM", BUL: "BULLARDS", DMV: "DIAMOND VLY", ISB: "ISABELLA",
	MIL: "MILLERTON",
};
const labelOf = (r) => LABELS[r.id] ?? r.station.toUpperCase().replace(/[^A-Z0-9 .-]/g, "").trim().slice(0, 11);
const MONTHS = [ "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER" ];
const monthName = (m) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

// All sizes in mm. Fits a 200 x 200 mm bed with room for a brim.
const N = 10;
const PLATE = { w: 196, d: 64, h: 4 };
const WALL = { t: 3, h: 72 };          // back wall, height above the plate
const FULL = 60;                       // column height at 100% full
const CAP = 1.05;                      // columns stop at 105%
const DMAX = 22;                       // diameter of the largest reservoir
const MARGIN_L = 10, MARGIN_R = 4;     // scale numbers sit in the left margin
const ENGRAVE = 0.8;                   // depth of text and lines
const f = (v) => +v.toFixed(3);

function sculta(month, picks, statewide) {
	const top = PLATE.h;
	const yWall = PLATE.d / 2 - WALL.t;               // front face of the back wall
	const yCol = yWall - 2 - DMAX / 2;                // column centres
	const diam = picks.map((p) => DMAX * Math.sqrt(p.r.capacity / picks[0].r.capacity));
	const x0 = -PLATE.w / 2 + MARGIN_L, room = PLATE.w - MARGIN_L - MARGIN_R;
	const gap = (room - diam.reduce((a, b) => a + b, 0)) / N;
	let x = x0 + gap / 2;
	const lines = [
		`# California Drought Impact: printable reservoir model for ${monthName(month)}. Made by scripts/build_print_models.mjs.`,
		"# Z-up, millimetres. Ten largest reservoirs: column height = % full (60 mm = 100%), column area = capacity.",
		"units(\"mm\")",
		`model = box(${PLATE.w}, ${PLATE.d}, ${PLATE.h}, z0=0) | bevel(vertical, 3)`,
		`  | add(box(${PLATE.w - 6}, ${WALL.t}, ${WALL.h + 0.5}, z0=${top - 0.5}), at=(0, ${f(yWall + WALL.t / 2)}, 0))`,
	];
	const cuts = [];
	picks.forEach((p, k) => {
		const d = diam[k], cx = x + d / 2;
		x += d + gap;
		const label = labelOf(p.r);
		if (p.pct === null) {
			cuts.push(`  | cut(text3d("NO DATA", height=2.2, depth=2), at=(${f(cx)}, ${f(yCol + 1)}, ${top - ENGRAVE}))`);
		} else {
			const h = Math.max(1, FULL * Math.min(CAP, p.pct));
			lines.push(`  | add(cyl(${f(d / 2)}, ${f(h + 0.5)}, segs=64, z0=${top - 0.5}), at=(${f(cx)}, ${f(yCol)}, 0))   # ${p.r.id} ${Math.round(p.pct * 100)}%`);
			cuts.push(`  | cut(text3d("${Math.round(p.pct * 100)}", height=3.5, depth=2), at=(${f(cx)}, ${f(yCol - d / 2 - 3.5)}, ${top - ENGRAVE}))`);
		}
		// Name runs front to back, like a book spine.
		cuts.push(`  | cut(text3d("${label}", height=2.6, depth=2, rot=(0, 0, 90)), at=(${f(cx)}, ${f(-PLATE.d / 2 + 2.5 + label.length * 1.1)}, ${top - ENGRAVE}))`);
	});
	// Scale lines on the wall's front face, numbers in the left margin.
	for (const p of [ 0.25, 0.5, 0.75, 1 ]) {
		const z = top + FULL * p;
		cuts.push(`  | cut(box(${PLATE.w - MARGIN_L - 4}, ${ENGRAVE * 2}, 0.8), at=(${f((MARGIN_L - 2) / 2)}, ${f(yWall)}, ${f(z)}))`);
		cuts.push(`  | cut(text3d("${p * 100}", height=2.5, depth=2, rot=(90, 0, 0)), at=(${f(-PLATE.w / 2 + MARGIN_L / 2)}, ${f(yWall + ENGRAVE)}, ${f(z)}))`);
	}
	cuts.push(`  | cut(text3d("${monthName(month)}", height=4.5, depth=2, rot=(90, 0, 0)), at=(0, ${f(yWall + ENGRAVE)}, ${top + WALL.h - 4.5}))`);
	// Caption on the back face, read from behind.
	const yBack = PLATE.d / 2;
	[
		[ "CALIFORNIA DROUGHT IMPACT", 6, 58 ],
		[ monthName(month), 5, 48 ],
		[ `STATEWIDE ${Math.round(statewide * 100)} PERCENT FULL`, 3.5, 40 ],
		[ "TEN LARGEST RESERVOIRS", 3.5, 30 ],
		[ "HEIGHT: PERCENT FULL", 3.5, 24 ],
		[ "AREA: CAPACITY", 3.5, 18 ],
		[ "DATA: CDEC END OF MONTH STORAGE", 2.8, 10 ],
	].forEach(([ text, size, z ]) => {
		cuts.push(`  | cut(text3d("${text}", height=${size}, depth=2, rot=(90, 0, 180)), at=(0, ${f(yBack - ENGRAVE)}, ${top + z}))`);
	});
	return [ ...lines, ...cuts, "" ].join("\n");
}

// ---- Build ------------------------------------------------------------------------------------

const { months, reservoirs } = loadReservoirs();
const tracked = reservoirs.filter((r) => !r.floodControl);
const largest = [ ...reservoirs ].sort((a, b) => b.capacity - a.capacity).slice(0, N);
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : months.filter((m) => m.endsWith("-09"));

fs.mkdirSync(path.join(OUT, "src"), { recursive: true });
fs.mkdirSync(path.join(OUT, "preview"), { recursive: true });
const indexPath = path.join(OUT, "index.json");
const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, "utf8")) : { pieces: [] };

for (const month of wanted) {
	const i = months.indexOf(month);
	if (i < 0) throw new Error(`No data for ${month}`);
	const picks = largest.map((r) => ({ r, pct: r.series[i] === null ? null : r.series[i] / r.capacity }));
	let s = 0, c = 0;
	for (const r of tracked) if (r.series[i] !== null) { s += r.series[i]; c += r.capacity; }
	const statewide = c ? s / c : 0;
	const name = `reservoirs-${month}`;
	const src = path.join(OUT, "src", `${name}.sculta`);
	fs.writeFileSync(src, sculta(month, picks, statewide));
	execFileSync(process.execPath, [ SCULTA, "eval", "--strict", "--unit", "mm",
		"--out", path.join(OUT, `${name}.stl`),
		"--render", path.join(OUT, "preview", `${name}.png`), "--view", "iso", "--size", "640", src ], { stdio: [ "ignore", "ignore", "inherit" ] });
	const entry = {
		month, file: `assets/print/${name}.stl`, preview: `assets/print/preview/${name}.png`,
		statewide: +statewide.toFixed(3),
		reservoirs: picks.map((p) => ({ id: p.r.id, pct: p.pct === null ? null : +p.pct.toFixed(3) })),
	};
	index.pieces = [ ...index.pieces.filter((p) => p.month !== month), entry ].sort((a, b) => a.month.localeCompare(b.month));
	console.log(`${month}: ${name}.stl (${(fs.statSync(path.join(OUT, `${name}.stl`)).size / 1024).toFixed(0)} KB), statewide ${Math.round(statewide * 100)}%`);
}
index.size_mm = [ PLATE.w, PLATE.d, PLATE.h + WALL.h ];
fs.writeFileSync(indexPath, `${JSON.stringify(index, null, "\t")}\n`);
