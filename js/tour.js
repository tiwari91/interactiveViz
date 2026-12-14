// Guided tour: stops through the record, each moving the timeline (and in 3D the camera) and telling
// what happened in plain words. Every number in the text comes from the data at that stop, and the
// stops themselves are found in the data (the lowest months, the snow low), so a data refresh keeps
// the tour true. Back / Next, the arrow keys and Escape move through it.
import { fmtPct, fmtMonthLong } from "./scales.js";
import { keyEvents } from "./insights.js";
import { storageOutlook } from "./forecast.js";

const d3 = window.d3;

function stopsFor(data) {
	const at = (m) => data.months.indexOf(m);
	const ev = Object.fromEntries(keyEvents(data).map((e) => [ e.id, e ]));
	const t = (i) => data.totals[i];
	const avg = (i) => (t(i).ofAvg ? `, ${fmtPct(t(i).ofAvg)} of the usual level for ${d3.timeFormat("%B")(data.dates[i])}` : "");
	const snow = (i) => data.snow?.statewide?.[i];
	const wet = (i) => (data.precip?.loaded ? data.precip.series.sierra.wytd[i] : null);
	const wetText = (i) => {
		const w = wet(i);
		return w === null || w === undefined ? "" : ` Rain and snow in the Sierra since October: ${Math.round(w)}% of average.`;
	};
	const lowestBig = (i) => data.tracked.filter((r) => r.capacity >= 1e6 && r.series[i] !== null)
		.sort((a, b) => a.series[i] / a.capacity - b.series[i] / b.capacity)[0] || null;
	const out = [];
	out.push({
		i: 0, r: null, title: "Where the story starts",
		text: () => `${fmtMonthLong(data.dates[0])}. The ${data.tracked.length} tracked reservoirs held ${fmtPct(t(0).pct)} of their capacity${avg(0)}. The winter before was wet, and nobody knew the next four would be some of the driest on record.`,
	});
	if (ev["low-2015"]) {
		const i = ev["low-2015"].i, r = lowestBig(i);
		out.push({
			i, r, title: "The 2012–16 drought hits bottom",
			text: () => `${fmtMonthLong(data.dates[i])}: statewide storage fell to ${fmtPct(t(i).pct)}${avg(i)}. ${t(i).low} of ${t(i).reporting} reservoirs were under 40% full.${r ? ` ${r.name} was at ${fmtPct(r.series[i] / r.capacity)}.` : ""}${wetText(i)}`,
		});
	}
	if (ev["snow-low"]) {
		const i = ev["snow-low"].i;
		out.push({
			i, r: null, title: "The snow that did not come",
			text: () => `April 1 is when the Sierra snowpack usually peaks, and its melt fills the lakes through summer. On ${fmtMonthLong(data.dates[i])} 1 it was ${Math.round(snow(i))}% of average, the lowest on the page.${data.months[i] === "2015-04" ? " That month the governor ordered the first mandatory statewide water cuts." : ""}`,
		});
	}
	const oroI = at("2017-02"), oro = data.byId.get("ORO");
	if (oroI >= 0) {
		out.push({
			i: oroI, r: oro && oro.hasData ? oro : null, title: "Too much water: Oroville, 2017",
			text: () => `${fmtMonthLong(data.dates[oroI])}. One wet winter refilled the state: storage was back to ${fmtPct(t(oroI).pct)}. Oroville was so full that its spillway broke, and nearly 190,000 people downstream were told to leave.${wetText(oroI)}`,
		});
	}
	if (ev["low-2022"]) {
		const i = ev["low-2022"].i, r = lowestBig(i);
		out.push({
			i, r, title: "Drought again: 2020–22",
			text: () => `${fmtMonthLong(data.dates[i])}: down to ${fmtPct(t(i).pct)}${avg(i)}, with ${t(i).low} reservoirs under 40% full.${r ? ` ${r.name} fell to ${fmtPct(r.series[i] / r.capacity)}.` : ""}${wetText(i)}`,
		});
	}
	if (ev["ar-2023"]) {
		const i0 = ev["ar-2023"].i;
		let i = i0;
		for (let k = i0; k < Math.min(data.months.length, i0 + 6); k++) if (t(k).pct > t(i).pct) i = k;
		const peakSnow = ev["snow-high"] ? Math.round(snow(ev["snow-high"].i)) : null;
		out.push({
			i, r: null, title: "Atmospheric rivers, 2023",
			text: () => `A run of winter storms ended the drought in a few months. By ${fmtMonthLong(data.dates[i])} storage was ${fmtPct(t(i).pct)}${avg(i)}${peakSnow ? `, and the snowpack had reached ${peakSnow}% of average` : ""}.`,
		});
	}
	out.sort((a, b) => a.i - b.i);   // (the stops come from different searches: put them in time order)
	const last = data.months.length - 1;
	const o = storageOutlook(data);
	out.push({
		i: last, r: null, title: "Where we are now",
		text: () => {
			let s = `${fmtMonthLong(data.dates[last])}, the latest month: ${fmtPct(t(last).pct)} full${avg(last)}.${wetText(last)}`;
			if (o) {
				const e = o.steps[o.steps.length - 1];
				s += ` If the coming months go the way past years did, storage would be about ${fmtPct(e.median)} by ${fmtMonthLong(e.date)} (likely ${fmtPct(e.lo)} to ${fmtPct(e.hi)}). That is an outlook from the record, not a weather forecast.`;
			}
			return s;
		},
	});
	return out;
}

export function createTour(stage, data, store, views) {
	const stops = stopsFor(data);
	let el = null;
	let k = 0;

	function go(n) {
		k = Math.max(0, Math.min(stops.length - 1, n));
		const s = stops[k];
		store.set({ dateIndex: s.i, playing: false, selected: s.r ? s.r.id : null });
		if (!s.r) views[store.get().mode]?.resetView?.();
		el.querySelector(".tour-step").textContent = `Stop ${k + 1} of ${stops.length}`;
		el.querySelector(".tour-title").textContent = s.title;
		el.querySelector(".tour-text").textContent = s.text();
		el.querySelector(".tour-back").disabled = k === 0;
		el.querySelector(".tour-next").textContent = k === stops.length - 1 ? "Finish" : "Next";
		el.querySelectorAll(".tour-dots i").forEach((d, j) => d.classList.toggle("on", j === k));
		el.dataset.stop = String(k);
	}

	function next() {
		if (k >= stops.length - 1) stop();
		else go(k + 1);
	}

	function onKey(e) {
		if (!el || e.target.closest?.("input, select, textarea")) return;
		if (e.key === "ArrowRight") { e.preventDefault(); next(); }
		else if (e.key === "ArrowLeft") { e.preventDefault(); go(k - 1); }
		else if (e.key === "Escape") stop();
	}

	function start(n = 0) {
		if (!el) {
			el = document.createElement("section");
			el.className = "tour-card";
			el.setAttribute("role", "dialog");
			el.setAttribute("aria-label", "Guided tour");
			el.innerHTML = `
				<div class="tour-head"><span class="tour-step"></span><button type="button" class="tour-close" aria-label="End the tour">&times;</button></div>
				<h2 class="tour-title"></h2>
				<p class="tour-text" aria-live="polite"></p>
				<div class="tour-foot">
					<div class="tour-dots" aria-hidden="true">${stops.map(() => "<i></i>").join("")}</div>
					<button type="button" class="tour-back">Back</button>
					<button type="button" class="tour-next">Next</button>
				</div>`;
			stage.appendChild(el);
			stage.classList.add("touring");
			el.querySelector(".tour-close").addEventListener("click", stop);
			el.querySelector(".tour-back").addEventListener("click", () => go(k - 1));
			el.querySelector(".tour-next").addEventListener("click", next);
			document.addEventListener("keydown", onKey);
		}
		go(n);
		el.querySelector(".tour-next").focus({ preventScroll: true });
	}

	function stop() {
		if (!el) return;
		document.removeEventListener("keydown", onKey);
		stage.classList.remove("touring");
		el.remove();
		el = null;
	}

	return { start, stop, get stops() { return stops; }, get open() { return Boolean(el); }, get at() { return k; } };
}
