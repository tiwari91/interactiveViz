// Key events (placed from the data and well-documented dates; drawn as flags on the timeline)
// and the three small charts.
import { fmtMonth, fmtMonthLong, fmtPct } from "./scales.js";
import { storageOutlook } from "./forecast.js";

const d3 = window.d3;

// Lowest statewide month inside [from, to] (YYYY-MM), so the marker sits on the real trough.
function lowest(data, from, to) {
	let best = -1;
	data.months.forEach((m, i) => {
		if (m >= from && m <= to && (best < 0 || data.totals[i].pct < data.totals[best].pct)) best = i;
	});
	return best;
}

export function keyEvents(data) {
	const at = (m) => data.months.indexOf(m);
	const list = [
		{ id: "low-2015", short: "2012–16 low", name: "2012–16 drought low", i: lowest(data, "2014-01", "2015-12") },
		{ id: "oroville", short: "Oroville spillway", name: "Oroville spillway failure", i: at("2017-02") },
		{ id: "low-2022", short: "2020–22 low", name: "2020–22 drought low", i: lowest(data, "2021-01", "2022-12") },
		{ id: "ar-2023", short: "Atmospheric rivers", name: "2023 atmospheric rivers", i: at("2023-01") },
	];
	const out = list.filter((e) => e.i >= 0).map((e) => ({ ...e, detail: `${fmtPct(data.totals[e.i].pct)} full statewide` }));
	// Snowpack extremes, only where the data shows one: the lowest April 1 reading if it is
	// under 15% of average, and the highest month if it is over 150%.
	const sp = data.snow?.statewide ?? [];
	let lo = -1;
	let hi = -1;
	sp.forEach((v, i) => {
		if (v === null) return;
		if (data.calMonth[i] === 3 && (lo < 0 || v < sp[lo])) lo = i;
		if (hi < 0 || v > sp[hi]) hi = i;
	});
	const snowDetail = (i) => `snowpack ${Math.round(sp[i])}% of the April 1 average`;
	if (lo >= 0 && sp[lo] < 15) out.push({ id: "snow-low", short: "Snow low", name: "Snowpack low", i: lo, detail: snowDetail(lo) });
	if (hi >= 0 && sp[hi] > 150) out.push({ id: "snow-high", short: "Snow high", name: "Snowpack high", i: hi, detail: snowDetail(hi) });
	return out.sort((a, b) => a.i - b.i);
}

// One small chart: a series over the record with a marker line at the current month,
// drought-period shading, plain-language method caption, and click/drag scrubbing.
function chart(box, title, sub = "") {
	box.innerHTML = `<div class="chart-head"><h3 class="panel-title js-title">${title}</h3><span class="chart-val num js-val"></span></div>${sub ? `<p class="chart-sub js-sub">${sub}</p>` : ""}<svg class="chart-svg" role="img"></svg>`;
	return { svg: d3.select(box.querySelector("svg")), titleEl: box.querySelector(".js-title"), valEl: box.querySelector(".js-val"), subEl: box.querySelector(".js-sub") };
}

// profile(id): the 3D terrain's elevation profile of the river below that dam, or null (no
// river drawn, or the 3D terrain not built yet); the third chart then shows the reservoir's storage.
export function createCharts(el, data, store, profile = () => null) {
	el.innerHTML = `
		<div class="charts-intro">
			<div>
				<h2 class="charts-heading">Time-Series Hydrologic Analysis</h2>
				<p class="charts-lede">Click or drag on any time-series chart to scrub the map and 3D terrain to that month. Shaded amber bands mark official California drought emergency proclamations.</p>
			</div>
			<div class="charts-key" aria-label="Chart key">
				<span><i class="ck-line"></i>Observed</span>
				<span><i class="ck-ref"></i>Historical normal / capacity</span>
				<span><i class="ck-drought"></i>Drought emergency</span>
				<span><i class="ck-outlook"></i>Outlook range (past years)</span>
			</div>
		</div>
		<div class="charts-grid">
			<div class="chart" data-chart="storage"></div>
			<div class="chart" data-chart="avg"></div>
			<div class="chart" data-chart="reservoir"></div>
			<div class="chart" data-chart="snow"></div>
			${data.precip?.loaded ? `<div class="chart" data-chart="precip"></div>` : ""}
			<div class="chart" data-chart="outlook"></div>
		</div>`;
	const largest = data.tracked.reduce((a, r) => (r.capacity > a.capacity ? r : a));
	const specs = [
		{ key: "storage", title: "Statewide storage, million AF", sub: "Sum of tracked storage reservoirs (1 MAF ≈ annual use of ~2M CA households).", values: () => data.totals.map((t) => t.storage / 1e6), fmt: (v) => d3.format(".1f")(v) },
		{ key: "avg", title: "% of historical average", sub: "100% = normal for this calendar month (removes seasonal snowmelt cycle).", ref: 1, values: () => data.totals.map((t) => t.ofAvg), fmt: fmtPct },
		{ key: "reservoir", title: "", sub: "End-of-month volume vs. total dam capacity (dashed line).", values: (r) => r.series.map((v) => (v === null ? null : v / 1e6)), fmt: (v) => d3.format(".2f")(v), cap: true },
		{ key: "snow", title: "Snowpack, % of Apr 1 avg", sub: "Sierra snow-pillow SWE on the 1st of each month; dots mark April 1 peak.", ref: 100, values: () => data.snow.statewide, fmt: (v) => `${Math.round(v)}%` },
		...(data.precip?.loaded ? [ { key: "precip", title: "Precipitation, % of avg", sub: `Sierra 8-, 5- and 6-station indexes, water year to date (since Oct) vs. ${data.precip.normalPeriod} average; dots mark September, the year's total.`, ref: 100, values: () => data.precip.series.sierra.wytd, fmt: (v) => `${Math.round(v)}%` } ] : []),
		{ key: "outlook", title: "Statewide outlook, % full", sub: "Last two years, then the next six months: past years' changes from this month, years with precipitation like this one's counting more. Not a weather forecast.", values: () => data.totals.map((t) => (t.reporting ? t.pct : null)), fmt: fmtPct, window: 24 },
	];
	// The outlook chart carries the next months past the last one (js/forecast.js).
	const outlook = storageOutlook(data);
	const parts = specs.map((s) => ({ s, ...chart(el.querySelector(`[data-chart="${s.key}"]`), s.title, s.sub) }));
	const pick = () => data.byId.get(store.get().selected) || largest;

	function draw(p) {
		const node = p.svg.node();
		const w = node.clientWidth || 300;
		const h = node.clientHeight || 96;
		const r = pick();
		p.profile = p.s.key === "reservoir" && store.get().selected ? profile(r.id) : null;
		node.dataset.chartMode = p.profile ? "profile" : "series";
		if (p.profile) {
			drawProfile(p, r, w, h);
			return;
		}
		const vals = p.s.values(r);
		if (p.s.key === "reservoir") {
			p.titleEl.textContent = `${r.name}, million AF`;
			if (p.subEl) p.subEl.textContent = `End-of-month storage vs. ${(r.capacity / 1e6).toFixed(2)} MAF capacity (${r.county} County).`;
		}
		const ahead = p.s.key === "outlook" && outlook ? outlook : null;
		// A chart with a window shows only its last months (the line is cut to them).
		const first = p.s.window ? Math.max(0, data.dates.length - p.s.window) : 0;
		const shown = p.s.window ? vals.map((v, i) => (i < first ? null : v)) : vals;
		const hi = Math.max(p.s.ref ?? 0, p.s.cap ? r.capacity / 1e6 : 0, d3.max(vals) ?? 1);
		const lo = p.s.ref ? Math.min(d3.min(vals) ?? 0, p.s.ref) : 0;
		const x = d3.scaleTime().domain([ data.dates[first], ahead ? ahead.steps[ahead.steps.length - 1].date : data.dates[data.dates.length - 1] ]).range([ 26, w - 4 ]);
		const y = p.s.window ? d3.scaleLinear().domain([ 0, 1 ]).range([ h - 16, 6 ]) : d3.scaleLinear().domain([ lo * (p.s.ref ? 0.95 : 1), hi * 1.04 ]).nice(3).range([ h - 16, 4 ]);
		p.svg.selectAll("*").remove();
		p.svg.attr("aria-label", `${p.titleEl.textContent} by month, ${fmtMonth(data.dates[0])} to ${fmtMonth(data.dates[data.dates.length - 1])}. Click or drag to jump to any month.`);
		// Shade official California drought emergency periods behind the series.
		if (data.droughtPeriods?.length) {
			const gd = p.svg.append("g").attr("class", "chart-droughts");
			data.droughtPeriods.forEach((dp) => {
				if (!dp.start || !dp.end) return;
				const x0 = Math.max(26, x(dp.start));
				const x1 = Math.min(w - 4, x(dp.end));
				if (x1 > x0) {
					gd.append("rect").attr("class", "chart-drought-band").attr("x", x0).attr("y", 4).attr("width", x1 - x0).attr("height", h - 20)
						.append("title").text(`${dp.label}: ${dp.note || "California drought emergency"}`);
				}
			});
		}
		const ga = p.svg.append("g").attr("class", "chart-axis");
		y.ticks(3).forEach((t) => {
			ga.append("line").attr("x1", 26).attr("x2", w - 4).attr("y1", y(t)).attr("y2", y(t));
			ga.append("text").attr("x", 22).attr("y", y(t) + 3).attr("text-anchor", "end").text(p.s.key === "avg" || p.s.key === "outlook" ? fmtPct(t) : p.s.key === "snow" || p.s.key === "precip" ? `${t}%` : t);
		});
		const [ d0, d1 ] = x.domain();
		const years = d3.timeYear.range(d3.timeYear.ceil(d0), d1);
		const every = p.s.window ? 1 : years.length * 30 > w ? 4 : 2;
		years.filter((d) => d.getFullYear() % every === 0).forEach((d) => {
			ga.append("text").attr("x", x(d)).attr("y", h - 3).attr("text-anchor", "middle").text(d3.timeFormat("%Y")(d));
		});
		if (p.s.ref) p.svg.append("line").attr("class", "chart-ref").attr("x1", 26).attr("x2", w - 4).attr("y1", y(p.s.ref)).attr("y2", y(p.s.ref));
		if (p.s.cap) p.svg.append("line").attr("class", "chart-ref").attr("x1", 26).attr("x2", w - 4).attr("y1", y(r.capacity / 1e6)).attr("y2", y(r.capacity / 1e6));
		const def = (v) => v !== null && v !== undefined;
		const line = d3.line().defined(def).x((_, i) => x(data.dates[i])).y((v) => y(v));
		p.svg.append("path").attr("class", "chart-line").attr("d", line(shown));
		if (ahead) {
			// The outlook: a band (5th to 95th percentile of past years' paths) and a dashed middle line, from the last month on.
			const s0 = { date: data.dates[ahead.from], median: ahead.start, lo: ahead.start, hi: ahead.start };
			const pts = [ s0, ...ahead.steps ];
			const go = p.svg.append("g").attr("class", "chart-outlook");
			go.append("path").attr("class", "outlook-band").attr("d", d3.area().x((q) => x(q.date)).y0((q) => y(q.lo)).y1((q) => y(q.hi))(pts));
			go.append("path").attr("class", "outlook-line").attr("d", d3.line().x((q) => x(q.date)).y((q) => y(q.median))(pts));
			go.append("title").text(outlookText(ahead));
			const end = ahead.steps[ahead.steps.length - 1], ex = x(end.date), ey = y(end.median);
			go.append("circle").attr("class", "outlook-end").attr("r", 2.6).attr("cx", ex).attr("cy", ey);
			go.append("text").attr("class", "outlook-label").attr("x", ex - 4).attr("y", ey - 6).attr("text-anchor", "end").text(`${fmtPct(end.median)} by ${d3.timeFormat("%b")(end.date)}`);
		}
		// Snow melts every summer, so the April 1 readings (the yearly peak the average is based on) get a dot each.
		// The water year ends in September: its dot is that year's total against the average year.
		if (p.s.key === "snow" || p.s.key === "precip") {
			const dotMonth = p.s.key === "snow" ? 3 : 8;
			p.svg.append("g").attr("class", "chart-apr").selectAll("circle").data(vals.map((v, i) => [ v, i ]).filter(([ v, i ]) => def(v) && data.dates[i].getMonth() === dotMonth))
				.join("circle").attr("r", 2.2).attr("cx", ([ , i ]) => x(data.dates[i])).attr("cy", ([ v ]) => y(v));
		}
		p.svg.attr("data-points", shown.filter(def).length);
		p.marker = p.svg.append("g").attr("class", "chart-marker");
		p.marker.append("line").attr("y1", 2).attr("y2", h - 16);
		p.marker.append("circle").attr("r", 3);
		p.x = x;
		p.y = y;
		p.vals = vals;
		p.first = first;
		// Interactive scrubbing: click or drag across the plot to jump the whole visualization to that month.
		const hit = p.svg.append("rect").attr("class", "chart-hit").attr("x", x(data.dates[first])).attr("y", 0).attr("width", Math.max(1, x(data.dates[data.dates.length - 1]) - x(data.dates[first]))).attr("height", h);
		let scrubbing = false;
		const jump = (ev) => {
			const rect = node.getBoundingClientRect();
			const px = ev.clientX - rect.left;
			const idx = Math.max(first, Math.min(data.dates.length - 1, d3.bisector((d) => d).center(data.dates, x.invert(px))));
			if (idx !== store.get().dateIndex) store.set({ dateIndex: idx, playing: false });
		};
		hit.on("pointerdown", (ev) => { scrubbing = true; ev.target.setPointerCapture?.(ev.pointerId); jump(ev); })
			.on("pointermove", (ev) => { if (scrubbing) jump(ev); })
			.on("pointerup pointercancel", () => { scrubbing = false; });
		place(p);
	}

	// Elevation along the river drawn below the selected dam: distance downstream in km against
	// the terrain's DEM height in metres, with the dam marked at the start.
	function drawProfile(p, r, w, h) {
		const pts = p.profile.points;
		const L = pts[pts.length - 1].km;
		const m0 = pts[0].m;
		const m1 = pts[pts.length - 1].m;
		const dam = /\bdam\b/i.test(r.name) ? r.name : `${r.name} dam`;
		p.titleEl.textContent = `River below ${dam}, elevation m`;
		if (p.subEl) p.subEl.textContent = "Downstream DEM elevation profile (NOAA ETOPO1) from dam outlet.";
		const x = d3.scaleLinear().domain([ 0, L ]).range([ 30, w - 6 ]);
		const y = d3.scaleLinear().domain(d3.extent(pts, (q) => q.m)).nice(3).range([ h - 16, 8 ]);
		p.svg.selectAll("*").remove();
		p.svg.attr("aria-label", `Elevation of the river below ${dam} over ${Math.round(L)} km, from ${Math.round(m0)} m at the dam to ${Math.round(m1)} m`);
		const ga = p.svg.append("g").attr("class", "chart-axis");
		y.ticks(3).forEach((t) => {
			ga.append("line").attr("x1", 30).attr("x2", w - 6).attr("y1", y(t)).attr("y2", y(t));
			ga.append("text").attr("x", 26).attr("y", y(t) + 3).attr("text-anchor", "end").text(d3.format(",")(t));
		});
		x.ticks(4).forEach((t, i, all) => {
			ga.append("text").attr("x", x(t)).attr("y", h - 3).attr("text-anchor", "middle").text(i === all.length - 1 ? `${t} km` : t);
		});
		p.svg.append("path").attr("class", "chart-line").attr("d", d3.line().x((q) => x(q.km)).y((q) => y(q.m))(pts));
		const mark = p.svg.append("g").attr("class", "chart-dam").attr("transform", `translate(${x(0)},${y(m0)})`);
		mark.append("line").attr("y1", 0).attr("y2", h - 16 - y(m0));
		mark.append("circle").attr("r", 3.5);
		mark.append("text").attr("x", 6).attr("y", y(m0) < 20 ? 12 : -5).text("Dam");
		p.svg.attr("data-points", pts.length);
		p.marker = null;
		p.valEl.textContent = `${d3.format(",")(Math.round(m0))} → ${d3.format(",")(Math.round(m1))} m · ${Math.round(L)} km`;
		p.valEl.title = "Ground height (NOAA ETOPO1) along the river line drawn on the 3D map, downstream from the dam";
	}

	function outlookText(o) {
		const end = o.steps[o.steps.length - 1];
		return `Outlook to ${fmtMonth(end.date)}: about ${fmtPct(end.median)} full (likely ${fmtPct(end.lo)}–${fmtPct(end.hi)}), from how storage changed over the same months in ${o.analogs.length} past years${o.nowWet !== null ? ", years with precipitation like this one's counting more" : ""}. Not a weather forecast.`;
	}

	function place(p) {
		if (!p.marker) return;
		const i = store.get().dateIndex;
		const v = p.vals[i];
		p.marker.attr("display", i < (p.first ?? 0) ? "none" : null);   // (a month before a windowed chart's start: no marker)
		p.marker.attr("transform", `translate(${p.x(data.dates[i])},0)`);
		p.marker.select("circle").attr("cy", v === null || v === undefined ? -99 : p.y(v));
		p.valEl.textContent = v === null || v === undefined ? "—" : `${p.s.fmt(v)} · ${fmtMonth(data.dates[i])}`;
		p.valEl.title = fmtMonthLong(data.dates[i]);
		// Outside the snow season a near-zero reading is normal; show the season's April 1 peak beside it.
		if (p.s.key === "snow" && data.dates[i].getMonth() > 4) {
			let a = i;
			while (a >= 0 && data.dates[a].getMonth() !== 3) a--;
			const av = a >= 0 ? p.vals[a] : null;
			if (av !== null && av !== undefined) {
				p.valEl.textContent += ` · Apr 1: ${p.s.fmt(av)}`;
				p.valEl.title = `${fmtMonthLong(data.dates[i])}. Snow melts by summer; the April 1 reading that year was ${p.s.fmt(av)} of average.`;
			}
		}
	}

	store.subscribe((s, changed) => {
		if (changed.includes("selected")) draw(parts[2]);
		if (changed.includes("dateIndex")) parts.forEach(place);
	});
	const ro = new ResizeObserver(() => parts.forEach(draw));
	parts.forEach((p) => ro.observe(p.svg.node()));
	// Called once the 3D terrain is built, when river profiles become available.
	return { redraw: () => draw(parts[2]) };
}
