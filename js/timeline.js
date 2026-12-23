// Timeline: play/pause, a scrubber over a statewide storage sparkline, date readout,
// and the Then / Now switch between the original work's month and the latest one.
import { ORIGINAL_MONTH } from "./data.js";
import { fmtMonth, fmtMonthLong, fmtPct } from "./scales.js";

const d3 = window.d3;
const PLAY = "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M7 4.5v15l13-7.5z\"/></svg>";
const PAUSE = "<svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M6 4h4.5v16H6zM13.5 4H18v16h-4.5z\"/></svg>";
// Playback lasts about 90 s however long the record is (slow enough to follow each year), within these bounds per month.
const STEP_MS = (n) => Math.max(320, Math.min(840, 90000 / n));
const SPEEDS = [ 1, 2, 4 ];

export function createTimeline(el, { months, dates, totals, droughtPeriods, provisional }, store, events = [], { onThenNow = () => {} } = {}) {
	const baseMs = STEP_MS(dates.length);
	let speed = 1;
	const provFrom = provisional.indexOf(true);
	// Then: the month of the 2016 work. Now: the latest in the data. Month, % and marks come from the data.
	const pair = [ [ "Then", months.indexOf(ORIGINAL_MONTH) ], [ "Now", dates.length - 1 ] ];
	const hasPair = pair[0][1] >= 0 && pair[0][1] !== pair[1][1];
	const pairButton = ([ word, i ]) => {
		const t = totals[i];
		const marks = [ provisional[i] ? "provisional" : "", t.filled.length ? `${t.filled.length} filled in` : "" ].filter(Boolean);
		const names = t.filled.map((r) => r.name.replace(/ \(.*\)$/, "")).join(", ");
		return `<button type="button" data-index="${i}" aria-pressed="false" class="${marks.length ? "is-provisional" : ""}" aria-label="${word}: ${fmtMonthLong(dates[i])}, ${fmtPct(t.pct)} full${marks.length ? `, ${marks.join(", ")}` : ""}" title="${fmtMonthLong(dates[i])}, ${fmtPct(t.pct)} full${provisional[i] ? ", provisional data" : ""}${names ? `. Not reported yet, filled in: ${names}` : ""}">
			<span class="tn-word">${word}${marks.length ? ` <em>${marks[0]}</em>` : ""}</span>
			<span class="tn-month">${fmtMonth(dates[i])}<b class="num">${fmtPct(t.pct)}</b></span></button>`;
	};
	el.innerHTML = `
		<div class="tl-buttons">
			<button type="button" class="step-btn" data-step="-1" aria-label="Previous month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.5v14H6zM20 5v14L9 12z"/></svg></button>
			<button type="button" class="play-btn" aria-label="Play timeline">${PLAY}</button>
			<button type="button" class="step-btn" data-step="1" aria-label="Next month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM4 5v14l11-7z"/></svg></button>
		</div>
		<div class="track">
			<div class="event-flags" role="group" aria-label="Key events">${events.map((e) => `<button type="button" class="event-btn event-flag" data-event="${e.id}" data-index="${e.i}" aria-label="${e.name}, ${fmtMonthLong(dates[e.i])}, ${e.detail}. Jump to this month." title="${e.name}, ${fmtMonth(dates[e.i])}"><span class="event-name">${e.short || e.name}</span><span class="event-year num">${dates[e.i].getFullYear()}</span></button>`).join("")}</div>
			<span class="hover-label num" hidden></span>
			<svg aria-hidden="true"></svg>
			<input type="range" min="0" max="${dates.length - 1}" step="1" aria-label="Month">
		</div>
		<div class="tl-date">
			${hasPair ? `<div class="then-now" role="group" aria-label="Then and now">${pair.map(pairButton).join("")}</div>` : ""}
			<div class="date-readout" aria-hidden="true"><span class="month"></span><span class="meta"></span></div>
		</div>
		<button type="button" class="speed-btn" aria-label="Playback speed 1x">1×</button>`;
	const btn = el.querySelector(".play-btn");
	const input = el.querySelector("input");
	const speedBtn = el.querySelector(".speed-btn");
	const svg = d3.select(el.querySelector(".track svg"));
	const monthEl = el.querySelector(".month");
	const flags = [ ...el.querySelectorAll(".event-flag") ];
	flags.forEach((b) => b.addEventListener("click", () => store.set({ dateIndex: +b.dataset.index, playing: false })));
	const pairBtns = [ ...el.querySelectorAll(".then-now button") ];
	pairBtns.forEach((b, k) => b.addEventListener("click", () => {
		const i = +b.dataset.index;
		onThenNow(i, +pairBtns[1 - k].dataset.index);
		store.set({ dateIndex: i, playing: false });
	}));
	const metaEl = el.querySelector(".meta");
	let timer = null;
	let head = null;
	let xOf = null;
	let yOf = null;

	function drawSpark() {
		const track = el.querySelector(".track");
		const w = track.clientWidth;
		// The sparkline takes the track's height above the year labels (taller on desktop,
		// where the timeline panel shares a row with the key events).
		const h = Math.max(36, track.clientHeight - 18);
		// Thumb centre travels from 2px to w-2px; match it.
		const x = d3.scaleTime().domain(d3.extent(dates)).range([ 2, w - 2 ]);
		const y = d3.scaleLinear().domain([ 0, 1 ]).range([ h, 4 ]);
		xOf = x;
		yOf = y;
		svg.selectAll("*").remove();
		// Drought emergencies (from data/drought_periods.csv), labelled when there is room.
		for (const p of droughtPeriods) {
			const x0 = x(p.start);
			const bw = Math.max(0, x(p.end) - x0);
			svg.append("rect").attr("class", "drought-band").attr("x", x0).attr("width", bw).attr("y", 0).attr("height", h);
			svg.append("rect").attr("class", "drought-cap").attr("x", x0).attr("width", bw).attr("y", 0).attr("height", 2.5);
			const label = bw >= 118 ? "Drought emergency" : bw >= 50 ? "Drought" : "";
			if (label) {
				const t = svg.append("text").attr("class", "band-label").attr("x", x0 + 5).attr("y", 13).text(label).node();
				t.__band = [ x0, x0 + bw ];
			}
		}
		// Provisional months (not yet revised by the operators): a light hatch.
		if (provFrom >= 0) {
			svg.append("rect").attr("class", "provisional-band")
				.attr("x", x(dates[provFrom])).attr("width", Math.max(2, x(dates[dates.length - 1]) - x(dates[provFrom]) + 2))
				.attr("y", 0).attr("height", h);
		}
		const area = d3.area().x((_, i) => x(dates[i])).y0(h).y1((d) => y(d.pct)).curve(d3.curveMonotoneX);
		svg.append("path").attr("class", "spark-area").attr("d", area(totals));
		svg.append("path").attr("class", "spark-line").attr("d", area.lineY1()(totals));
		// Statewide extremes of the record: click to jump there and compare.
		const ext = [ [ "Low", d3.least(totals.keys(), (i) => totals[i].pct) ], [ "High", d3.greatest(totals.keys(), (i) => totals[i].pct) ] ];
		const mark = svg.selectAll(".extreme").data(ext).join("g").attr("class", "extreme")
			.attr("transform", ([ , i ]) => `translate(${x(dates[i])},${y(totals[i].pct)})`)
			.on("click", (_, [ , i ]) => store.set({ dateIndex: i, playing: false }));
		mark.append("title").text(([ k, i ]) => `${k === "Low" ? "Lowest" : "Highest"} month on record: ${fmtMonthLong(dates[i])}, ${fmtPct(totals[i].pct)} full. Click to jump.`);
		mark.append("circle").attr("r", 3);
		// High sits above its dot; Low sits below so it clears the drought-band labels along the top.
		// On a narrow track the event flags fill the space above, so only the dots (with their
		// tooltips) are kept.
		// A Low dot near the baseline would put its label on the event notch there, so it goes to the right instead.
		const lowBeside = ([ k, i ]) => k === "Low" && y(totals[i].pct) + 12 > h - 8;
		if (w >= 420) mark.append("text").attr("class", "extreme-label")
			.attr("x", (d) => (lowBeside(d) ? 6 : 0)).attr("y", (d) => (lowBeside(d) ? 3 : d[0] === "Low" ? 12 : -7))
			.attr("text-anchor", (d) => (lowBeside(d) ? "start" : "middle"))
			.text(([ k, i ]) => `${k} ${fmtPct(totals[i].pct)}`);
		// Key events (insights.js): small notches on the baseline under each flag; click to jump.
		svg.selectAll(".event-mark").data(events).join("path").attr("class", "event-mark")
			.attr("d", "M0 -7 L4.5 0 L-4.5 0 Z").attr("transform", (e) => `translate(${x(dates[e.i])},${h})`)
			.on("click", (_, e) => store.set({ dateIndex: e.i, playing: false }))
			.append("title").text((e) => `${e.name}, ${fmtMonthLong(dates[e.i])}. Click to jump.`);
		// The selected month: a line and a dot riding the storage curve.
		head = svg.append("g").attr("class", "playhead");
		head.append("line").attr("y1", 0).attr("y2", h);
		head.append("circle").attr("r", 4.5);
		placeFlags(x, w);
		const years = d3.timeYear.range(d3.timeYear.ceil(dates[0]), dates[dates.length - 1]);
		placeHead(store.get().dateIndex);
		// A tick for every year; labels thin out to every 2 or 5 years on narrow screens.
		const every = [ 1, 2, 5, 10 ].find((k) => (years.length / k) * 38 <= w) ?? 10;
		const ticks = svg.selectAll(".year-tick").data(years).join("g")
			.classed("minor", (d) => d.getFullYear() % every !== 0)
			.attr("class", "year-tick").attr("transform", (d) => `translate(${x(d)},0)`);
		ticks.append("line").attr("y1", h).attr("y2", h + 4);
		ticks.filter((d) => d.getFullYear() % every === 0)
			.append("text").attr("y", h + 15).attr("text-anchor", "middle").text(d3.timeFormat("%Y"));
	}

	// Flags above the track, one per key event: a stem at the event's month and a label to its
	// right or left, on one of two rows. Every combination is tried and the one with no label
	// overlapping another label or a stem (fewest raised flags, labels to the right) wins. On a
	// narrow track where no combination fits, the flag in the most collisions is left out (its
	// notch on the baseline stays) until the rest fit.
	function placeFlags(x, w) {
		flags.forEach((b) => (b.hidden = false));
		let fl = flags.map((b) => ({ b, px: x(dates[+b.dataset.index]), w: b.offsetWidth }));
		if (!fl.length) return;
		const boxOf = (f, side) => (side ? [ f.px - f.w, f.px ] : [ f.px, f.px + f.w ]);
		const solve = (list) => {
			let best = null;
			for (let c = 0; c < 4 ** list.length; c++) {
				const pick = list.map((f, k) => { const o = Math.floor(c / 4 ** k) % 4; return { f, row: o >> 1, side: o & 1, box: boxOf(f, o & 1), bad: 0 }; });
				let bad = 0;
				pick.forEach((a, i) => {
					if (a.box[0] < 0 || a.box[1] > w) { bad += 3; a.bad += 3; }
					pick.forEach((b, j) => {
						if (i === j) return;
						if (a.row === b.row && i < j && a.box[0] < b.box[1] + 6 && b.box[0] < a.box[1] + 6) { bad += 2; a.bad += 2; b.bad += 2; }
						// A raised flag's stem runs down through the lower row.
						if (b.row > a.row && b.f.px > a.box[0] - 3 && b.f.px < a.box[1] + 3) { bad += 1; a.bad += 1; b.bad += 1; }
					});
				});
				const cost = bad * 100 + pick.reduce((n, a) => n + a.row * 3 + a.side, 0);
				if (!best || cost < best.cost) best = { cost, pick };
			}
			return best;
		};
		let best = solve(fl);
		while (best.cost >= 100 && fl.length > 1) {
			const worst = best.pick.reduce((m, a) => (a.bad >= m.bad ? a : m));
			worst.f.b.hidden = true;
			fl = fl.filter((f) => f !== worst.f);
			best = solve(fl);
		}
		for (const a of best.pick) {
			a.f.b.style.left = `${a.f.px}px`;
			a.f.b.dataset.row = a.row;
			a.f.b.dataset.side = a.side ? "left" : "right";
		}
	}

	function placeHead(i) {
		if (!head || !xOf) return;
		const px = xOf(dates[i]);
		head.attr("transform", `translate(${px},0)`);
		// Keep a drought-band label clear of the playhead: slide it to whichever side of the
		// line has room inside its band, or hide it while the line passes through.
		svg.selectAll(".band-label").each(function () {
			const [ b0, b1 ] = this.__band;
			const w = this.__w || (this.__w = this.getComputedTextLength());
			let lx = b0 + 5;
			let show = true;
			if (px > lx - 5 && px < lx + w + 5) {
				if (px + 6 + w <= b1 - 3) lx = px + 6;
				else if (px - 6 - w >= b0 + 2) lx = px - 6 - w;
				else show = false;
			}
			this.setAttribute("x", lx);
			this.style.display = show ? "" : "none";
		});
		head.select("circle").attr("cy", yOf(totals[i].pct));
	}

	function render({ dateIndex, playing }) {
		placeHead(dateIndex);
		flags.forEach((b) => b.setAttribute("aria-current", String(+b.dataset.index === dateIndex)));
		pairBtns.forEach((b) => b.setAttribute("aria-pressed", String(+b.dataset.index === dateIndex)));
		input.value = dateIndex;
		const t = totals[dateIndex];
		const label = fmtMonthLong(dates[dateIndex]);
		const prov = provisional[dateIndex];
		input.setAttribute("aria-valuetext", `${label}, ${fmtPct(t.pct)} of tracked capacity${prov ? ", provisional data" : ""}`);
		monthEl.textContent = fmtMonth(dates[dateIndex]);
		const dr = droughtPeriods.find((p) => dates[dateIndex] >= p.start && dates[dateIndex] <= p.end);
		metaEl.textContent = `${fmtPct(t.pct)} full, tracked${prov ? " · provisional" : ""}${dr ? " · state drought emergency" : ""}`;
		el.classList.toggle("is-provisional", prov);
		btn.innerHTML = playing ? PAUSE : PLAY;
		btn.setAttribute("aria-label", playing ? "Pause timeline" : "Play timeline");
	}

	function stop() {
		clearInterval(timer);
		timer = null;
	}

	function start() {
		stop();
		if (store.get().dateIndex >= dates.length - 1) store.set({ dateIndex: 0 });
		timer = setInterval(() => {
			const next = store.get().dateIndex + 1;
			if (next >= dates.length) store.set({ playing: false });
			else store.set({ dateIndex: next });
		}, baseMs / speed);
	}

	btn.addEventListener("click", () => store.set({ playing: !store.get().playing }));
	speedBtn.addEventListener("click", () => {
		speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
		speedBtn.textContent = `${speed}×`;
		speedBtn.setAttribute("aria-label", `Playback speed ${speed}x`);
		if (timer) start();
	});
	// Arrow keys step a month (Shift: a year), Space plays or pauses, unless a control has focus.
	document.addEventListener("keydown", (e) => {
		if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.("input, button, select, textarea, summary, [role=button], [role=application], .map-2d .res, .map-wood .wres, .compare-handle")) return;
		const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
		if (dir) {
			e.preventDefault();
			const next = Math.min(dates.length - 1, Math.max(0, store.get().dateIndex + dir * (e.shiftKey ? 12 : 1)));
			store.set({ dateIndex: next, playing: false });
		} else if (e.key === " ") {
			e.preventDefault();
			store.set({ playing: !store.get().playing });
		}
	});
	el.querySelectorAll(".step-btn").forEach((b) => b.addEventListener("click", () => {
		const next = Math.min(dates.length - 1, Math.max(0, store.get().dateIndex + Number(b.dataset.step)));
		store.set({ dateIndex: next, playing: false });
	}));
	// Hover: the month under the pointer, above the track.
	const hoverEl = el.querySelector(".hover-label");
	const track = el.querySelector(".track");
	track.addEventListener("pointermove", (e) => {
		if (!xOf || e.pointerType === "touch") return;
		const r = track.getBoundingClientRect();
		const d = xOf.invert(e.clientX - r.left);
		const i = Math.min(dates.length - 1, Math.max(0, d3.bisectCenter(dates, d)));
		hoverEl.hidden = false;
		hoverEl.textContent = fmtMonth(dates[i]);
		hoverEl.style.left = `${Math.min(r.width - 30, Math.max(30, xOf(dates[i])))}px`;
	});
	track.addEventListener("pointerleave", () => (hoverEl.hidden = true));
	input.addEventListener("input", () => store.set({ dateIndex: +input.value, playing: false }));

	store.subscribe((s, changed) => {
		if (changed.includes("playing")) (s.playing ? start() : stop());
		if (changed.includes("dateIndex") || changed.includes("playing")) render(s);
	});

	new ResizeObserver(drawSpark).observe(el.querySelector(".track"));
	render(store.get());
}
