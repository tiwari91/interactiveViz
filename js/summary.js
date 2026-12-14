// Side panel: totals over the tracked reservoirs and the largest reservoirs for the current month.
import { pctAt, ofAvgAt } from "./data.js";
import { storageOutlook } from "./forecast.js";
import { markColor, fmtMAF, fmtMonth, fmtPct } from "./scales.js";
import { WATERSHEDS, watershedOf } from "./three/regions.js";

const TOP_N = 8;

export function createSummary(el, data, store, onPick) {
	const excluded = [ ...data.floodControl.map((r) => r.name.replace(/ Dam$/, "")) ];
	const tracked = data.reservoirs.filter((r) => r.hasData && !r.floodControl);
	const outlook = storageOutlook(data);
	let sortBy = "largest";
	let query = "";
	let basin = "all";

	function pickList(dateIndex) {
		const q = query.trim().toLowerCase();
		const inBasin = (r) => basin === "all" || watershedOf(r) === basin;
		if (q) {
			return [ ...data.reservoirs ]
				.filter((r) => inBasin(r) && (r.name.toLowerCase().includes(q) || r.id.toLowerCase().includes(q) || (r.county && r.county.toLowerCase().includes(q))))
				.sort((a, b) => b.capacity - a.capacity);
		}
		if (sortBy === "lowest") {
			return [ ...tracked ]
				.filter((r) => inBasin(r) && pctAt(r, dateIndex) !== null)
				.sort((a, b) => pctAt(a, dateIndex) - pctAt(b, dateIndex))
				.slice(0, TOP_N);
		}
		if (sortBy === "below") {
			return [ ...tracked ]
				.filter((r) => inBasin(r) && ofAvgAt(data, r, dateIndex) !== null)
				.sort((a, b) => ofAvgAt(data, a, dateIndex) - ofAvgAt(data, b, dateIndex))
				.slice(0, TOP_N);
		}
		return [ ...data.reservoirs ].filter(inBasin).sort((a, b) => b.capacity - a.capacity).slice(0, TOP_N);
	}

	el.innerHTML = `
		<div>
			<h3 class="js-state-title"></h3>
			<div class="state-big">
				<div class="big num js-state-pct"></div>
				<div class="fill-gauge js-gauge" role="img">
					<span class="fill-gauge-water"></span>
					<span class="fill-gauge-avg"></span>
				</div>
			</div>
			<div class="sub js-state-sub"></div>
			<div class="sub js-state-avg"></div>
			<div class="sub js-state-delta"></div>
			<div class="sub js-outlook" hidden></div>
		</div>
		<div>
			<h3>Below 40% full</h3>
			<div class="big num js-low"></div>
			<div class="sub js-low-sub"></div>
		</div>
		<div class="snow-stat">
			<h3>Snowpack</h3>
			<div class="big num js-snow"></div>
			<div class="sub js-snow-sub"></div>
		</div>
		<div class="snow-stat precip-stat"${data.precip?.loaded ? "" : " hidden"}>
			<h3>Precipitation</h3>
			<div class="big num js-rain"></div>
			<div class="sub js-rain-sub"></div>
		</div>
		<p class="summary-note span-all js-note"></p>
		<div class="span-all">
			<div class="summary-list-head">
				<h3 class="js-list-title">Largest reservoirs</h3>
				<div class="summary-sort" role="group" aria-label="Sort reservoirs">
					<button type="button" data-sort="largest" aria-pressed="true">Largest</button>
					<button type="button" data-sort="lowest" aria-pressed="false">Lowest</button>
					<button type="button" data-sort="below" aria-pressed="false">vs avg</button>
				</div>
			</div>
			<div class="basin-filter" role="group" aria-label="Filter by watershed">
				${WATERSHEDS.map((w) => `<button type="button" data-basin="${w.id}" aria-pressed="${w.id === "all"}">${w.label}</button>`).join("")}
			</div>
			<p class="basin-stat js-basin-stat" hidden></p>
			<input type="search" class="summary-search js-search" placeholder="Filter by reservoir, county or CDEC ID…" aria-label="Filter reservoirs by name, county, or CDEC ID">
			<ul class="summary-list"></ul>
		</div>`;

	const listEl = el.querySelector(".summary-list");
	const listTitle = el.querySelector(".js-list-title");
	const sortBtns = [ ...el.querySelectorAll(".summary-sort button") ];
	const TITLES = { largest: "Largest reservoirs", lowest: "Lowest % full", below: "Most below average" };
	sortBtns.forEach((b) => b.addEventListener("click", () => {
		sortBy = b.dataset.sort;
		sortBtns.forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
		listTitle.textContent = TITLES[sortBy];
		render(store.get());
	}));
	el.querySelector(".js-search").addEventListener("input", (e) => {
		query = e.target.value;
		listTitle.textContent = query.trim() ? "Matching reservoirs" : TITLES[sortBy];
		render(store.get());
	});
	const basinBtns = [ ...el.querySelectorAll(".basin-filter button") ];
	const basinStat = el.querySelector(".js-basin-stat");
	basinBtns.forEach((b) => b.addEventListener("click", () => {
		basin = b.dataset.basin;
		basinBtns.forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
		render(store.get());
	}));
	listEl.addEventListener("click", (e) => {
		const btn = e.target.closest("button[data-id]");
		if (!btn) return;
		const r = data.byId.get(btn.dataset.id);
		if (r) onPick(r);
	});

	function render({ dateIndex, selected }) {
		const t = data.totals[dateIndex];
		const prov = data.provisional[dateIndex] ? " · provisional" : "";
		el.querySelector(".js-state-title").textContent = `${data.tracked.length} tracked reservoirs, ${fmtMonth(data.dates[dateIndex])}${prov}`;
		el.querySelector(".js-state-pct").textContent = fmtPct(t.pct);
		// Water-level gauge: drains and refills with the month's % full (eased in CSS), with a tick
		// at the average % full for this calendar month; the top of the gauge is 100%.
		const gauge = el.querySelector(".js-gauge");
		const avgPct = t.ofAvg ? t.pct / t.ofAvg : null;
		gauge.querySelector(".fill-gauge-water").style.transform = `scaleY(${Math.min(1, Math.max(0, t.pct)).toFixed(4)})`;
		const tick = gauge.querySelector(".fill-gauge-avg");
		tick.hidden = avgPct === null;
		if (avgPct !== null) tick.style.bottom = `${(Math.min(1, avgPct) * 100).toFixed(2)}%`;
		gauge.dataset.pct = t.pct.toFixed(4);
		gauge.dataset.avg = avgPct === null ? "" : avgPct.toFixed(4);
		gauge.setAttribute("aria-label", `Statewide water level: ${fmtPct(t.pct)} full${avgPct === null ? "" : `, average for the month ${fmtPct(avgPct)}`}`);
		el.querySelector(".js-state-sub").textContent = `${fmtMAF(t.storage).replace(/ AF$/, "")} of ${fmtMAF(t.capacity).replace(/ AF$/, "")} acre-feet capacity`;
		const mName = d3.timeFormat("%B")(data.dates[dateIndex]);
		const anomMAF = t.ofAvg ? (t.storage - t.storage / t.ofAvg) / 1e6 : null;
		const anomStr = anomMAF === null ? "" : ` (${anomMAF > 0.05 ? "+" : anomMAF < -0.05 ? "−" : ""}${Math.abs(anomMAF).toFixed(1)} MAF)`;
		el.querySelector(".js-state-avg").innerHTML = t.ofAvg === null ? "" : `<strong class="${t.ofAvg < 0.8 ? "below-avg" : t.ofAvg > 1.1 ? "above-avg" : ""}">${fmtPct(t.ofAvg)} of average${anomStr}</strong> for ${mName}, ${data.avgYears.from}–${String(data.avgYears.to).slice(2)}`;
		// On the latest month: where storage is likely to be in three and six months (js/forecast.js).
		const oEl = el.querySelector(".js-outlook");
		const last = data.totals.length - 1;
		if (dateIndex === last && outlook) {
			const s3 = outlook.steps[2], s6 = outlook.steps[5];
			oEl.hidden = false;
			oEl.textContent = `Outlook: about ${fmtPct(s3.median)} by ${fmtMonth(s3.date)}, ${fmtPct(s6.median)} by ${fmtMonth(s6.date)} (likely ${fmtPct(s6.lo)}–${fmtPct(s6.hi)})`;
			oEl.title = `From how storage changed over the same months in ${outlook.analogs.length} past years, years with precipitation like this water year's counting more. Not a weather forecast.`;
		} else oEl.hidden = true;
		const dEl = el.querySelector(".js-state-delta");
		if (dateIndex > 0) {
			const diff = (t.pct - data.totals[dateIndex - 1].pct) * 100;
			dEl.textContent = `${Math.abs(diff) < 0.05 ? "No change" : `${diff > 0 ? "Up" : "Down"} ${Math.abs(diff).toFixed(1)} points`} since ${fmtMonth(data.dates[dateIndex - 1])}`;
			dEl.className = `sub js-state-delta ${diff > 0.05 ? "up" : diff < -0.05 ? "down" : ""}`;
		} else dEl.textContent = "";
		// Snowpack: statewide % of the April 1 average on the 1st of the month (CDEC snow pillows).
		const sp = data.snow.statewide[dateIndex];
		el.querySelector(".js-snow").textContent = sp === null ? "No data" : `${Math.round(sp)}%`;
		el.querySelector(".js-snow").classList.toggle("no-data", sp === null);
		el.querySelector(".js-snow-sub").textContent = sp === null ? `no snow reading for ${mName}` : `of April 1 average, ${d3.timeFormat("%b")(data.dates[dateIndex])} 1`;
		// Precipitation: the Sierra indexes' water year to date (since October) as % of the 1991-2020 average.
		if (data.precip?.loaded) {
			const sr = data.precip.series.sierra, wy = sr.wytd[dateIndex], inch = sr.inches[dateIndex];
			const rain = el.querySelector(".js-rain");
			rain.textContent = wy === null ? "No data" : `${Math.round(wy)}%`;
			rain.classList.toggle("no-data", wy === null);
			rain.classList.toggle("below-avg", wy !== null && wy < 75);
			rain.classList.toggle("above-avg", wy !== null && wy > 125);
			// (one month against its own average only in months that normally bring real rain: a dry month's small average makes any storm look huge)
			const mp = (sr.normal[data.calMonth[dateIndex]] ?? 0) >= 4 ? data.precip.monthPct("sierra", dateIndex) : null;
			const startYr = data.calMonth[dateIndex] >= 9 ? data.dates[dateIndex].getFullYear() : data.dates[dateIndex].getFullYear() - 1;
			el.querySelector(".js-rain-sub").textContent = wy === null ? `no precipitation reading for ${mName}`
				: `of average since Oct ${startYr} (Sierra indexes)${mp === null ? "" : `; ${d3.timeFormat("%b")(data.dates[dateIndex])} alone ${Math.round(mp)}%`}`;
			el.querySelector(".js-rain-sub").title = inch === null ? "" : `${inch.toFixed(1)} in fell in ${mName} across the 8-, 5- and 6-station indexes combined`;
		}
		el.querySelector(".js-low").textContent = t.low;
		el.querySelector(".js-low-sub").textContent = `of ${t.reporting} reporting this month`;
		const notes = [ `Excludes flood-control basins (${excluded.join(", ")}), which are kept empty by design.` ];
		if (t.filled.length) {
			const how = t.filled.map((r) => `${r.name} ${r.filled[dateIndex] === "carried" ? "carried forward" : "interpolated"}`);
			notes.push(`Gap filled: ${how.join("; ")}.`);
		}
		if (t.reporting < data.tracked.length) notes.push(`${data.tracked.length - t.reporting} reservoir(s) not reporting.`);
		el.querySelector(".js-note").textContent = notes.join(" ");
		if (basin !== "all") {
			const reg = tracked.filter((r) => watershedOf(r) === basin && r.series[dateIndex] !== null);
			const stor = reg.reduce((a, r) => a + r.series[dateIndex], 0);
			const cap = reg.reduce((a, r) => a + r.capacity, 0);
			const wLabel = WATERSHEDS.find((w) => w.id === basin)?.label ?? basin;
			basinStat.hidden = false;
			basinStat.textContent = `${wLabel}: ${fmtPct(cap ? stor / cap : null)} full · ${fmtMAF(stor).replace(/ AF$/, "")} of ${fmtMAF(cap).replace(/ AF$/, "")} AF (${reg.length} reservoirs)`;
		} else {
			basinStat.hidden = true;
		}
		const items = pickList(dateIndex);
		listEl.innerHTML = items.map((r) => {
			const pct = pctAt(r, dateIndex);
			const oa = ofAvgAt(data, r, dateIndex);
			const color = markColor(r, pct);
			const swCls = `swatch${color === null ? " no-data" : ""}${r.floodControl ? " flood" : ""}`;
			const val = sortBy === "below" && oa !== null ? `${fmtPct(oa)} avg` : fmtPct(pct);
			const title = oa === null ? "" : `${fmtPct(oa)} of the average for this month`;
			const aria = `${r.name}, ${pct === null ? "no data" : `${fmtPct(pct)} full`}${oa === null ? "" : `, ${fmtPct(oa)} of average`}. Show on map`;
			return `<li><button type="button" data-id="${r.id}" aria-current="${selected === r.id}" title="${title}" aria-label="${aria}"><span class="${swCls}" style="${color ? `background:${color}` : ""}"></span><span class="name">${r.name}</span><span class="num pct">${val}</span></button></li>`;
		}).join("");
	}

	store.subscribe((s, changed) => {
		if (changed.includes("dateIndex") || changed.includes("selected")) render(s);
	});
	render(store.get());
}
