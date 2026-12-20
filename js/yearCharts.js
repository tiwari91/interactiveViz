// Two water-year charts under the Analysis grid, both linked to the timeline:
//   - Drought years compared: statewide % full through this water year against the drought
//     water years 2014, 2015, 2021 and 2022 and the average of every water year on record.
//   - Snowpack by Sierra section: North, Central and South % of the April 1 average through the
//     water year of the timeline's month, with the statewide figure and the record's median.
// A California water year runs October to September and is named for the year it ends in.
import { fmtMonth, fmtPct } from "./scales.js";

const d3 = window.d3;
const SLOTS = [ "Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep" ];
export const DROUGHT_YEARS = [ 2014, 2015, 2021, 2022 ];

export const waterYearOf = (d) => (d.getMonth() >= 9 ? d.getFullYear() + 1 : d.getFullYear());
export const slotOf = (d) => (d.getMonth() + 3) % 12;

// For each water year on record: its 12 values (null where there is none) and the timeline index of each slot.
export function byWaterYear(data, values) {
	const years = new Map();
	data.dates.forEach((d, i) => {
		const wy = waterYearOf(d);
		if (!years.has(wy)) years.set(wy, { wy, v: new Array(12).fill(null), idx: new Array(12).fill(-1) });
		const y = years.get(wy);
		const v = values[i];
		y.v[slotOf(d)] = v === undefined ? null : v;
		y.idx[slotOf(d)] = i;
	});
	return years;
}

// Mean of each slot over the given years (null where fewer than `min` years have a value).
export function slotMean(years, min = 3) {
	return SLOTS.map((_, k) => {
		const vals = years.map((y) => y.v[k]).filter((v) => v !== null);
		return vals.length >= min ? d3.mean(vals) : null;
	});
}

function frame(box, title, sub) {
	box.innerHTML = `
		<div class="chart-head"><h3 class="panel-title">${title}</h3><span class="chart-val num js-val"></span></div>
		<p class="chart-sub">${sub}</p>
		<div class="yc-keys js-keys" role="group"></div>
		<div class="yc-plot"><svg class="yc-svg" role="img"></svg><div class="yc-tip" hidden></div></div>
		<details class="yc-table"><summary>Show as a table</summary><div class="js-table"></div></details>`;
	return {
		svg: d3.select(box.querySelector("svg")),
		tip: box.querySelector(".yc-tip"),
		keys: box.querySelector(".js-keys"),
		val: box.querySelector(".js-val"),
		table: box.querySelector(".js-table"),
	};
}

// Shared drawing: axes, lines with labels at their last point, a crosshair with a tooltip on
// hover, and click to move the timeline to that month of the highlighted water year.
function plot(f, { series, yMax, yFmt, ref, refLabel, jumpYear, store, data, ariaLabel, labelAt = "end" }) {
	const node = f.svg.node();
	const w = Math.max(280, node.clientWidth || 520);
	const h = 220;
	const m = { l: 38, r: labelAt === "peak" ? 16 : 74, t: 10, b: 22 };
	f.svg.attr("viewBox", `0 0 ${w} ${h}`).attr("aria-label", ariaLabel).selectAll("*").remove();
	const x = d3.scaleLinear().domain([ 0, 11 ]).range([ m.l, w - m.r ]);
	const y = d3.scaleLinear().domain([ 0, yMax ]).nice(4).range([ h - m.b, m.t ]);
	const ax = f.svg.append("g").attr("class", "chart-axis");
	y.ticks(4).forEach((t) => {
		ax.append("line").attr("x1", m.l).attr("x2", w - m.r).attr("y1", y(t)).attr("y2", y(t));
		ax.append("text").attr("x", m.l - 5).attr("y", y(t) + 3).attr("text-anchor", "end").text(yFmt(t));
	});
	SLOTS.forEach((s, k) => ax.append("text").attr("x", x(k)).attr("y", h - 6).attr("text-anchor", "middle").text(s));
	if (ref !== undefined) {
		f.svg.append("line").attr("class", "chart-ref").attr("x1", m.l).attr("x2", w - m.r).attr("y1", y(ref)).attr("y2", y(ref));
		if (refLabel) f.svg.append("text").attr("class", "yc-ref-label").attr("x", m.l + 4).attr("y", y(ref) - 4).text(refLabel);
	}
	const line = d3.line().defined((v) => v !== null).x((_, k) => x(k)).y((v) => y(v)).curve(d3.curveMonotoneX);
	// Faint lines first, the highlighted ones on top.
	const order = [ ...series ].sort((a, b) => (a.faint ? 0 : 1) - (b.faint ? 0 : 1) || (a.top ? 1 : 0) - (b.top ? 1 : 0));
	const labels = [];
	for (const s of order) {
		if (s.hidden) continue;
		f.svg.append("path").attr("class", `yc-line ${s.cls}`).attr("d", line(s.v)).attr("data-series", s.key);
		if (s.faint) continue;
		const last = s.v.reduce((a, v, k) => (v !== null ? k : a), -1);
		if (last < 0) continue;
		if (last < 11 || s.dot) f.svg.append("circle").attr("class", `yc-end ${s.cls}`).attr("r", 4).attr("cx", x(last)).attr("cy", y(s.v[last]));
		if (labelAt === "peak") {
			// Snow lines all end near zero in summer, so each is named above its highest point.
			const k = s.v.reduce((a, v, j) => (v !== null && (a < 0 || v > s.v[a]) ? j : a), -1);
			labels.push({ s, x: x(k), y: y(s.v[k]) - 9, anchor: "middle" });
		} else labels.push({ s, x: x(last) + 7, y: y(s.v[last]), anchor: "start" });
	}
	// Labels nudged apart so they never sit on each other (peak labels move up, end labels down).
	const up = labelAt === "peak";
	labels.sort((a, b) => (up ? b.y - a.y : a.y - b.y));
	for (let k = 1; k < labels.length; k++) {
		for (let j = 0; j < k; j++) {
			const a = labels[j], b = labels[k];
			if (Math.abs(a.x - b.x) < 62 && Math.abs(b.y - a.y) < 12) b.y = up ? a.y - 12 : a.y + 12;
		}
	}
	for (const l of labels) f.svg.append("text").attr("class", `yc-label ${l.s.cls}`).attr("x", l.x).attr("y", l.y + 3).attr("text-anchor", l.anchor).text(l.s.label);
	f.svg.attr("data-lines", labels.length);

	// Crosshair and tooltip.
	const hair = f.svg.append("line").attr("class", "yc-hair").attr("y1", m.t).attr("y2", h - m.b).attr("visibility", "hidden");
	const hit = f.svg.append("rect").attr("class", "chart-hit").attr("x", m.l - 10).attr("y", 0).attr("width", w - m.l - m.r + 20).attr("height", h);
	const slotAt = (ev) => {
		const r = node.getBoundingClientRect();
		const px = ((ev.clientX - r.left) / r.width) * w;
		return Math.max(0, Math.min(11, Math.round(x.invert(px))));
	};
	hit.on("pointermove", (ev) => {
		const k = slotAt(ev);
		hair.attr("x1", x(k)).attr("x2", x(k)).attr("visibility", "visible");
		const rows = series.filter((s) => !s.hidden && !s.faint).map((s) => `<tr><td><i class="yc-sw ${s.cls}"></i>${s.label}</td><td class="num">${s.v[k] === null ? "—" : yFmt(s.v[k])}</td></tr>`).join("");
		f.tip.innerHTML = `<strong>${SLOTS[k]}${jumpYear ? `, water year ${jumpYear}` : ""}</strong><table>${rows}</table>`;
		f.tip.hidden = false;
		const left = (x(k) / w) * node.clientWidth;
		// The tooltip sits on the far side of the crosshair from the middle, so it covers less of the lines.
		const tw = f.tip.offsetWidth;
		const want = left > node.clientWidth / 2 ? left - tw - 12 : left + 12;
		f.tip.style.left = `${Math.min(node.clientWidth - tw - 4, Math.max(4, want))}px`;
	}).on("pointerleave", () => {
		hair.attr("visibility", "hidden");
		f.tip.hidden = true;
	}).on("click", (ev) => {
		if (!jumpYear) return;
		const k = slotAt(ev);
		const i = data.dates.findIndex((d) => waterYearOf(d) === jumpYear && slotOf(d) === k);
		if (i >= 0) store.set({ dateIndex: i, playing: false });
	});
	return { x, y, top: m.t, bottom: h - m.b };
}

function tableHtml(series, fmt) {
	const shown = series.filter((s) => !s.hidden && !s.faint);
	return `<table><thead><tr><th></th>${SLOTS.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${shown.map((s) => `<tr><th>${s.label}</th>${s.v.map((v) => `<td class="num">${v === null ? "—" : fmt(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

export function createYearCharts(el, data, store) {
	const wrap = document.createElement("div");
	wrap.className = "charts-wide";
	wrap.innerHTML = `<div class="chart yc" data-chart="drought-years"></div><div class="chart yc" data-chart="snow-regions"></div>`;
	el.appendChild(wrap);

	// ---- Drought years compared ----
	const dBox = wrap.querySelector("[data-chart=drought-years]");
	const pctYears = byWaterYear(data, data.totals.map((t) => (t.reporting ? t.pct : null)));
	const all = [ ...pctYears.values() ];
	const latestWY = waterYearOf(data.dates[data.dates.length - 1]);
	// The average uses complete water years only, so a year in progress does not tilt it.
	const complete = all.filter((y) => y.v.every((v) => v !== null));
	const avg = slotMean(complete);
	const avgSpan = complete.length ? `${complete[0].wy}–${String(complete[complete.length - 1].wy).slice(2)}` : "";
	const df = frame(dBox, "Drought years compared, statewide % full",
		`End-of-month storage, October to September, this water year against the drought years and the average of water years ${avgSpan} (${complete.length} years). Click to move the timeline.`);
	const shownYears = new Set(DROUGHT_YEARS.filter((y) => pctYears.has(y)));
	df.keys.setAttribute("aria-label", "Drought years shown");
	df.keys.innerHTML = [ ...shownYears ].map((y) => `<button type="button" class="yc-key wy-${y}" data-year="${y}" aria-pressed="true"><i class="yc-sw wy-${y}"></i>${y}</button>`).join("")
		+ `<span class="yc-key-static"><i class="yc-sw yc-avg"></i>Average</span><span class="yc-key-static"><i class="yc-sw yc-now"></i>This water year</span>`;
	df.keys.addEventListener("click", (e) => {
		const b = e.target.closest("button[data-year]");
		if (!b) return;
		const yv = +b.dataset.year;
		if (shownYears.has(yv)) shownYears.delete(yv);
		else shownYears.add(yv);
		b.setAttribute("aria-pressed", String(shownYears.has(yv)));
		drawDrought();
	});

	function drawDrought() {
		const i = store.get().dateIndex;
		const selWY = waterYearOf(data.dates[i]);
		const series = [];
		for (const y of all) {
			if (y.wy === latestWY || y.wy === selWY || DROUGHT_YEARS.includes(y.wy)) continue;
			series.push({ key: `wy${y.wy}`, label: `WY ${y.wy}`, v: y.v, cls: "yc-faint", faint: true });
		}
		series.push({ key: "avg", label: "Average", v: avg, cls: "yc-avg", dot: false });
		for (const wy of DROUGHT_YEARS) {
			if (!pctYears.has(wy)) continue;
			series.push({ key: `wy${wy}`, label: String(wy), v: pctYears.get(wy).v, cls: `wy-${wy}`, hidden: !shownYears.has(wy) });
		}
		if (selWY !== latestWY && !DROUGHT_YEARS.includes(selWY)) {
			series.push({ key: "sel", label: `${selWY} (timeline)`, v: pctYears.get(selWY).v, cls: "yc-sel", top: true });
		}
		series.push({ key: "now", label: `${latestWY} (now)`, v: pctYears.get(latestWY).v, cls: "yc-now", top: true, dot: true });
		plot(df, {
			series, yMax: 1, yFmt: (v) => fmtPct(v), store, data, jumpYear: selWY,
			ariaLabel: `Statewide reservoir storage, % of capacity, by month of the water year: water year ${latestWY} so far against ${[ ...shownYears ].join(", ")} and the average.`,
		});
		const nowV = pctYears.get(latestWY).v;
		const k = nowV.reduce((a, v, j) => (v !== null ? j : a), -1);
		if (k >= 0) {
			const vs = DROUGHT_YEARS.filter((wy) => pctYears.get(wy)?.v[k] !== null && pctYears.get(wy)?.v[k] !== undefined).map((wy) => `${wy} ${fmtPct(pctYears.get(wy).v[k])}`);
			df.val.textContent = `${fmtPct(nowV[k])} · ${SLOTS[k]} ${latestWY - (k < 3 ? 1 : 0)}`;
			df.val.title = `End of ${SLOTS[k]}: this water year ${fmtPct(nowV[k])}, average ${fmtPct(avg[k])}; ${vs.join(", ")}`;
		}
		df.table.innerHTML = tableHtml(series, fmtPct);
	}

	// ---- Snowpack by Sierra section ----
	const sBox = wrap.querySelector("[data-chart=snow-regions]");
	const sf = frame(sBox, "Snowpack by Sierra section, % of April 1 average",
		"Snow-pillow reading on the 1st of each month in the timeline's water year. April 1 is the usual peak; 100% there is an average year. Click to move the timeline.");
	sf.keys.setAttribute("aria-label", "Snowpack lines");
	sf.keys.innerHTML = `<span class="yc-key-static"><i class="yc-sw sn-north"></i>North</span><span class="yc-key-static"><i class="yc-sw sn-central"></i>Central</span><span class="yc-key-static"><i class="yc-sw sn-south"></i>South</span><span class="yc-key-static"><i class="yc-sw sn-state"></i>Statewide</span><span class="yc-key-static"><i class="yc-sw yc-avg"></i>Median statewide</span>`;
	const snowYears = {};
	for (const key of [ "north", "central", "south", "statewide" ]) snowYears[key] = byWaterYear(data, data.snow[key] ?? []);
	// The median of each month's statewide value over the complete snow seasons on record.
	const stateAll = [ ...snowYears.statewide.values() ].filter((y) => y.v.slice(0, 10).every((v) => v !== null));
	const median = SLOTS.map((_, k) => {
		const vals = stateAll.map((y) => y.v[k]).filter((v) => v !== null);
		return vals.length >= 3 ? d3.median(vals) : null;
	});

	function drawSnow() {
		if (!data.snow.loaded) {
			sf.svg.selectAll("*").remove();
			sf.val.textContent = "No data";
			sBox.querySelector(".chart-sub").textContent = "The snowpack file could not be loaded, so this chart is empty.";
			return;
		}
		const i = store.get().dateIndex;
		const wy = waterYearOf(data.dates[i]);
		const get = (key) => snowYears[key].get(wy)?.v ?? new Array(12).fill(null);
		const series = [
			{ key: "median", label: "Median", v: median, cls: "yc-avg" },
			{ key: "north", label: "North", v: get("north"), cls: "sn-north" },
			{ key: "central", label: "Central", v: get("central"), cls: "sn-central" },
			{ key: "south", label: "South", v: get("south"), cls: "sn-south" },
			{ key: "state", label: "Statewide", v: get("statewide"), cls: "sn-state", top: true },
		];
		// Plotted as fractions so the axis reads like the storage chart (1 = 100%).
		const frac = series.map((q) => ({ ...q, v: q.v.map((v) => (v === null ? null : v / 100)) }));
		const hi = d3.max(frac.flatMap((q) => q.v.filter((v) => v !== null))) ?? 1;
		const sc = plot(sf, {
			series: frac, yMax: Math.max(1.2, hi * 1.18), yFmt: (v) => `${Math.round(v * 100)}%`, ref: 1, refLabel: "April 1 average", store, data, jumpYear: wy, labelAt: "peak",
			ariaLabel: `Snowpack as % of the April 1 average, North, Central and South Sierra and statewide, water year ${wy}.`,
		});
		const k = slotOf(data.dates[i]);
		const v = (key) => get(key)[k];
		const f = (x) => (x === null ? "no data" : `${Math.round(x)}%`);
		sf.val.textContent = `${f(v("statewide"))} · ${d3.timeFormat("%b")(data.dates[i])} 1, ${data.dates[i].getFullYear()}`;
		sf.val.title = `${fmtMonth(data.dates[i])}, 1st of the month: North ${f(v("north"))}, Central ${f(v("central"))}, South ${f(v("south"))}`;
		sf.table.innerHTML = tableHtml(frac, (x) => `${Math.round(x * 100)}%`);
		// The timeline's month: a line, and a dot on each line of this water year.
		const g = sf.svg.insert("g", ".chart-hit").attr("class", "yc-now-dots");
		g.append("line").attr("class", "yc-at").attr("x1", sc.x(k)).attr("x2", sc.x(k)).attr("y1", sc.top).attr("y2", sc.bottom);
		for (const q of frac.slice(1)) {
			if (q.v[k] !== null) g.append("circle").attr("class", `yc-mark ${q.cls}`).attr("r", 3.2).attr("cx", sc.x(k)).attr("cy", sc.y(q.v[k]));
		}
	}

	let lastWY = null;
	store.subscribe((s, changed) => {
		if (!changed.includes("dateIndex")) return;
		const wy = waterYearOf(data.dates[s.dateIndex]);
		drawSnow();
		if (wy !== lastWY) drawDrought();
		lastWY = wy;
	});
	const ro = new ResizeObserver(() => { drawDrought(); drawSnow(); });
	ro.observe(wrap);
	drawDrought();
	drawSnow();
	lastWY = waterYearOf(data.dates[store.get().dateIndex]);
	return { drawDrought, drawSnow };
}
