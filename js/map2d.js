// 2D view: D3 v7 map with reservoir glyphs and animated stream links.
import { pctAt, flowAt } from "./data.js";
import { markColor, makeProjection, meander, flowScale, MAJOR_CAPACITY, fmtPct } from "./scales.js";
import { ensurePatterns } from "./legend.js";
import { frontAt, droughtPaths, pathProgress, stopLabel, stopReading } from "./drought.js";
import { moveTarget } from "./roving.js";
import { hit, inside, nameWorth, leader, leaderBoxes, pickSpot, LAKE_COST, LEADER_FROM } from "./tagPlace.js";

const d3 = window.d3;
const LABEL_LEFT = new Set([ "CLE", "BER", "WHI" ]);

export function createMap2D(container, data, store, tooltip, audio) {
	const stage = container.parentElement;
	ensurePatterns();
	const svg = d3.select(container).append("svg").attr("class", "map-2d")
		.attr("role", "group").attr("aria-label", "Map of California reservoirs coloured by percent full");
	const world = svg.append("g");
	const gCounties = world.append("g");
	const gSnow = world.append("g").attr("class", "snow-2d").attr("aria-hidden", "true");
	const outline = world.append("path").attr("class", "outline");
	const gStreams = world.append("g");
	// Drought front (simple 2D version of the 3D one): a sand disc round each reservoir far below
	// its average, a teal one round refilling lakes, sized from the data; and the dated drought path.
	const gDrought = svg.append("g").attr("class", "drought-2d").attr("aria-hidden", "true");
	const gFront = gDrought.append("g");
	const gPath = gDrought.append("g");
	const paths2d = droughtPaths(data);
	const reduce2d = window.matchMedia("(prefers-reduced-motion: reduce)");
	let pxPerKm = 1;
	const gGauges = svg.append("g");
	// One tab stop for all reservoirs (roving tabindex); arrow keys move to the nearest one
	// in that direction, Home/End to the largest/smallest, Enter or Space opens it.
	const gRes = svg.append("g").attr("role", "list").attr("aria-label", "Reservoirs, largest first. Arrow keys move between them on the map; Enter opens one.");
	const gLabels = svg.append("g").attr("aria-hidden", "true");

	const reservoirs = [ ...data.reservoirs ].sort((a, b) => b.capacity - a.capacity);
	// Names: every storage reservoir of 300,000 AF or more, largest first. The crowded north
	// keeps only what fits; the south (Isabella, Castaic, Diamond Valley) gets named too.
	const named = reservoirs.filter((r) => !r.floodControl && r.capacity >= MAJOR_CAPACITY * 0.3);
	let projection;
	let transform = d3.zoomIdentity;
	let rCap = d3.scaleSqrt().domain([ 0, d3.max(reservoirs, (r) => r.capacity) ]);
	let pos = new Map();
	let size = { w: 0, h: 0 };

	gCounties.selectAll("path").data(data.counties.features).join("path")
		.attr("class", "county").append("title").text((d) => d.properties.fullName);

	// Snowpack: the mountain counties of CDEC's three snow sections, washed white by the
	// section's % of the April 1 average (a region indication, not the snow's actual extent).
	const SNOW_COUNTIES = {
		north: [ "Trinity", "Siskiyou", "Shasta", "Lassen", "Plumas", "Sierra" ],
		central: [ "Nevada", "Placer", "El Dorado", "Alpine", "Amador", "Calaveras", "Tuolumne", "Mariposa" ],
		south: [ "Madera", "Fresno", "Tulare", "Mono" ],
	};
	const sectionOf = new Map(Object.entries(SNOW_COUNTIES).flatMap(([ k, list ]) => list.map((n) => [ n, k ])));
	const snowAreas = gSnow.selectAll("path").data(data.counties.features.filter((f) => sectionOf.has(f.properties.name))).join("path")
		.attr("class", "snow-area").attr("data-section", (f) => sectionOf.get(f.properties.name));

	const streams = gStreams.selectAll("g").data(data.links, (d) => d.key).join("g");
	const streamBase = streams.append("path").attr("class", "stream-base");
	const streamFlow = streams.append("path").attr("class", (d) => `stream-flow${d.gauge.flow ? "" : " no-flow"}`);

	const gauges = gGauges.selectAll("rect").data(data.gauges, (d) => d.id).join("rect")
		.attr("class", "gauge").attr("width", 7).attr("height", 7).attr("rx", 1)
		.on("pointerenter pointermove", (event, g) => {
			const [ x, y ] = d3.pointer(event, stage);
			tooltip.showGauge(g, store.get().dateIndex, data.dates[store.get().dateIndex], x, y);
		})
		.on("pointerleave", () => tooltip.hide());

	const res = gRes.selectAll("g").data(reservoirs, (d) => d.id).join("g")
		.attr("class", (d) => `res${d.hasData ? "" : " no-data"}${d.floodControl ? " flood" : ""}`)
		.attr("role", "listitem")
		.attr("tabindex", (d, i) => (i === 0 ? 0 : -1));
	let rover = reservoirs[0]?.id;
	function setRover(id) {
		rover = id;
		res.attr("tabindex", (d) => (d.id === id ? 0 : -1));
	}
	// Hit area first (invisible, never overlapping a neighbour), then basin and water.
	res.append("circle").attr("class", "res-hit");
	res.append("circle").attr("class", "res-cap");
	res.append("circle").attr("class", "res-fill");
	res.append("circle").attr("class", "res-shore");

	const labels = gLabels.selectAll("text").data(named, (d) => d.id).join("text").attr("class", "label")
		.attr("text-anchor", (d) => (LABEL_LEFT.has(d.id) ? "end" : "start"))
		.attr("dy", "0.35em")
		.text((d) => d.name.replace(/ \(.*\)$/, "").replace(/ (Dam|Reservoir)$/, ""));

	// The drought path's date tag, placed together with the names (placeLabels).
	const tag = gLabels.append("g").attr("class", "dpath-tag").attr("display", "none");
	tag.append("line");
	tag.append("rect").attr("rx", 3).attr("height", 17);
	tag.append("text").attr("x", 5).attr("y", 12);
	const tagMem = { id: null, k: -1 };
	let tagStop = null; // the newest stop and its current reading, set by drawDrought
	document.fonts?.ready.then(() => {
		labels.each(function () {
			this.__w = 0;
		});
		if (size.w) placeLabels();
	});

	function showFor(r, x, y) {
		const i = store.get().dateIndex;
		tooltip.showReservoir(r, i, data.dates[i], x, y);
	}

	res
		.on("pointerenter", (event) => {
			if (event.pointerType !== "touch") audio.hover();
		})
		.on("pointerenter.tip pointermove", (event, r) => {
			if (event.pointerType === "touch") return;
			const [ x, y ] = d3.pointer(event, stage);
			showFor(r, x, y);
		})
		.on("pointerleave", (event) => {
			if (event.pointerType !== "touch" && !store.get().selected) tooltip.hide();
		})
		.on("click", (event, r) => {
			event.stopPropagation();
			tooltip.hide();
			store.set({ selected: r.id });
		})
		.on("focus", (event, r) => {
			if (rover !== r.id) setRover(r.id);
			const p = screenPos(r.id);
			showFor(r, p[0], p[1]);
		})
		.on("blur", () => tooltip.hide())
		.on("keydown", (event, r) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				store.set({ selected: r.id });
				return;
			}
			const next = moveTarget(event.key, reservoirs, (o) => screenPos(o.id), r);
			if (next) event.preventDefault();
			if (next && next !== r) {
				setRover(next.id);
				res.filter((d) => d.id === next.id).node().focus();
			}
		});

	svg.on("click", () => {
		store.set({ selected: null });
		tooltip.hide();
	});

	// d3's own wheel step, with shift for fine steps (a quarter); some browsers turn a
	// shift-scroll into a sideways deltaX. Shift + double-click already zooms out in d3.
	const zoom = d3.zoom().scaleExtent([ 1, 8 ]).wheelDelta((e) => {
		const raw = e.shiftKey && !e.deltaY ? e.deltaX : e.deltaY;
		return -raw * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002) * (e.ctrlKey ? 10 : 1) * (e.shiftKey ? 0.25 : 1);
	}).on("zoom", (event) => {
		transform = event.transform;
		world.attr("transform", transform);
		tooltip.hide();
		placeMarks();
		zoomListener?.(transform.k);
	});
	let zoomListener = null;
	svg.call(zoom).on("dblclick.zoom", null);

	function screenPos(id) {
		const p = pos.get(id);
		return p ? [ transform.applyX(p[0]), transform.applyY(p[1]) ] : [ 0, 0 ];
	}

	function layout() {
		const w = container.clientWidth;
		const h = container.clientHeight;
		if (!w || !h || (w === size.w && h === size.h)) return;
		size = { w, h };
		svg.attr("viewBox", `0 0 ${w} ${h}`);
		projection = makeProjection(data.outline, w, h, Math.min(28, w * 0.05));
		const path = d3.geoPath(projection);
		gCounties.selectAll("path").attr("d", path);
		snowAreas.attr("d", path);
		outline.attr("d", path(data.outline));
		pos = new Map(data.reservoirs.map((r) => [ r.id, projection([ r.lon, r.lat ]) ]));
		const gpos = new Map(data.gauges.map((g) => [ g.id, projection([ g.lon, g.lat ]) ]));
		const line = d3.line().curve(d3.curveBasis);
		const pathFor = (d) => line(meander(d.key, gpos.get(d.gauge.id), pos.get(d.reservoir.id)));
		streamBase.attr("d", pathFor);
		streamFlow.attr("d", pathFor);
		gauges.each(function (g) {
			this.__pos = gpos.get(g.id);
		});
		{
			const a = projection([ -119.5, 36 ]);
			const b = projection([ -119.5, 37 ]);
			pxPerKm = Math.hypot(b[0] - a[0], b[1] - a[1]) / 111.2;
		}
		rCap = rCap.range([ 0, Math.max(14, Math.min(w, h) * 0.034) ]);
		placeMarks();
		update(store.get());
	}

	function placeMarks() {
		const k = transform.k;
		const grow = Math.sqrt(k); // glyphs grow a little as you zoom in
		res.attr("transform", (r) => {
			const [ x, y ] = screenPos(r.id);
			return `translate(${x},${y})`;
		});
		const capR = (r) => Math.max(3, rCap(r.capacity) * grow);
		res.select(".res-cap").attr("r", capR);
		// Hover target: each reservoir's own ring, cut back to half the distance to its nearest neighbour,
		// so a big basin never covers a smaller neighbour's marker.
		const pts = reservoirs.map((r) => screenPos(r.id));
		res.select(".res-hit").attr("r", (r, k) => {
			let d = Infinity;
			pts.forEach((p, j) => {
				if (j !== k) d = Math.min(d, Math.hypot(p[0] - pts[k][0], p[1] - pts[k][1]));
			});
			return Math.max(Math.min(capR(r) + 2, d / 2), Math.min(4, d / 2));
		});
		gauges.attr("x", function () {
			return transform.applyX(this.__pos[0]) - 3.5;
		}).attr("y", function () {
			return transform.applyY(this.__pos[1]) - 3.5;
		});
		update(store.get());
	}

	// Names and the path's date tag in one pass, by the 3D view's rules (tagPlace.js): the tag takes
	// the spot that costs the smallest names, then the names go largest first, on the side they
	// have or the one that covers fewer lakes. What finds no room is not drawn.
	function placeLabels() {
		const grow = Math.sqrt(transform.k);
		const bounds = [ 4, 4, size.w - 4, size.h - 4 ];
		const cr = container.getBoundingClientRect();
		const ui = [ ...stage.querySelectorAll(".stage-btn, .mode-switch, .stage-hint, .detail-card, .welcome, .tour-card") ].map((el) => el.getBoundingClientRect())
			.filter((r) => r.width > 0 && r.height > 0)
			.map((r) => [ r.left - cr.left - 4, r.top - cr.top - 4, r.right - cr.left + 4, r.bottom - cr.top + 4 ]);
		const discs = reservoirs.map((r) => {
			const [ x, y ] = screenPos(r.id);
			const d = Math.max(3, rCap(r.capacity) * grow) * 0.8;
			return { id: r.id, box: [ x - d, y - d, x + d, y + d ], cost: LAKE_COST };
		});
		const items = labels.nodes().map((el) => {
			const r = el.__data__;
			const [ x, y ] = screenPos(r.id);
			const off = Math.max(3, rCap(r.capacity) * grow) + 4;
			// (A name that is not drawn measures 0 wide.)
			if (!el.__w) el.removeAttribute("display");
			const w = el.__w || (el.__w = el.getComputedTextLength());
			const box = (x0) => [ x0 - 2, y - 9, x0 + w + 2, y + 9 ];
			return { el, r, y, at: [ x + off, x - off ], sides: [ box(x + off), box(x - off - w) ] };
		});
		const sideFor = (it, placed) => {
			const free = (k) => inside(it.sides[k], bounds) && !placed.some((p) => hit(it.sides[k], p));
			if (it.el.__side >= 0 && free(it.el.__side)) return it.el.__side;
			const order = LABEL_LEFT.has(it.r.id) ? [ 1, 0 ] : [ 0, 1 ];
			const covers = (k) => discs.reduce((n, d) => n + (d.id !== it.r.id && hit(it.sides[k], d.box) ? 1 : 0), 0);
			return order.filter(free).sort((a, b) => covers(a) - covers(b))[0] ?? -1;
		};
		const placed = [ ...ui ];
		let box = null;
		const ring = tagStop ? Math.max(3, rCap(tagStop.r.capacity) * grow) : 0; // the lake's ring
		if (tagStop) {
			const [ x, y ] = screenPos(tagStop.r.id);
			if (inside([ x, y, x, y ], bounds)) {
				const plan = [ ...ui ];
				const names = [];
				for (const it of items) {
					const k = sideFor(it, plan);
					if (k < 0) continue;
					plan.push(it.sides[k]);
					names.push({ box: it.sides[k], cost: nameWorth(it.r, reservoirs[0].capacity) });
				}
				tag.attr("display", null).select("text").text(tagStop.text);
				const w = Math.ceil(tag.select("text").node().getComputedTextLength()) + 10;
				tag.select("rect").attr("width", w);
				if (tagMem.id !== tagStop.r.id) Object.assign(tagMem, { id: tagStop.r.id, k: -1 });
				box = pickSpot({ x, y, w, h: 17, gap: ring + 5, ring, worth: 14, mem: tagMem }, { bounds, hard: ui, soft: [ ...names, ...discs ] });
			}
		}
		tag.attr("display", box ? null : "none");
		if (box) {
			tag.attr("transform", `translate(${box[0]},${box[1]})`);
			const [ x, y ] = screenPos(tagStop.r.id);
			const line = leader(box, x, y);
			const from = ring / (line.length || 1); // the line starts at the ring
			tag.select("line").attr("display", line.length > LEADER_FROM + ring ? null : "none")
				.attr("x1", x + line.dx * from - box[0]).attr("y1", y + line.dy * from - box[1])
				.attr("x2", x + line.dx - box[0]).attr("y2", y + line.dy - box[1]);
			placed.push([ box[0] - 3, box[1] - 1, box[2] + 3, box[3] + 1 ], ...leaderBoxes(box, x, y, ring));
		}
		for (const it of items) {
			const k = sideFor(it, placed);
			it.el.__side = k;
			if (k >= 0) placed.push(it.sides[k]);
			d3.select(it.el).attr("text-anchor", k === 1 ? "end" : "start")
				.attr("display", k < 0 ? "none" : null)
				.attr("transform", `translate(${it.at[Math.max(0, k)]},${it.y})`);
		}
	}

	function drawDrought(dateIndex) {
		const k = transform.k;
		const ms = reduce2d.matches ? 0 : 900;
		const fronts = frontAt(data, dateIndex).filter((e) => pos.has(e.r.id));
		const rings = fronts.flatMap((e) => [ { id: `${e.r.id}-w`, r: e.r, km: e.wetKm, v: e.wet, kind: "wet" }, { id: `${e.r.id}-d`, r: e.r, km: e.dryKm, v: e.dry, kind: "dry" } ]).filter((d) => d.km > 0);
		gFront.selectAll("circle").data(rings, (d) => d.id).join(
			(en) => en.append("circle").attr("r", 0),
			(up) => up,
			(ex) => ex.transition().duration(ms).attr("r", 0).remove(),
		)
			.attr("class", (d) => `front-${d.kind}`)
			.attr("cx", (d) => screenPos(d.r.id)[0])
			.attr("cy", (d) => screenPos(d.r.id)[1])
			.style("--v", (d) => d.v.toFixed(2))
			.transition().duration(ms).attr("r", (d) => d.km * pxPerKm * k);
		const line = d3.line().curve(d3.curveCatmullRom.alpha(0.5));
		tagStop = null;
		gPath.selectAll("g.dpath").data(paths2d.filter((p) => dateIndex >= p.from && dateIndex <= p.to), (p) => p.label).join((en) => {
			const g = en.append("g").attr("class", "dpath");
			g.append("path").attr("class", "dpath-line");
			return g;
		}).each(function (p) {
			const g = d3.select(this);
			const pts = p.stops.map((st) => screenPos(st.r.id));
			const el = g.select("path").attr("d", line(pts)).node();
			const L = el.getTotalLength();
			const prog = pathProgress(p, dateIndex);
			// Arc length up to the stop progress: whole segments plus the fraction of the next one.
			let drawn = 0;
			if (pts.length > 1) {
				const seg = Math.min(pts.length - 2, Math.floor(prog));
				const cum = [ 0 ];
				for (let j = 1; j < pts.length; j++) cum.push(cum[j - 1] + Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]));
				drawn = (cum[seg] + (cum[seg + 1] - cum[seg]) * Math.min(1, prog - seg)) / cum[pts.length - 1] * L;
			}
			g.select("path").attr("stroke-dasharray", `${drawn.toFixed(1)} ${L.toFixed(1)}`);
			const reached = p.stops.filter((_, j) => j <= prog + 1e-6);
			const newest = reached[reached.length - 1];
			const reading = newest && stopReading(newest, dateIndex);
			if (reading) tagStop = { r: newest.r, text: stopLabel(reading) };
			g.selectAll("g.dpath-stop2").data(reached, (st) => st.month).join((en) => {
				const sg = en.append("g").attr("class", "dpath-stop2");
				sg.append("circle").attr("r", 3.5);
				return sg;
			}).attr("transform", (st) => `translate(${screenPos(st.r.id).join(",")})`);
		});
	}

	function update({ dateIndex, selected }) {
		drawDrought(dateIndex);
		placeLabels();
		snowAreas.style("fill-opacity", (f) => {
			const v = data.snow[sectionOf.get(f.properties.name)][dateIndex];
			return v === null ? 0 : (0.08 + 0.5 * Math.min(1, v / 150)).toFixed(3);
		});
		// The tab stop follows the selected reservoir (e.g. one picked from the summary list).
		if (selected && selected !== rover && reservoirs.some((r) => r.id === selected)) setRover(selected);
		const grow = Math.sqrt(transform.k);
		res.classed("active", (r) => r.id === selected)
			.classed("missing", (r) => r.hasData && pctAt(r, dateIndex) === null)
			.attr("aria-label", (r) => `${r.name}${r.floodControl ? " (flood-control basin)" : ""}: ${pctAt(r, dateIndex) === null ? "no data" : `${fmtPct(pctAt(r, dateIndex))} full`}`);
		res.select(".res-fill")
			.attr("r", (r) => {
				const pct = pctAt(r, dateIndex);
				return pct === null ? 0 : Math.max(1.5, rCap(r.capacity) * grow * Math.sqrt(Math.min(1, pct)));
			})
			.attr("fill", (r) => (r.floodControl ? "url(#stripe-flood)" : markColor(r, pctAt(r, dateIndex)) ?? "none"));
		res.select(".res-shore").attr("r", (r) => {
			const pct = pctAt(r, dateIndex);
			return pct === null ? 0 : Math.max(1.5, rCap(r.capacity) * grow * Math.sqrt(Math.min(1, pct)));
		});
		res.classed("low", (r) => !r.floodControl && pctAt(r, dateIndex) !== null && pctAt(r, dateIndex) < 0.5);
		// A gauge with no reading this month is drawn like one with no flow data at all.
		const width = (d) => {
			const f = flowAt(d.gauge, dateIndex);
			return f !== null ? 0.8 + 5 * flowScale(f) : 1.2;
		};
		streamBase.attr("stroke-width", (d) => width(d) + 2);
		streamFlow.attr("stroke-width", width).classed("no-flow", (d) => flowAt(d.gauge, dateIndex) === null);
	}

	store.subscribe((s, changed) => {
		if (changed.includes("dateIndex") || changed.includes("selected")) update(s);
	});

	new ResizeObserver(layout).observe(container);

	return {
		mount() {
			layout();
		},
		resetView() {
			svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity);
		},
		// Zoom presets for the dock's zoom menu (the map's own zoom runs 1x to 8x).
		zoomLevels: [ { name: "State", k: 1 }, { name: "Region", k: 2 }, { name: "Basin", k: 4 }, { name: "Close", k: 8 } ],
		zoomLevel: () => transform.k,
		zoomStep(dir) {
			svg.transition().duration(250).call(zoom.scaleBy, dir > 0 ? 1.5 : 1 / 1.5);
		},
		setZoom(k) {
			if (k <= 1.001) svg.transition().duration(500).call(zoom.transform, d3.zoomIdentity);
			else svg.transition().duration(500).call(zoom.scaleTo, k);
		},
		onZoom(fn) {
			zoomListener = fn;
		},
		screenPos,
		focusReservoir() {},
		pause() {},
		resume() {},
		hint: "Scroll or pinch to zoom, drag to pan. Hover or tap a reservoir.",
	};
}
