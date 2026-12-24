// Detail card for a selected reservoir: dam type, numbers and its own storage history.
import { pctAt, ofAvgAt } from "./data.js";
import { markColor, fmtAF, fmtPct, fmtMonth } from "./scales.js";
import { DAM_TYPES, damTypeOf } from "./three/damTypes.js";
import { reservoirNotes } from "./tooltip.js";
import { waterFrom } from "./waterFrom.js";
import { createDamScene } from "./damScene.js";
import { exportReservoirCSV } from "./research.js";

const d3 = window.d3;
// The dams that 3D shows on surveyed land, and the level (metres) below which the lake bottom is estimated.
const landNote = (m) => `In 3D: land and lake outline from the U.S. Geological Survey (3DEP, NHD), at true scale with no vertical exaggeration. The lake bottom below ${m} m is estimated; trees are placed by rule. Roads from the U.S. Census Bureau; the houses show how built-up each block is, they are not real single houses.`;
const LAND_NOTE = { SHA: landNote(312), FOL: landNote(121), ORO: landNote(205), CLE: landNote(714), NML: landNote(281), DNP: landNote(235), BER: landNote(131) };

// What the stored water would mean for homes. The California Department of Water Resources (California Water
// Watch) says that one acre-foot serves two families of four for a year; the state's other agencies say one to
// two homes, so the answer is kept to two digits.
const HOMES_PER_AF = 2;
export function homesText(af) {
	const homes = af * HOMES_PER_AF;
	if (!(homes >= 1000)) return null;
	const n = +homes.toPrecision(2);
	return n >= 1e6 ? `${+(n / 1e6).toFixed(1)} million` : d3.format(",.0f")(n);
}
const HOMES_SOURCE = `Two families of four per acre-foot (<a href="https://cww.water.ca.gov/yearly-summary" target="_blank" rel="noopener">California DWR</a>). In fact it is shared: statewide farms use about 42%, rivers and nature 47%, cities 11% (<a href="https://cww.water.ca.gov/water-use" target="_blank" rel="noopener">DWR</a>).`;

export function createDetailCard(stage, data, store, sound) {
	const el = document.createElement("section");
	el.className = "detail-card";
	el.hidden = true;
	el.setAttribute("aria-live", "polite");
	el.setAttribute("aria-label", "Reservoir details");
	el.innerHTML = `
		<button type="button" class="detail-close" aria-label="Close details">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
		</button>
		<p class="detail-kicker"></p>
		<h3 class="detail-title"></h3>
		<p class="detail-made" hidden>In 3D: lake bottom estimated; houses and trees placed by rule, not real ones.</p>
		<svg class="detail-dam" role="img"></svg>
		<dl class="detail-grid"></dl>
		<p class="detail-from"></p>
		<div class="detail-homes"><p class="js-homes"></p><p class="detail-homes-source"></p></div>
		<svg class="detail-spark" role="slider" tabindex="0" aria-label="Storage history; click or drag to jump to any month"></svg>
		<div class="detail-sound">
			<span class="detail-sound-label">Dam sound</span>
			<span class="detail-meter" aria-hidden="true"><span></span></span>
			<span class="num detail-sound-val"></span>
			<button type="button" class="detail-listen" aria-pressed="false">Listen</button>
		</div>
		<div class="detail-nav">
			<button type="button" class="detail-step" data-dir="-1" aria-label="Previous reservoir">‹ Prev</button>
			<button type="button" class="detail-share" aria-label="Copy link to this reservoir">Copy link</button>
			<button type="button" class="detail-csv" aria-label="Download monthly CSV for this reservoir">CSV</button>
			<button type="button" class="detail-step" data-dir="1" aria-label="Next reservoir">Next ›</button>
		</div>
		<p class="detail-note"></p>`;
	stage.appendChild(el);
	el.querySelector(".detail-homes-source").innerHTML = HOMES_SOURCE;
	const drawScene = createDamScene(el.querySelector(".detail-dam"));
	el.querySelector(".detail-close").addEventListener("click", () => store.set({ selected: null }));
	const orderedIds = [ ...data.reservoirs ].filter((r) => r.hasData).sort((a, b) => b.capacity - a.capacity).map((r) => r.id);
	el.querySelectorAll(".detail-step").forEach((btn) => btn.addEventListener("click", () => {
		const cur = store.get().selected;
		const idx = orderedIds.indexOf(cur);
		if (idx < 0) return;
		const next = orderedIds[(idx + +btn.dataset.dir + orderedIds.length) % orderedIds.length];
		store.set({ selected: next });
	}));
	const shareBtn = el.querySelector(".detail-share");
	let shareTimer = null;
	shareBtn.addEventListener("click", async () => {
		const s = store.get();
		const u = new URL(location.href);
		u.searchParams.set("mode", s.mode);
		u.searchParams.set("month", data.months[s.dateIndex]);
		if (s.selected) u.searchParams.set("res", s.selected);
		try { await navigator.clipboard.writeText(u.toString()); } catch (e) { /* clipboard optional */ }
		shareBtn.textContent = "Copied";
		clearTimeout(shareTimer);
		shareTimer = setTimeout(() => { shareBtn.textContent = "Copy link"; }, 1400);
	});
	el.querySelector(".detail-csv").addEventListener("click", () => {
		const r = data.byId.get(store.get().selected);
		if (r) exportReservoirCSV(data, r);
	});
	// Scrubbable sparkline: click or drag across the 15-year chart to jump the timeline to that month.
	const sparkEl = el.querySelector(".detail-spark");
	let scrubbing = false;
	const jumpSpark = (e) => {
		const rect = sparkEl.getBoundingClientRect();
		if (!rect.width) return;
		const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
		const idx = Math.round(frac * (data.dates.length - 1));
		if (idx !== store.get().dateIndex) store.set({ dateIndex: idx, playing: false });
	};
	sparkEl.addEventListener("pointerdown", (e) => {
		scrubbing = true;
		sparkEl.setPointerCapture?.(e.pointerId);
		jumpSpark(e);
	});
	sparkEl.addEventListener("pointermove", (e) => { if (scrubbing) jumpSpark(e); });
	sparkEl.addEventListener("pointerup", () => { scrubbing = false; });
	sparkEl.addEventListener("pointercancel", () => { scrubbing = false; });
	const listen = el.querySelector(".detail-listen");
	listen.addEventListener("click", async () => {
		const id = store.get().selected;
		if (!id) return;
		if (sound.audio.solo === id) sound.audio.setSolo(null);
		else {
			await sound.turnOn();
			sound.audio.setSolo(id);
		}
		renderSound(store.get());
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !el.hidden) store.set({ selected: null });
	});

	function render({ selected, dateIndex }) {
		const r = selected && data.byId.get(selected);
		el.hidden = !r;
		if (!r) return;
		const pct = pctAt(r, dateIndex);
		const storage = r.series[dateIndex];
		const kind = r.floodControl ? " · flood control" : "";
		el.querySelector(".detail-kicker").textContent = `${DAM_TYPES[damTypeOf(r)]}${kind} · ${r.county} County`;
		el.querySelector(".detail-title").textContent = r.name;
		// (said in full, with the sources, in the note at the end of the card)
		el.querySelector(".detail-made").hidden = !LAND_NOTE[r.id];
		drawScene(data, r, dateIndex);
		el.querySelector(".detail-grid").innerHTML = `
			<div><dt>Full</dt><dd class="num js-full">${fmtPct(pct)}</dd></div>
			<div><dt>Storage</dt><dd class="num">${fmtAF(storage)}</dd></div>
			<div><dt>Capacity</dt><dd class="num">${fmtAF(r.capacity)}</dd></div>
			<div><dt>Built</dt><dd class="num">${r.yearBuilt}</dd></div>
			${ofAvgAt(data, r, dateIndex) === null ? "" : `<div><dt>Of ${d3.timeFormat("%b")(data.dates[dateIndex])} avg</dt><dd class="num js-ofavg">${fmtPct(ofAvgAt(data, r, dateIndex))}</dd></div>`}`;
		const from = waterFrom(r.id);
		el.querySelector(".detail-from").hidden = !from;
		el.querySelector(".detail-from").textContent = from ? `Water comes from ${from}.` : "";
		const homes = storage === null ? null : homesText(storage);
		el.querySelector(".detail-homes").hidden = !homes;
		if (homes) el.querySelector(".js-homes").textContent = `Enough for about ${homes} homes for a year, if all of it went to homes.`;
		const y = d3.timeFormat("%Y");
		const range = `${y(data.dates[0])}–${y(data.dates[data.dates.length - 1])}`;
		const notes = reservoirNotes(data, r, dateIndex);
		if (r.hasData) {
			// Compute calendar-month percentile rank and historical record low for immediate hydrologic context.
			const cm = data.calMonth[dateIndex];
			const sameM = r.series.filter((v, k) => v !== null && data.calMonth[k] === cm);
			let rankNote = "";
			if (storage !== null && sameM.length >= 4) {
				const below = sameM.filter((v) => v <= storage).length;
				const pctRank = Math.round((below / sameM.length) * 100);
				const ord = pctRank % 100 >= 11 && pctRank % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[pctRank % 10] || "th";
				rankNote = ` ${pctRank}${ord} percentile for ${d3.timeFormat("%B")(data.dates[dateIndex])}.`;
			}
			let minV = Infinity, minI = -1;
			r.series.forEach((v, k) => { if (v !== null && v < minV) { minV = v; minI = k; } });
			const recNote = minI >= 0 ? ` Record low: ${fmtPct(minV / r.capacity)} (${fmtMonth(data.dates[minI])}).` : "";
			notes.unshift(`${fmtMonth(data.dates[dateIndex])}.${rankNote}${recNote} Line shows storage as % of capacity, ${range}.`);
		}
		if (r.capacity !== r.capacity2016) notes.push(`Capacity from ${r.capacitySource}.`);
		if (r.note && !r.floodControl) notes.push(r.note);
		// (js/three/site.js)
		if (LAND_NOTE[r.id]) notes.push(LAND_NOTE[r.id]);
		el.querySelector(".detail-note").textContent = notes.join(" ");
		drawSpark(r, dateIndex);
		renderSound({ selected, dateIndex });
	}

	// How loud this dam's voice is this month (storage, size and release), 0-100.
	function renderSound({ selected, dateIndex }) {
		const v = selected && sound.release.voicesAt(dateIndex).get(selected);
		if (!v) return;
		const pct = Math.round(v.level * 100);
		el.querySelector(".detail-meter span").style.width = `${pct}%`;
		el.querySelector(".detail-meter").classList.toggle("spill", v.spill > 0.05);
		el.querySelector(".detail-sound-val").textContent = v.spill > 0.05 ? `${pct} · spilling` : String(pct);
		const on = sound.audio.solo === selected;
		listen.setAttribute("aria-pressed", String(on));
		listen.textContent = on ? "Stop" : "Listen";
		listen.setAttribute("aria-label", on ? "Stop listening to this dam" : "Listen to this dam on its own");
	}

	function drawSpark(r, i) {
		const svg = d3.select(el.querySelector(".detail-spark"));
		// (a hidden card measures 0 wide: fall back to a normal width instead of a negative one)
		const w = Math.round(el.querySelector(".detail-spark").getBoundingClientRect().width) || (el.clientWidth > 64 ? el.clientWidth - 32 : 240);
		const h = 64;
		svg.attr("viewBox", `0 0 ${w} ${h}`).attr("width", w).attr("height", h);
		svg.selectAll("*").remove();
		const x = d3.scaleTime().domain(d3.extent(data.dates)).range([ 0, w ]);
		const y = d3.scaleLinear().domain([ 0, 1.05 ]).range([ h - 12, 11 ]);
		const pts = r.series.map((v, k) => ({ d: data.dates[k], p: v === null ? null : Math.min(1.05, v / r.capacity) }));
		const line = d3.line().defined((d) => d.p !== null).x((d) => x(d.d)).y((d) => y(d.p)).curve(d3.curveMonotoneX);
		const area = d3.area().defined((d) => d.p !== null).x((d) => x(d.d)).y0(h - 12).y1((d) => y(d.p)).curve(d3.curveMonotoneX);
		if (data.droughtPeriods?.length) {
			data.droughtPeriods.forEach((dp) => {
				if (!dp.start || !dp.end) return;
				const x0 = Math.max(0, x(dp.start));
				const x1 = Math.min(w, x(dp.end));
				if (x1 > x0) svg.append("rect").attr("class", "chart-drought-band").attr("x", x0).attr("y", 11).attr("width", x1 - x0).attr("height", h - 23);
			});
		}
		svg.append("line").attr("class", "spark-full").attr("x1", 0).attr("x2", w).attr("y1", y(1)).attr("y2", y(1));
		// Seasonal average for each calendar month (reported values only), as a share of capacity.
		const avgPts = r.avgByMonth ? data.dates.map((d, k) => { const a = r.avgByMonth[data.calMonth[k]]; return { d, p: a ? Math.min(1.05, a / r.capacity) : null }; }) : [];
		if (avgPts.some((q) => q.p !== null)) svg.append("path").attr("class", "spark-avg").attr("d", line(avgPts));
		svg.append("text").attr("class", "spark-cap").attr("x", w - 1).attr("y", y(1) - 3).attr("text-anchor", "end").text("capacity");
		svg.append("path").attr("class", "spark-area").attr("d", area(pts));
		svg.append("path").attr("class", "spark-line").attr("d", line(pts));
		const cur = pts[i];
		svg.append("line").attr("class", "spark-now").attr("x1", x(cur.d)).attr("x2", x(cur.d)).attr("y1", 0).attr("y2", h - 12);
		if (cur.p !== null) svg.append("circle").attr("cx", x(cur.d)).attr("cy", y(cur.p)).attr("r", 3.5).attr("fill", markColor(r, cur.p));
		// Year labels spaced to fit: every 2, 3 or 5 years depending on width.
		const years = d3.timeYear.range(d3.timeYear.ceil(data.dates[0]), data.dates[data.dates.length - 1]);
		const every = [ 1, 2, 3, 5, 10 ].find((k) => (years.length / k) * 34 <= w) ?? 10;
		svg.selectAll(".yr").data(years.filter((d) => d.getFullYear() % every === 0)).join("text").attr("class", "spark-year")
			.attr("x", (d) => x(d)).attr("y", h - 1).attr("text-anchor", "middle").text(d3.timeFormat("%Y"));
	}

	store.subscribe((s, changed) => {
		if (changed.includes("selected") || (changed.includes("dateIndex") && s.selected)) render(s);
	});
	return { el };
}
