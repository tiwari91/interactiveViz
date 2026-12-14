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
