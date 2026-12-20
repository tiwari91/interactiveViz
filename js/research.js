// Researcher workbench: guided hydrologic case studies, live drought-era comparison table,
// side-by-side reservoir comparison chart, CSV data exports, BibTeX/APA citations, and glossary.
import { pctAt, ofAvgAt } from "./data.js";
import { simulateWhatIf, waterYearSeries } from "./forecast.js";
import { fmtAF, fmtMAF, fmtMonth, fmtMonthLong, fmtPct } from "./scales.js";
import { DAM_TYPES, damTypeOf } from "./three/damTypes.js";

const d3 = window.d3;

function idxOf(data, ym) {
	return data.months.indexOf(ym);
}

function extremeIn(data, from, to, mode = "min") {
	let best = -1;
	data.months.forEach((m, i) => {
		if (m < from || m > to) return;
		if (best < 0 || (mode === "min" ? data.totals[i].pct < data.totals[best].pct : data.totals[i].pct > data.totals[best].pct)) {
			best = i;
		}
	});
	return best;
}

function aprSnowForYear(data, yr) {
	const i = idxOf(data, `${yr}-04`);
	return i >= 0 ? data.snow?.statewide?.[i] ?? null : null;
}

function anomalyMAF(t) {
	if (t.ofAvg === null || !t.ofAvg) return null;
	const normal = t.storage / t.ofAvg;
	return (t.storage - normal) / 1e6;
}

function fmtAnomaly(maf) {
	if (maf === null || !Number.isFinite(maf)) return "—";
	const sign = maf > 0.05 ? "+" : maf < -0.05 ? "−" : "";
	return `${sign}${Math.abs(maf).toFixed(1)} MAF`;
}

function downloadCSV(filename, rows) {
	const esc = (v) => {
		const s = v === null || v === undefined ? "" : String(v);
		return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
	};
	const csv = rows.map((r) => r.map(esc).join(",")).join("\n") + "\n";
	const blob = new Blob([ csv ], { type: "text/csv;charset=utf-8;" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportMonthCSV(data, dateIndex) {
	const ym = data.months[dateIndex];
	const header = [
		"cdec_id", "reservoir_name", "county", "dam_type", "purpose", "year_built",
		"capacity_af", "storage_af", "pct_full", "pct_of_hist_avg", "data_flag", "gap_filled", "provisional_month"
	];
	const rows = [ header ];
	const prov = data.provisional[dateIndex] ? "yes" : "no";
	const sorted = [ ...data.reservoirs ].sort((a, b) => b.capacity - a.capacity);
	for (const r of sorted) {
		const st = r.series[dateIndex];
		const pct = pctAt(r, dateIndex);
		const oa = ofAvgAt(data, r, dateIndex);
		rows.push([
			r.id, r.name, r.county, DAM_TYPES[damTypeOf(r)], r.purpose, r.yearBuilt || "",
			r.capacity, st ?? "", pct === null ? "" : (pct * 100).toFixed(1),
			oa === null ? "" : (oa * 100).toFixed(1),
			r.flags[dateIndex] || "", r.filled[dateIndex] || "", prov
		]);
	}
	downloadCSV(`california-reservoirs-${ym}.csv`, rows);
}

export function exportReservoirCSV(data, r) {
	if (!r) return;
	const header = [ "month", "cdec_id", "reservoir_name", "storage_af", "capacity_af", "pct_full", "calendar_month_avg_af", "pct_of_hist_avg", "flag", "gap_filled", "provisional" ];
	const rows = [ header ];
	data.months.forEach((ym, i) => {
		const st = r.series[i];
		const pct = pctAt(r, i);
		const avg = r.avgByMonth?.[data.calMonth[i]] ?? null;
		const oa = ofAvgAt(data, r, i);
		rows.push([
			ym, r.id, r.name, st ?? "", r.capacity,
			pct === null ? "" : (pct * 100).toFixed(1),
			avg === null ? "" : Math.round(avg),
			oa === null ? "" : (oa * 100).toFixed(1),
			r.flags[i] || "", r.filled[i] || "", data.provisional[i] ? "yes" : "no"
		]);
	});
	downloadCSV(`california-reservoir-${r.id.toLowerCase()}-monthly.csv`, rows);
}

function recordStats(data, r) {
	let minV = Infinity, minI = -1, maxV = -Infinity, maxI = -1;
	r.series.forEach((v, i) => {
		if (v === null) return;
		if (v < minV) { minV = v; minI = i; }
		if (v > maxV) { maxV = v; maxI = i; }
	});
	return {
		minPct: minI >= 0 ? minV / r.capacity : null,
		minMonth: minI >= 0 ? fmtMonth(data.dates[minI]) : "—",
		maxPct: maxI >= 0 ? maxV / r.capacity : null,
		maxMonth: maxI >= 0 ? fmtMonth(data.dates[maxI]) : "—",
	};
}

export function createResearchPanel(el, data, store, onFocusReservoir = () => {}) {
	if (!el) return null;

	const low15 = extremeIn(data, "2014-01", "2015-12", "min");
	const low22 = extremeIn(data, "2021-01", "2022-12", "min");
	const wet11 = extremeIn(data, "2011-01", "2012-06", "max");
	const rec23 = extremeIn(data, "2023-01", "2024-06", "max");
	const orovilleIdx = idxOf(data, "2017-02");
	const latestIdx = data.months.length - 1;

	const pickId = (id) => (data.byId.has(id) ? id : data.tracked[0]?.id ?? null);

	const presets = [
		{
			id: "wet-2011",
			label: "Pre-Drought Baseline",
			dateIdx: wet11 >= 0 ? wet11 : 0,
			res: pickId("SHA"),
			summary: "High initial storage before the 2012–2016 drought began; useful reference benchmark.",
		},
		{
			id: "low-2015",
			label: "2012–16 Drought Trough",
			dateIdx: low15 >= 0 ? low15 : 0,
			res: pickId("SHA"),
			summary: "Record multi-year depletion following historic low 2015 Sierra snowpack (~5% of April 1 normal).",
		},
		{
			id: "oroville-2017",
			label: "Oroville Spillway Crisis",
			dateIdx: orovilleIdx >= 0 ? orovilleIdx : 0,
			res: pickId("ORO"),
			summary: "Rapid wet-winter inflow into Lake Oroville damaged both main and emergency spillways (Feb 2017).",
		},
		{
			id: "low-2022",
			label: "2020–22 Megadrought Low",
			dateIdx: low22 >= 0 ? low22 : 0,
			res: pickId("CLE"),
			summary: "Second severe drought cycle; northern reservoirs like Trinity and Shasta dropped to critical levels.",
		},
		{
			id: "recovery-2023",
			label: "2023 Atmospheric Rivers",
			dateIdx: rec23 >= 0 ? rec23 : latestIdx,
			res: pickId("ORO"),
			summary: "Series of atmospheric rivers and >200% April 1 snowpack refilled major reservoirs in one season.",
		},
		{
			id: "latest",
			label: "Latest CDEC Snapshot",
			dateIdx: latestIdx,
			res: null,
			summary: `Most recent end-of-month CDEC observation (${fmtMonthLong(data.dates[latestIdx])}).`,
		},
	];

	const eras = [
		{ label: "Pre-drought peak", idx: wet11 >= 0 ? wet11 : 0 },
		{ label: "2012–16 drought low", idx: low15 >= 0 ? low15 : 0 },
		{ label: "2020–22 drought low", idx: low22 >= 0 ? low22 : 0 },
		{ label: "2023–24 recovery peak", idx: rec23 >= 0 ? rec23 : latestIdx },
	];

	const trackedSorted = [ ...data.tracked ].sort((a, b) => b.capacity - a.capacity);
	let cmpA = pickId("SHA") || trackedSorted[0]?.id;
	let cmpB = pickId("ORO") || trackedSorted[1]?.id || cmpA;

	const todayIso = new Date().toISOString().slice(0, 10);
	const bibtex = `@inproceedings{han2016california,
  author    = {Han, Yoon Chung and Tiwari, Shankar},
  title     = {California Drought Impact: Multimodal Data Representation to Predict the Water Cycle},
  booktitle = {IEEE VIS Arts Program (VISAP)},
  year      = {2016}
}
@inproceedings{han2017california,
  author    = {Han, Yoon Chung},
  title     = {California Drought Impact v2: Interactive Data Visualization and Sonification using Advanced Multimodal Interaction},
  booktitle = {CHI 2017 Arts Exhibition},
  year      = {2017}
}
@misc{cdec_data,
  author       = {{California Department of Water Resources}},
  title        = {California Data Exchange Center (CDEC) Monthly Reservoir Storage (Sensor 15), River Flow (Sensor 41), and Snow Water Equivalent (Sensor 3)},
  howpublished = {\\url{https://cdec.water.ca.gov/}},
  note         = {Accessed ${todayIso}}
}`;

	const apa = `Han, Y. C., & Tiwari, S. (2016). California Drought Impact: Multimodal Data Representation to Predict the Water Cycle. IEEE VIS Arts Program (VISAP 2016). Data: California Department of Water Resources, California Data Exchange Center (CDEC), accessed ${todayIso}.`;

	el.innerHTML = `
		<div class="res-head">
			<div>
				<p class="eyebrow">Researcher Workbench</p>
				<h2>Hydrologic Briefing, Era Comparison &amp; Data Export</h2>
				<p class="res-lede">Jump directly to key hydrologic regimes, compare drought severity across eras or individual reservoirs, and export analysis-ready CSV tables and citations.</p>
			</div>
			<div class="res-export-bar" role="group" aria-label="Export data and citations">
				<button type="button" class="res-btn primary js-export-month">Download Month CSV</button>
				<button type="button" class="res-btn js-export-res">Download Reservoir CSV</button>
				<button type="button" class="res-btn js-copy-bib">Copy BibTeX</button>
				<button type="button" class="res-btn js-copy-apa">Copy APA</button>
			</div>
		</div>

		<div class="res-block">
			<div class="res-block-head">
				<h3>1. Guided Hydrologic Case Studies</h3>
				<span class="res-hint">Click any scenario to sync the 2D/3D map, timeline, and selected reservoir <button type="button" class="res-tour js-tour">Take the guided tour</button></span>
			</div>
			<div class="res-presets js-presets"></div>
			<p class="res-preset-note js-preset-note" aria-live="polite"></p>
		</div>

		<div class="res-two-col">
			<div class="res-block">
				<div class="res-block-head">
					<h3>2. Drought Era Comparison</h3>
					<span class="res-hint">Click any row to inspect that month on the map</span>
				</div>
				<div class="res-table-wrap">
					<table class="res-table js-era-table">
						<thead>
							<tr>
								<th>Hydrologic Regime</th>
								<th>Month</th>
								<th class="num">Storage</th>
								<th class="num">% Full</th>
								<th class="num">vs Avg</th>
								<th class="num">Anomaly</th>
								<th class="num">&lt;40%</th>
								<th class="num">Apr 1 Snow</th>
							</tr>
						</thead>
						<tbody></tbody>
					</table>
				</div>
			</div>

			<div class="res-block">
				<div class="res-block-head">
					<h3>3. Reservoir-to-Reservoir Comparison</h3>
					<div class="res-cmp-controls">
						<label><span class="swatch-a"></span><select class="js-cmp-a" aria-label="First reservoir to compare"></select></label>
						<span class="cmp-vs">vs</span>
						<label><span class="swatch-b"></span><select class="js-cmp-b" aria-label="Second reservoir to compare"></select></label>
					</div>
				</div>
				<svg class="res-cmp-svg js-cmp-svg" role="img" aria-label="Comparison of two reservoirs over time as percent of capacity"></svg>
				<div class="res-table-wrap">
					<table class="res-table js-cmp-table">
						<thead>
							<tr>
								<th>Reservoir</th>
								<th class="num">Capacity</th>
								<th class="num">Current</th>
								<th class="num">% Full</th>
								<th class="num">vs Avg</th>
								<th class="num">Record Low</th>
								<th class="num">Record High</th>
							</tr>
						</thead>
						<tbody></tbody>
					</table>
				</div>
			</div>
		</div>

		<div class="res-grid res-grid-2">
			<div class="res-block res-whatif">
				<div class="res-block-head">
					<h3>4. Interactive What-If Drought Simulator</h3>
					<span class="res-hint">Project from selected month onto the 3D terrain</span>
				</div>
				<div class="whatif-presets" role="group" aria-label="What-If scenario presets">
					<button type="button" data-preset="drought">2014–16 Repeat</button>
					<button type="button" data-preset="normal">Normal Winter</button>
					<button type="button" data-preset="wet">2023 Atmos. Rivers</button>
					<button type="button" data-preset="conserve">Dry + Conservation</button>
				</div>
				<div class="whatif-sliders">
					<label><span>Winter snowpack <strong class="num js-wi-snow-val">100%</strong></span><input type="range" class="js-wi-snow" min="20" max="220" step="5" value="100"></label>
					<label><span>Sierra precipitation <strong class="num js-wi-precip-val">100%</strong></span><input type="range" class="js-wi-precip" min="20" max="220" step="5" value="100"></label>
					<label><span>Water demand <strong class="num js-wi-demand-val">0%</strong></span><input type="range" class="js-wi-demand" min="-20" max="20" step="2" value="0"></label>
					<label><span>Horizon <strong class="num js-wi-horizon-val">12 mo</strong></span><input type="range" class="js-wi-horizon" min="3" max="24" step="1" value="12"></label>
				</div>
				<div class="whatif-out">
					<div class="whatif-kpis">
						<div><span class="eyebrow">Projected storage</span><strong class="num js-wi-pct">—</strong><span class="js-wi-maf"></span></div>
						<div><span class="eyebrow">vs. Month avg</span><strong class="num js-wi-avg">—</strong><span class="js-wi-low"></span></div>
					</div>
					<svg class="whatif-svg js-wi-svg" role="img" aria-label="Projected statewide reservoir storage trajectory"></svg>
				</div>
				<div class="whatif-actions">
					<button type="button" class="res-btn primary js-wi-apply" aria-pressed="false">Preview on 3D Map</button>
					<button type="button" class="res-btn js-wi-reset" hidden>Return to CDEC data</button>
				</div>
			</div>

			<div class="res-block res-wy">
				<div class="res-block-head">
					<h3>5. Water-Year Comparison (Oct → Sep)</h3>
					<span class="res-hint">Compare every California water year on one seasonal curve</span>
				</div>
				<div class="wy-legend">
					<span class="wy-key"><i class="wy-sw wy-cur"></i>Selected WY</span>
					<span class="wy-key"><i class="wy-sw wy-2015"></i>WY 2015 (trough)</span>
					<span class="wy-key"><i class="wy-sw wy-2023"></i>WY 2023 (wet)</span>
					<span class="wy-key"><i class="wy-sw wy-med"></i>Median</span>
				</div>
				<svg class="wy-svg js-wy-svg" role="img" aria-label="California water-year storage comparison from October to September"></svg>
				<div class="wy-chips js-wy-chips" role="group" aria-label="Jump to water year"></div>
			</div>
		</div>

		<details class="res-glossary">
			<summary>Hydrologic Reading Guide &amp; Methodology Glossary (Units, CDEC Sensors &amp; Data Flags)</summary>
			<div class="res-glossary-grid">
				<div>
					<h4>Acre-Foot (AF) &amp; Million AF (MAF)</h4>
					<p>1 acre-foot is the volume of water covering 1 acre to a depth of 1 foot (~325,851 gallons or ~1,233 m³). One million acre-feet (1 MAF) roughly supplies 2 million California households for a year.</p>
				</div>
				<div>
					<h4>% of Capacity vs. % of Historical Average</h4>
					<p><strong>% Full</strong> measures storage relative to total dam capacity. <strong>% of Average</strong> compares storage against the same calendar month across ${data.avgYears.from}–${data.avgYears.to}, removing normal seasonal snowmelt cycles to isolate true drought anomalies.</p>
				</div>
				<div>
					<h4>April 1 Snowpack (% of Average)</h4>
					<p>Sierra Nevada snowpack normally peaks around April 1 and acts as California's frozen reservoir. Values come from CDEC snow-pillow Snow Water Equivalent (SWE, sensor 3) divided by station April 1 normals.</p>
				</div>
				<div>
					<h4>Precipitation Indexes (Water Year to Date)</h4>
					<p>DWR's Northern Sierra 8-Station, San Joaquin 5-Station and Tulare 6-Station indexes (CDEC 8SI, 5SI, 6SI, monthly totals). The page adds the months since October (the start of California's water year) and compares them with the same months' ${data.precip?.normalPeriod || "1991–2020"} average.</p>
				</div>
				<div>
					<h4>Storage Outlook</h4>
					<p>From the latest month, each past year's change over the next six months is applied to today's storage; years whose precipitation so far was like this year's count more. The middle line and the 5th–95th percentile band are an outlook from the record, not a weather forecast. Tested on past months, six months ahead it was off by about 9 points of capacity on average.</p>
				</div>
				<div>
					<h4>Flood-Control Basins Excluded from Totals</h4>
					<p>Basins such as ${data.floodControl.map((r) => r.name.replace(/ Dam$/, "")).join(" and ")} are intentionally kept empty to absorb storm surges; excluding them prevents artificially depressing statewide water-supply percentages.</p>
				</div>
				<div>
					<h4>CDEC Sensors &amp; River Links</h4>
					<p>Reservoir storage uses CDEC <strong>Sensor 15</strong> (end-of-month AF); river gauge links use <strong>Sensor 41</strong> (monthly mean of daily discharge in cubic feet per second, cfs). Gauges without daily flow render at fixed line width.</p>
				</div>
				<div>
					<h4>Provisional &amp; Gap-Filled Readings</h4>
					<p>Recent CDEC observations remain <em>provisional</em> until operators publish revised water-year figures. Short interior gaps (≤3 months) are linearly interpolated and explicitly flagged in tooltips and CSV exports.</p>
				</div>
			</div>
		</details>`;

	// Populate presets
	const presetsEl = el.querySelector(".js-presets");
	const presetNote = el.querySelector(".js-preset-note");
	presetsEl.innerHTML = presets.map((p) => `
		<button type="button" class="res-preset-btn" data-preset="${p.id}">
			<span class="rp-title">${p.label}</span>
			<span class="rp-meta num">${fmtMonth(data.dates[p.dateIdx])} · ${fmtPct(data.totals[p.dateIdx].pct)} full</span>
		</button>`).join("");

	presetsEl.addEventListener("click", (e) => {
		const btn = e.target.closest("button[data-preset]");
		if (!btn) return;
		const p = presets.find((x) => x.id === btn.dataset.preset);
		if (!p) return;
		store.set({ dateIndex: p.dateIdx, selected: p.res, playing: false });
		if (p.res) {
			const r = data.byId.get(p.res);
			if (r) onFocusReservoir(r);
		}
		presetNote.textContent = `${p.label} (${fmtMonthLong(data.dates[p.dateIdx])}): ${p.summary}`;
		presetsEl.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
	});

	// Populate comparison selectors
	const selA = el.querySelector(".js-cmp-a");
	const selB = el.querySelector(".js-cmp-b");
	const optHtml = trackedSorted.map((r) => `<option value="${r.id}">${r.name} (${r.id})</option>`).join("");
	selA.innerHTML = optHtml;
	selB.innerHTML = optHtml;
	selA.value = cmpA;
	selB.value = cmpB;
	selA.addEventListener("change", () => { cmpA = selA.value; renderCompare(store.get().dateIndex); });
	selB.addEventListener("change", () => { cmpB = selB.value; renderCompare(store.get().dateIndex); });

	// Export & citation buttons
	el.querySelector(".js-export-month").addEventListener("click", () => exportMonthCSV(data, store.get().dateIndex));
	const expResBtn = el.querySelector(".js-export-res");
	expResBtn.addEventListener("click", () => {
		const r = data.byId.get(store.get().selected) || data.byId.get(cmpA);
		exportReservoirCSV(data, r);
	});
	const copyWithFeedback = (btn, text) => {
		const orig = btn.textContent;
		navigator.clipboard?.writeText(text).catch(() => {});
		btn.textContent = "Copied!";
		setTimeout(() => { btn.textContent = orig; }, 1400);
	};
	el.querySelector(".js-copy-bib").addEventListener("click", (e) => copyWithFeedback(e.currentTarget, bibtex));
	el.querySelector(".js-copy-apa").addEventListener("click", (e) => copyWithFeedback(e.currentTarget, apa));

	// Era comparison table
	const eraBody = el.querySelector(".js-era-table tbody");
	eraBody.addEventListener("click", (e) => {
		const tr = e.target.closest("tr[data-idx]");
		if (!tr) return;
		store.set({ dateIndex: +tr.dataset.idx, playing: false });
	});

	function renderEras(dateIndex) {
		const rows = [ ...eras, { label: "Current selection", idx: dateIndex, current: true } ];
		eraBody.innerHTML = rows.map((row) => {
			const t = data.totals[row.idx];
			const yr = data.dates[row.idx].getFullYear();
			const sp = aprSnowForYear(data, yr);
			const anom = anomalyMAF(t);
			const active = row.idx === dateIndex;
			return `<tr data-idx="${row.idx}" class="${row.current ? "is-current" : ""}${active ? " is-active" : ""}" tabindex="0" title="Jump map and timeline to ${fmtMonthLong(data.dates[row.idx])}">
				<td><strong>${row.label}</strong></td>
				<td class="num">${fmtMonth(data.dates[row.idx])}</td>
				<td class="num">${fmtMAF(t.storage).replace(/ AF$/, "")}</td>
				<td class="num">${fmtPct(t.pct)}</td>
				<td class="num ${t.ofAvg !== null && t.ofAvg < 0.8 ? "below-avg" : t.ofAvg !== null && t.ofAvg > 1.1 ? "above-avg" : ""}">${t.ofAvg === null ? "—" : fmtPct(t.ofAvg)}</td>
				<td class="num ${anom !== null && anom < -0.5 ? "below-avg" : anom !== null && anom > 0.5 ? "above-avg" : ""}">${fmtAnomaly(anom)}</td>
				<td class="num">${t.low}/${t.reporting}</td>
				<td class="num">${sp === null ? "—" : `${Math.round(sp)}%`}</td>
			</tr>`;
		}).join("");
	}

	// Reservoir-to-Reservoir dual chart + metrics table
	const cmpSvg = d3.select(el.querySelector(".js-cmp-svg"));
	const cmpBody = el.querySelector(".js-cmp-table tbody");

	function renderCompare(dateIndex) {
		const rA = data.byId.get(cmpA);
		const rB = data.byId.get(cmpB);
		if (!rA || !rB) return;

		// Draw dual comparison chart (% of capacity, 0-105%)
		const node = cmpSvg.node();
		const w = node.clientWidth || 520;
		const h = node.clientHeight || 132;
		const x = d3.scaleTime().domain(d3.extent(data.dates)).range([ 32, w - 8 ]);
		const y = d3.scaleLinear().domain([ 0, 1.05 ]).range([ h - 18, 8 ]);
		cmpSvg.selectAll("*").remove();

		// Drought bands
		if (data.droughtPeriods?.length) {
			const gd = cmpSvg.append("g").attr("class", "chart-droughts");
			data.droughtPeriods.forEach((dp) => {
				if (!dp.start || !dp.end) return;
				const x0 = Math.max(32, x(dp.start));
				const x1 = Math.min(w - 8, x(dp.end));
				if (x1 > x0) gd.append("rect").attr("class", "chart-drought-band").attr("x", x0).attr("y", 8).attr("width", x1 - x0).attr("height", h - 26);
			});
		}

		// Axes
		const ga = cmpSvg.append("g").attr("class", "chart-axis");
		[ 0, 0.5, 1 ].forEach((t) => {
			ga.append("line").attr("x1", 32).attr("x2", w - 8).attr("y1", y(t)).attr("y2", y(t));
			ga.append("text").attr("x", 28).attr("y", y(t) + 3).attr("text-anchor", "end").text(`${Math.round(t * 100)}%`);
		});
		const years = d3.timeYear.range(d3.timeYear.ceil(data.dates[0]), data.dates[data.dates.length - 1]);
		const every = years.length * 34 > w ? 3 : 2;
		years.filter((d) => d.getFullYear() % every === 0).forEach((d) => {
			ga.append("text").attr("x", x(d)).attr("y", h - 3).attr("text-anchor", "middle").text(d3.timeFormat("%Y")(d));
		});

		const line = d3.line().defined((v) => v !== null).x((_, i) => x(data.dates[i])).y((v) => y(Math.min(1.05, v)));
		const sA = rA.series.map((v) => (v === null ? null : v / rA.capacity));
		const sB = rB.series.map((v) => (v === null ? null : v / rB.capacity));
		cmpSvg.append("path").attr("class", "cmp-line-a").attr("d", line(sA));
		cmpSvg.append("path").attr("class", "cmp-line-b").attr("d", line(sB));

		// Current month marker
		const mx = x(data.dates[dateIndex]);
		const mk = cmpSvg.append("g").attr("class", "chart-marker").attr("transform", `translate(${mx},0)`);
		mk.append("line").attr("y1", 6).attr("y2", h - 18);
		if (sA[dateIndex] !== null) mk.append("circle").attr("class", "cmp-dot-a").attr("r", 3.5).attr("cy", y(Math.min(1.05, sA[dateIndex])));
		if (sB[dateIndex] !== null) mk.append("circle").attr("class", "cmp-dot-b").attr("r", 3.5).attr("cy", y(Math.min(1.05, sB[dateIndex])));

		// Interactive scrub
		const hit = cmpSvg.append("rect").attr("class", "chart-hit").attr("x", 32).attr("y", 0).attr("width", Math.max(1, w - 40)).attr("height", h);
		let scrubbing = false;
		const jump = (ev) => {
			const rect = node.getBoundingClientRect();
			const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - 32) / Math.max(1, w - 40)));
			const idx = Math.round(frac * (data.dates.length - 1));
			if (idx !== store.get().dateIndex) store.set({ dateIndex: idx, playing: false });
		};
		hit.on("pointerdown", (ev) => { scrubbing = true; ev.target.setPointerCapture?.(ev.pointerId); jump(ev); })
			.on("pointermove", (ev) => { if (scrubbing) jump(ev); })
			.on("pointerup pointercancel", () => { scrubbing = false; });

		// Comparison table rows
		cmpBody.innerHTML = [ [ rA, "swatch-a" ], [ rB, "swatch-b" ] ].map(([ r, sw ]) => {
			const pct = pctAt(r, dateIndex);
			const oa = ofAvgAt(data, r, dateIndex);
			const st = recordStats(data, r);
			return `<tr>
				<td><span class="${sw}"></span><strong>${r.name}</strong> <span class="cmp-sub">${r.county} · ${DAM_TYPES[damTypeOf(r)]}</span></td>
				<td class="num">${fmtAF(r.capacity)}</td>
				<td class="num">${fmtAF(r.series[dateIndex])}</td>
				<td class="num">${fmtPct(pct)}</td>
				<td class="num ${oa !== null && oa < 0.8 ? "below-avg" : oa !== null && oa > 1.1 ? "above-avg" : ""}">${oa === null ? "—" : fmtPct(oa)}</td>
				<td class="num">${st.minPct === null ? "—" : `${fmtPct(st.minPct)}<small class="res-when">${st.minMonth}</small>`}</td>
				<td class="num">${st.maxPct === null ? "—" : `${fmtPct(st.maxPct)}<small class="res-when">${st.maxMonth}</small>`}</td>
			</tr>`;
		}).join("");
	}

	function updateExportLabel(selected) {
		const r = (selected && data.byId.get(selected)) || data.byId.get(cmpA);
		expResBtn.textContent = r ? `Download ${r.id} CSV` : "Download Reservoir CSV";
	}

	// ---- 4. Interactive What-If Drought Simulator ----
	const wiSnow = el.querySelector(".js-wi-snow");
	const wiPrecip = el.querySelector(".js-wi-precip");
	const wiDemand = el.querySelector(".js-wi-demand");
	const wiHorizon = el.querySelector(".js-wi-horizon");
	const wiApply = el.querySelector(".js-wi-apply");
	const wiReset = el.querySelector(".js-wi-reset");
	const wiSvg = d3.select(el.querySelector(".js-wi-svg"));
	const stageEl = document.getElementById("stage");
	let wiBanner = stageEl ? stageEl.querySelector(".whatif-banner") : null;
	if (stageEl && !wiBanner) {
		wiBanner = document.createElement("div");
		wiBanner.className = "whatif-banner";
		wiBanner.hidden = true;
		wiBanner.innerHTML = `<span class="js-wi-btext"></span><button type="button" class="js-wi-bexit">Exit What-If</button>`;
		stageEl.appendChild(wiBanner);
		wiBanner.querySelector(".js-wi-bexit").addEventListener("click", () => store.set({ whatIf: null }));
	}
	const WI_PRESETS = {
		drought: { snow: 30, precip: 45, demand: 6, horizon: 18 },
		normal: { snow: 100, precip: 100, demand: 0, horizon: 12 },
		wet: { snow: 205, precip: 175, demand: -4, horizon: 12 },
		conserve: { snow: 50, precip: 60, demand: -18, horizon: 18 },
	};
	let lastSim = null;
	function computeWhatIf(dateIndex) {
		const snowPct = +wiSnow.value;
		const precipPct = +wiPrecip.value;
		const demandDelta = +wiDemand.value;
		const horizon = +wiHorizon.value;
		el.querySelector(".js-wi-snow-val").textContent = `${snowPct}%`;
		el.querySelector(".js-wi-precip-val").textContent = `${precipPct}%`;
		el.querySelector(".js-wi-demand-val").textContent = `${demandDelta > 0 ? "+" : ""}${demandDelta}%`;
		el.querySelector(".js-wi-horizon-val").textContent = `${horizon} mo`;
		const sim = simulateWhatIf(data, { from: dateIndex, snowPct, precipPct, demandDelta, horizon });
		lastSim = sim;
		el.querySelector(".js-wi-pct").textContent = `${fmtPct(sim.statewidePct)} by ${fmtMonth(sim.endDate)}`;
		el.querySelector(".js-wi-maf").textContent = `${sim.statewideMAF.toFixed(1)}M AF`;
		const avgEl = el.querySelector(".js-wi-avg");
		avgEl.textContent = sim.ofAvg === null ? "—" : fmtPct(sim.ofAvg);
		avgEl.className = `num js-wi-avg ${sim.ofAvg !== null && sim.ofAvg < 0.8 ? "below-avg" : sim.ofAvg !== null && sim.ofAvg > 1.1 ? "above-avg" : ""}`;
		el.querySelector(".js-wi-low").textContent = `${sim.lowCount} lakes < 40%`;
		// Mini trajectory sparkline
		const node = wiSvg.node();
		const w = Math.max(200, node.clientWidth || 280);
		const h = 76;
		wiSvg.attr("viewBox", `0 0 ${w} ${h}`).selectAll("*").remove();
		const x = d3.scaleLinear().domain([ 0, sim.series.length - 1 ]).range([ 28, w - 10 ]);
		const y = d3.scaleLinear().domain([ 0, 1 ]).range([ h - 14, 8 ]);
		for (const t of [ 0.25, 0.5, 0.75, 1 ]) {
			wiSvg.append("line").attr("class", "chart-grid").attr("x1", 28).attr("x2", w - 10).attr("y1", y(t)).attr("y2", y(t));
		}
		wiSvg.append("text").attr("class", "wy-axis-lbl").attr("x", 24).attr("y", y(1) + 3).attr("text-anchor", "end").text("100%");
		wiSvg.append("text").attr("class", "wy-axis-lbl").attr("x", 24).attr("y", y(0.5) + 3).attr("text-anchor", "end").text("50%");
		const area = d3.area().x((_, k) => x(k)).y0(y(0)).y1((d) => y(d.pct)).curve(d3.curveMonotoneX);
		const line = d3.line().x((_, k) => x(k)).y((d) => y(d.pct)).curve(d3.curveMonotoneX);
		wiSvg.append("path").attr("class", "whatif-area").attr("d", area(sim.series));
		wiSvg.append("path").attr("class", "whatif-line").attr("d", line(sim.series));
		wiSvg.append("circle").attr("class", "cmp-dot-a").attr("r", 3.5).attr("cx", x(sim.series.length - 1)).attr("cy", y(sim.statewidePct));
		return sim;
	}
	function syncWhatIfUi(whatIf) {
		const active = Boolean(whatIf);
		wiApply.setAttribute("aria-pressed", String(active));
		wiApply.textContent = active ? "Updating 3D Map (Live)" : "Preview on 3D Map";
		wiReset.hidden = !active;
		if (wiBanner) {
			wiBanner.hidden = !active;
			if (active) {
				wiBanner.querySelector(".js-wi-btext").textContent = `What-If (+${whatIf.horizon} mo · ${whatIf.snowPct}% snow · ${whatIf.precipPct}% precip · ${whatIf.demandDelta > 0 ? "+" : ""}${whatIf.demandDelta}% demand) → ${fmtPct(whatIf.statewidePct)} full by ${fmtMonth(whatIf.endDate)}`;
			}
		}
	}
	for (const inp of [ wiSnow, wiPrecip, wiDemand, wiHorizon ]) {
		inp.addEventListener("input", () => {
			const sim = computeWhatIf(store.get().dateIndex);
			if (store.get().whatIf) store.set({ whatIf: sim });
		});
	}
	el.querySelectorAll(".whatif-presets button").forEach((b) => b.addEventListener("click", () => {
		const p = WI_PRESETS[b.dataset.preset];
		if (!p) return;
		wiSnow.value = p.snow;
		wiPrecip.value = p.precip;
		wiDemand.value = p.demand;
		wiHorizon.value = p.horizon;
		const sim = computeWhatIf(store.get().dateIndex);
		if (store.get().whatIf) store.set({ whatIf: sim });
	}));
	wiApply.addEventListener("click", () => {
		if (store.get().whatIf) {
			store.set({ whatIf: null });
		} else {
			const sim = computeWhatIf(store.get().dateIndex);
			store.set({ whatIf: sim, playing: false });
			document.getElementById("map")?.scrollIntoView({ behavior: "smooth", block: "start" });
		}
	});
	wiReset.addEventListener("click", () => store.set({ whatIf: null }));

	// ---- 5. Water-Year Comparison (Oct -> Sep Spaghetti Chart) ----
	const wyData = waterYearSeries(data);
	const wySvg = d3.select(el.querySelector(".js-wy-svg"));
	const wyChips = el.querySelector(".js-wy-chips");
	const WY_LABELS = [ "Oct", "Nov", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep" ];
	wyChips.innerHTML = wyData.years.map((y) => `<button type="button" data-wy="${y.wy}">WY ${String(y.wy).slice(-2)}</button>`).join("");
	wyChips.addEventListener("click", (e) => {
		const b = e.target.closest("button[data-wy]");
		if (!b) return;
		const wy = +b.dataset.wy;
		const entry = wyData.years.find((y) => y.wy === wy);
		if (!entry) return;
		// Jump to April (peak snow/spring) of that water year, or first available month.
		const targetIdx = entry.indices[6] >= 0 ? entry.indices[6] : entry.indices.find((k) => k >= 0);
		if (targetIdx >= 0) store.set({ dateIndex: targetIdx, playing: false });
	});
	function renderWaterYears(dateIndex) {
		const d = data.dates[dateIndex];
		const curWY = d.getMonth() >= 9 ? d.getFullYear() + 1 : d.getFullYear();
		const curSlot = (d.getMonth() + 3) % 12;
		wyChips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.wy === curWY)));
		const node = wySvg.node();
		const w = Math.max(240, node.clientWidth || 420);
		const h = 152;
		wySvg.attr("viewBox", `0 0 ${w} ${h}`).selectAll("*").remove();
		const x = d3.scaleLinear().domain([ 0, 11 ]).range([ 32, w - 12 ]);
		const y = d3.scaleLinear().domain([ 0, 1 ]).range([ h - 22, 10 ]);
		for (const t of [ 0.25, 0.5, 0.75, 1 ]) {
			wySvg.append("line").attr("class", "chart-grid").attr("x1", 32).attr("x2", w - 12).attr("y1", y(t)).attr("y2", y(t));
		}
		wySvg.append("text").attr("class", "wy-axis-lbl").attr("x", 28).attr("y", y(1) + 3).attr("text-anchor", "end").text("100%");
		wySvg.append("text").attr("class", "wy-axis-lbl").attr("x", 28).attr("y", y(0.5) + 3).attr("text-anchor", "end").text("50%");
		WY_LABELS.forEach((lbl, k) => {
			if (w < 340 && k % 2 === 1) return;
			wySvg.append("text").attr("class", "wy-axis-lbl").attr("x", x(k)).attr("y", h - 6).attr("text-anchor", "middle").text(lbl);
		});
		const line = d3.line().defined((v) => v !== null).x((_, k) => x(k)).y((v) => y(v)).curve(d3.curveMonotoneX);
		// Background water years
		for (const yr of wyData.years) {
			if (yr.wy === curWY || yr.wy === 2015 || yr.wy === 2023) continue;
			wySvg.append("path").attr("class", "wy-line-bg").attr("d", line(yr.slots)).append("title").text(`WY ${yr.wy}`);
		}
		// Historical median
		wySvg.append("path").attr("class", "wy-line-med").attr("d", line(wyData.median));
		// Reference extremes: WY 2015 trough & WY 2023 atmospheric-river year
		const y2015 = wyData.years.find((yr) => yr.wy === 2015);
		const y2023 = wyData.years.find((yr) => yr.wy === 2023);
		if (y2015) wySvg.append("path").attr("class", "wy-line-2015").attr("d", line(y2015.slots)).append("title").text("WY 2015 (drought trough)");
		if (y2023) wySvg.append("path").attr("class", "wy-line-2023").attr("d", line(y2023.slots)).append("title").text("WY 2023 (atmospheric rivers)");
		// Active water year on top
		const yCur = wyData.years.find((yr) => yr.wy === curWY);
		if (yCur) {
			wySvg.append("path").attr("class", "wy-line-cur").attr("d", line(yCur.slots)).append("title").text(`WY ${curWY} (selected)`);
			if (yCur.slots[curSlot] !== null) {
				wySvg.append("circle").attr("class", "cmp-dot-a").attr("r", 4).attr("cx", x(curSlot)).attr("cy", y(yCur.slots[curSlot]));
			}
		}
	}

	function render(s) {
		renderEras(s.dateIndex);
		renderCompare(s.dateIndex);
		computeWhatIf(s.dateIndex);
		syncWhatIfUi(s.whatIf);
		renderWaterYears(s.dateIndex);
		updateExportLabel(s.selected);
	}

	store.subscribe((s, changed) => {
		if (changed.includes("selected") && s.selected && data.byId.get(s.selected)?.hasData && !data.byId.get(s.selected)?.floodControl) {
			cmpA = s.selected;
			selA.value = cmpA;
			// Picking the reservoir that is already on the other side would compare it with itself:
			// move the other side to Shasta (Oroville when Shasta itself is picked).
			if (cmpB === cmpA) {
				cmpB = cmpA === "SHA" ? (pickId("ORO") || trackedSorted.find((r) => r.id !== cmpA)?.id) : (pickId("SHA") || trackedSorted.find((r) => r.id !== cmpA)?.id);
				selB.value = cmpB;
			}
		}
		if (changed.includes("dateIndex") || changed.includes("selected") || changed.includes("whatIf")) render(s);
	});

	const ro = new ResizeObserver(() => {
		const i = store.get().dateIndex;
		renderCompare(i);
		computeWhatIf(i);
		renderWaterYears(i);
	});
	ro.observe(cmpSvg.node());
	render(store.get());
	return { render };
}
