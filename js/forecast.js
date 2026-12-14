// Statewide storage outlook: where the tracked reservoirs could be over the next months, from how
// storage actually changed over the same months in every past year on the page (an "analog" outlook,
// not a weather forecast). Each past year gives one path: its % full k months after the start month,
// divided by its % full in the start month, applied to today's % full. Years whose precipitation so
// far this water year was closest to this year's count more, so a wet winter so far leans the outlook
// wetter. The band runs from the 5th to the 95th percentile of the weighted paths, and no path goes
// above the fullest the state has been in that calendar month.
// Checked against the record (starting from every past month with at least four earlier years): six months
// ahead the middle line was off by about 9 points of capacity on average, and the real value fell inside
// the band about 4 times in 5.

const WEIGHT_WIDTH = 90;   // percentage points of water-year-to-date precipitation at which a year counts e^-1 as much

function quantile(pairs, q) {
	// pairs: [value, weight], sorted by value
	const total = pairs.reduce((s, [ , w ]) => s + w, 0);
	let acc = 0;
	for (const [ v, w ] of pairs) {
		acc += w;
		if (acc >= q * total) return v;
	}
	return pairs[pairs.length - 1][0];
}

export function storageOutlook(data, horizon = 6, from = data.totals.length - 1) {
	const pct = data.totals.map((t) => (t.reporting ? t.pct : null));
	const start = pct[from];
	if (start === null || start === undefined) return null;
	const cm = data.calMonth[from];
	const wet = data.precip?.loaded ? data.precip.series.sierra.wytd : null;
	const nowWet = wet ? wet[from] : null;
	// The fullest the state has been in each calendar month: no path goes above it (flood space is kept empty in winter).
	const top = Array(12).fill(0);
	pct.forEach((v, i) => { if (v !== null) top[data.calMonth[i]] = Math.max(top[data.calMonth[i]], v); });
	const analogs = [];
	for (let i = 0; i + horizon <= from; i++) {
		if (data.calMonth[i] !== cm || pct[i] === null || !pct[i]) continue;
		const path = [];
		for (let k = 1; k <= horizon; k++) {
			const v = pct[i + k];
			if (v === null || v === undefined) { path.length = 0; break; }
			const m = (cm + k) % 12;
			path.push(Math.max(0, Math.min(top[m] || 1, (start * v) / pct[i])));
		}
		if (!path.length) continue;
		const w = nowWet !== null && wet[i] !== null ? Math.exp(-(((wet[i] - nowWet) / WEIGHT_WIDTH) ** 2)) : 1;
		analogs.push({ year: data.dates[i].getFullYear(), at: i, path, weight: Math.max(w, 0.02), wet: wet ? wet[i] : null });
	}
	if (analogs.length < 4) return null;
	const last = data.dates[from];
	const steps = [];
	for (let k = 1; k <= horizon; k++) {
		const pairs = analogs.map((a) => [ a.path[k - 1], a.weight ]).sort((x, y) => x[0] - y[0]);
		steps.push({
			date: new Date(last.getFullYear(), last.getMonth() + k, 1),
			median: quantile(pairs, 0.5),
			lo: quantile(pairs, 0.05),
			hi: quantile(pairs, 0.95),
		});
	}
	const cap = data.totals[from].capacity;
	return { from, start, capacity: cap, steps, analogs, nowWet, horizon };
}

// Interactive What-If Drought Simulator: projects every tracked reservoir forward `horizon` months
// from `from` using each reservoir's historical seasonal change scaled by custom snowpack (% normal),
// winter precipitation (% normal), and urban/ag demand delta (-20%..+20%).
export function simulateWhatIf(data, { from = data.totals.length - 1, snowPct = 100, precipPct = 100, demandDelta = 0, horizon = 12 } = {}) {
	const tracked = data.tracked;
	// Historical average month-to-month delta (fraction of capacity) per reservoir & calendar month.
	const seasonal = new Map();
	for (const r of tracked) {
		const sums = Array(12).fill(0);
		const cnts = Array(12).fill(0);
		for (let i = 1; i < r.series.length; i++) {
			const a = r.series[i - 1], b = r.series[i];
			if (a !== null && b !== null) {
				const m = data.calMonth[i];
				sums[m] += (b - a) / r.capacity;
				cnts[m]++;
			}
		}
		seasonal.set(r.id, sums.map((s, m) => (cnts[m] ? s / cnts[m] : 0)));
	}
	const cur = new Map();
	for (const r of tracked) {
		const v = r.series[from];
		cur.set(r.id, v === null ? null : v / r.capacity);
	}
	const startDate = data.dates[from];
	const totalCap = tracked.reduce((a, r) => a + r.capacity, 0);
	const snowScale = snowPct / 100;
	const precipScale = precipPct / 100;
	const demandScale = 1 + demandDelta / 100;
	const series = [ { date: startDate, pct: data.totals[from].pct } ];
	for (let k = 1; k <= horizon; k++) {
		const d = new Date(startDate.getFullYear(), startDate.getMonth() + k, 1);
		const m = d.getMonth(); // 0=Jan .. 11=Dec
		let stor = 0, cap = 0;
		for (const r of tracked) {
			const p = cur.get(r.id);
			if (p === null) continue;
			const baseDelta = seasonal.get(r.id)[m];
			let adj;
			if (baseDelta >= 0) {
				// Refill months: Nov–Mar driven by rain/runoff (precip), Apr–Jul driven by Sierra snowmelt.
				const isMelt = m >= 3 && m <= 6;
				const driver = isMelt ? (0.65 * snowScale + 0.35 * precipScale) : (0.75 * precipScale + 0.25 * snowScale);
				// Subtle extra inflow penalty if demand is high even in refill months.
				adj = baseDelta * driver - Math.max(0, demandScale - 1) * 0.012;
			} else {
				// Drawdown months: scaled by demand and slightly eased when snow/precip are abundant.
				const wetEase = Math.max(0.75, Math.min(1.25, 1 - ((snowScale + precipScale) * 0.5 - 1) * 0.18));
				adj = baseDelta * demandScale * wetEase;
			}
			const next = Math.max(0.03, Math.min(0.98, p + adj));
			cur.set(r.id, next);
			stor += next * r.capacity;
			cap += r.capacity;
		}
		series.push({ date: d, pct: cap ? stor / cap : 0 });
	}
	const endDate = series[series.length - 1].date;
	let endStor = 0, lowCount = 0;
	for (const r of tracked) {
		const p = cur.get(r.id);
		if (p === null) continue;
		endStor += p * r.capacity;
		if (p < 0.4) lowCount++;
	}
	const statewidePct = totalCap ? endStor / totalCap : 0;
	const endCm = endDate.getMonth();
	// Average statewide % full for the target calendar month.
	const hist = data.totals.filter((_, idx) => data.calMonth[idx] === endCm && data.totals[idx].reporting).map((t) => t.pct);
	const histAvg = hist.length ? hist.reduce((a, b) => a + b, 0) / hist.length : null;
	return {
		from,
		horizon,
		snowPct,
		precipPct,
		demandDelta,
		endDate,
		statewidePct,
		statewideMAF: endStor / 1e6,
		ofAvg: histAvg ? statewidePct / histAvg : null,
		lowCount,
		perReservoir: cur,
		series,
	};
}

// Group statewide storage into California Water Years (Oct = slot 0 .. Sep = slot 11) for the spaghetti chart.
export function waterYearSeries(data) {
	const byWY = new Map();
	data.dates.forEach((d, i) => {
		const m = d.getMonth();
		const wy = m >= 9 ? d.getFullYear() + 1 : d.getFullYear();
		const slot = (m + 3) % 12; // Oct=0, Nov=1, ..., Sep=11
		if (!byWY.has(wy)) byWY.set(wy, { wy, slots: Array(12).fill(null), indices: Array(12).fill(-1) });
		const entry = byWY.get(wy);
		entry.slots[slot] = data.totals[i].pct;
		entry.indices[slot] = i;
	});
	const years = [ ...byWY.values() ].sort((a, b) => a.wy - b.wy);
	const median = Array.from({ length: 12 }, (_, slot) => {
		const vals = years.map((y) => y.slots[slot]).filter((v) => v !== null).sort((a, b) => a - b);
		return vals.length ? vals[Math.floor(vals.length / 2)] : null;
	});
	return { years, median };
}
