// HTML labels for reservoirs: a % full dot always, the name shown with distance
// (bigger reservoirs stay readable from further away), no overlaps.
// The tags of the drought layers (path date, "below 40%", record low) are placed in the same pass:
//   1. the picked or hovered lake's name; 2. the path date and the record low, on the spot that costs
//   the smallest names; 3. the other names, largest first; 4. "below 40%" tags, where room is left.
// Whatever finds no room is not drawn. Names and tags keep their place while it is still good, so
// they do not flicker or jump while the camera turns or the months play.
// The text itself never fades: a faded label would drop below AA contrast over
// bright terrain. Distance fades only the label's backing plate (which stays dark
// enough for AA), and a label that is too far away is hidden, leaving its dot.
import { markColor, fmtPct } from "../scales.js";
import { hit, inside, leaderBoxes, nameWorth, pickSpot, LAKE_COST } from "../tagPlace.js";

const SHOW_AT = 0.5; // distance fade below which the name is hidden
const KEEP_AT = 0.46; // a name already shown stays down to here
const BACK_MS = 300; // a name that lost its place comes back once the place was free this long
const STILL_MS = 250; // the camera counts as at rest after this long: everything is placed afresh once
const PLATE_NEAR = 0.88; // plate opacity close up
const PLATE_FAR = 0.74; // plate opacity at the edge of the range; still >= 4.5:1 over white

export function createLabels(THREE, container, basins, maxCap) {
	const v = new THREE.Vector3();
	const layer = document.createElement("div");
	layer.className = "labels-3d";
	layer.setAttribute("aria-hidden", "true");
	container.appendChild(layer);
	const items = [ ...basins.basins ].sort((a, b) => b.r.capacity - a.r.capacity).map((b) => {
		const el = document.createElement("div");
		el.className = "lbl";
		el.innerHTML = "<span class=\"lbl-dot\"></span><span class=\"lbl-text\"><span class=\"lbl-name\"></span> <span class=\"lbl-pct\"></span></span>";
		el.querySelector(".lbl-name").textContent = b.r.name.replace(/ \(.*\)$/, "").replace(/ (Dam|Reservoir)$/, "");
		layer.appendChild(el);
		const k = Math.sqrt(b.r.capacity / maxCap);
		return { b, el, dot: el.querySelector(".lbl-dot"), pct: el.querySelector(".lbl-pct"), text: el.querySelector(".lbl-text"), far: 600 + 2200 * k, w: 0, worth: nameWorth(b.r, maxCap), on: false, left: false, freeAt: 0 };
	});
	// Names are measured again once the web font is in.
	document.fonts?.ready.then(() => items.forEach((it) => (it.w = 0)));
	const seen = new THREE.Matrix4();
	let movedAt = -Infinity;
	// Where each lake's label goes, when not at the lake as the state map draws it (site.js).
	let placeOf = null;
	// More places on the same lake, nearest first, for when a button or a month box lies over the usual one.
	let morePlacesOf = () => [];
	let rested = false;

	return {
		layer,
		setPlaces(fn, more = () => []) {
			placeOf = fn;
			morePlacesOf = more;
			for (const it of items) it.spare = null;
		},
		setValues(dateIndex) {
			for (const it of items) {
				const r = it.b.r;
				const v = r.series[dateIndex];
				const p = v === null ? null : v / r.capacity;
				const c = markColor(r, p);
				it.dot.style.background = c ?? "";
				it.dot.classList.toggle("no-data", c === null);
				it.dot.classList.toggle("flood", r.floodControl);
				it.pct.textContent = p === null ? "no data" : r.floodControl ? `${fmtPct(p)} · flood control` : fmtPct(p);
			}
		},
		// reachScale: how much further than the wide desktop view the home view sits (a portrait
		// phone frames the state from further out), so names show over the same part of it.
		// clip: [x0, x1, y0, y1] screen box this layer covers (one half of the compare split), or
		// null; avoid: [x0, y0, x1, y1] boxes names and tags must keep clear of (buttons, cards).
		// tags: { x, y, w, h, worth, strong, ring, mem, put(box or null) }, see tagPlace.js.
		update(camera, width, height, active, hidden, target = null, groundAt = null, reachScale = 1, clip = null, avoid = [], yScale = 1, tags = []) {
			layer.style.display = hidden ? "none" : "";
			if (hidden) return;
			layer.style.clipPath = clip ? `inset(${clip[2]}px ${Math.max(0, width - clip[1])}px ${Math.max(0, height - clip[3])}px ${clip[0]}px)` : "";
			const bounds = clip ? [ clip[0], clip[2], clip[1], clip[3] ] : [ 0, 0, width, height ];
			const now = performance.now();
			const moved = camera.matrixWorld.elements.some((e, i) => Math.abs(e - seen.elements[i]) > 1e-3 * Math.max(1, Math.abs(e)));
			if (moved) {
				seen.copy(camera.matrixWorld);
				movedAt = now;
				rested = false;
			}
			const fresh = !rested && now - movedAt > STILL_MS;
			if (fresh) {
				rested = true;
				for (const t of tags) t.mem.k = -1;
			}
			const off = container.classList.contains("labels-off");
			const cam = camera.position;
			// Flown in close: lakes far beyond the one in view would float along the horizon.
			const near = target ? cam.distanceTo(target) : Infinity;
			const reach = near < 400 ? near * 4 + 80 : Infinity;
			const shown = [];
			// Hidden behind a ridge: the ground rises above the sight line somewhere along it.
			const behind = (p) => groundAt && [ 0.2, 0.4, 0.6, 0.8 ].some((f) => groundAt(cam.x + (p.x - cam.x) * f, cam.z + (p.z - cam.z) * f) > cam.y + (p.y - cam.y) * f + 0.5);
			const onScreen = (p) => {
				p.project(camera);
				return [ (p.x + 1) / 2 * width, (1 - p.y) / 2 * height ];
			};
			const spotAt = (x, y) => [ x - 6, y - 6, x + 6, y + 6 ];
			const sidesAt = (it, x, y) => [ [ x - 6, y - 10, x + it.w, y + 10 ], [ x - it.w, y - 10, x + 6, y + 10 ] ];
			// The dot and, on one side of it, the name lie inside this half and under nothing.
			const clear = (it, x, y) => {
				const open = (b) => inside(b, bounds) && !avoid.some((a) => hit(b, a));
				return open(spotAt(x, y)) && (off || sidesAt(it, x, y).some(open));
			};
			for (const it of items) {
				if (placeOf) v.set(...placeOf(it.b));
				else v.set(it.b.cx, it.b.P * yScale + 2.2 * Math.max(0.5, yScale), it.b.cz);
				const dist = v.distanceTo(cam);
				const isActive = it.b.r.id === active;
				let hide = !isActive && dist > reach;
				if (!hide && !isActive) hide = behind(v);
				let [ x, y ] = onScreen(v);
				if (hide || v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1 || (clip && (x < clip[0] || x > clip[1] || y < clip[2] || y > clip[3]))) {
					it.el.style.display = "none";
					it.on = false;
					continue;
				}
				it.el.style.display = "";
				if (!it.w && !off) {
					// Measured while displayed (a hidden label has no width) and with a two-digit %, so
					// a name's place does not change with the month.
					const pct = it.pct.textContent;
					if (pct.length < 3) it.pct.textContent = "88%";
					it.w = it.text.offsetWidth + 16;
					it.pct.textContent = pct;
				}
				// Something lies over this place: move along the lake to the nearest place that is free. In the
				// compare split a lake with no free place shows no dot, so nothing ever lies on a month box.
				const more = clear(it, x, y) ? [] : morePlacesOf(it.b);
				if (more.length) {
					const at = (p) => {
						v.set(...p);
						if (behind(v)) return null;
						const q = onScreen(v);
						return v.z < 1 && clear(it, ...q) ? q : null;
					};
					let to = it.spare && at(it.spare);
					if (!to) {
						it.spare = more.find((p) => (to = at(p))) ?? null;
					}
					if (to) [ x, y ] = to;
					else if (clip) {
						it.el.style.display = "none";
						it.on = false;
						continue;
					}
				}
				it.active = isActive;
				it.dist = dist;
				it.x = x;
				it.y = y;
				it.fade = isActive ? 1 : 1 - Math.min(1, Math.max(0, (dist - it.far * reachScale * 0.75) / (it.far * reachScale * 0.35)));
				// Flood-control basins (empty by design) are named only well within range, so the
				// state view spends its room on storage reservoirs; they keep their striped dot.
				it.named = !off && it.fade >= (it.b.r.floodControl ? 1 : it.on ? KEEP_AT : SHOW_AT);
				it.sides = sidesAt(it, x, y);
				it.spot = spotAt(x, y);
				shown.push(it);
			}
			// The side (0 right, 1 left) a name can take beside what is placed already, or -1. It keeps the
			// side it has while it can; otherwise the one that covers fewer lakes, right first.
			const sideFor = (it, placed) => {
				const free = (k) => {
					const b = it.sides[k];
					const held = it.on && !fresh && Number(it.left) === k ? 3 : 0;
					const c = [ b[0] + held, b[1] + held, b[2] - held, b[3] - held ];
					return inside(c, bounds) && !placed.some((p) => hit(c, p));
				};
				const covers = (k) => shown.reduce((n, o) => n + (o !== it && hit(it.sides[k], o.spot) ? 1 : 0), 0);
				if (it.on && !fresh && free(Number(it.left))) return Number(it.left);
				const [ r, l ] = [ free(0), free(1) ];
				if (r && l) return covers(1) < covers(0) ? 1 : 0;
				return r ? 0 : l ? 1 : -1;
			};
			const place = (it, side) => {
				// A name that had lost its place holds it empty for a moment before it shows again.
				if (side >= 0 && !it.on && !it.freeAt) it.freeAt = now;
				if (side < 0) it.freeAt = 0;
				it.on = side >= 0 && (it.on || fresh || it.active || now - it.freeAt >= BACK_MS);
				if (side >= 0) it.left = side === 1;
			};
			const placed = [ ...avoid ];
			const picked = shown.find((it) => it.active && it.named);
			if (picked) {
				place(picked, Math.max(0, sideFor(picked, placed)));
				placed.push(picked.sides[Number(picked.left)]);
			}
			const others = shown.filter((it) => it !== picked);
			const dots = shown.map((it) => ({ box: it.spot, cost: LAKE_COST }));
			const strong = tags.filter((t) => t.strong);
			if (strong.length) {
				// Where the names would go without any tag: what each spot would cost.
				const plan = [ ...placed ];
				const names = [];
				for (const it of others) {
					const side = it.named ? sideFor(it, plan) : -1;
					if (side < 0) continue;
					plan.push(it.sides[side]);
					names.push({ box: it.sides[side], cost: it.worth });
				}
				for (const t of strong) {
					const box = pickSpot(t, { bounds, hard: placed, soft: [ ...names, ...dots ] });
					t.put(box);
					if (!box) continue;
					placed.push([ box[0] - 3, box[1] - 2, box[2] + 3, box[3] + 2 ]);
					if (t.ring !== undefined) placed.push(...leaderBoxes(box, t.x, t.y, t.ring));
				}
			}
			for (const it of others) {
				const side = it.named ? sideFor(it, placed) : -1;
				place(it, side);
				if (side >= 0) placed.push(it.sides[side]);
			}
			for (const t of tags) {
				if (t.strong) continue;
				const box = pickSpot(t, { bounds, hard: placed, soft: dots });
				t.put(box);
				if (box) placed.push([ box[0] - 3, box[1] - 2, box[2] + 3, box[3] + 2 ]);
			}
			for (const it of shown) {
				it.el.classList.toggle("active", it.active);
				it.el.classList.toggle("left", it.on && it.left);
				// Named labels sit above bare dots, so a neighbour's dot never cuts through a name.
				it.el.style.zIndex = it.active ? 3 : it.on ? 2 : 1;
				it.text.classList.toggle("far", !it.on);
				const t = (it.fade - SHOW_AT) / (1 - SHOW_AT);
				it.text.style.setProperty("--plate", (PLATE_FAR + (PLATE_NEAR - PLATE_FAR) * Math.max(0, t)).toFixed(2));
				// A left-flipped label is anchored by its right edge, so the dot stays on the lake
				// whatever the width of the text.
				it.el.style.transform = it.on && it.left ? `translate(${Math.round(it.x + 5)}px, ${Math.round(it.y - 9)}px) translateX(-100%)` : `translate(${Math.round(it.x - 5)}px, ${Math.round(it.y - 9)}px)`;
			}
		},
	};
}
