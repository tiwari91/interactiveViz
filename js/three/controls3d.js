// Overlay controls for the 3D view: drought replay, compare, sky and quality.
import { PRESETS } from "./sky.js";
import { fmtMonth, fmtPct } from "../scales.js";

// The largest reservoirs, quoted in each compare half so the same lakes can be read side by side.
const KEY = [ "SHA", "ORO", "FOL", "NML" ];
const short = (name) => name.replace(/ \(.*\)$/, "").replace(/ (Dam|Reservoir|Lake)$/, "");

export function createControls3D(stage, data, handlers) {
	const bar = document.createElement("div");
	bar.className = "controls-3d";
	bar.hidden = true;
	bar.innerHTML = `
		<button type="button" class="chip js-replay" aria-pressed="false" title="Drought replay">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg><span>Drought replay</span>
		</button>
		<button type="button" class="chip js-follow" aria-pressed="false" title="While playing, the camera follows the driest large reservoir">
			<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" stroke-width="1.8"/></svg><span>Follow</span>
		</button>
		<button type="button" class="chip js-compare" aria-pressed="false" title="Compare two months">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4 7h5v10H4zM15 7h5v10h-5z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><span>Compare</span>
		</button>
		<button type="button" class="chip js-links" aria-pressed="false" title="Show every reservoir's river-gauge links (data, not rivers)">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18c4-9 12-9 16 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.5 2.5"/><circle cx="4" cy="18" r="2"/></svg><span>Gauge links</span>
		</button>
		<label class="chip select-chip"><span class="sr-only">Camera viewpoint</span>
			<select class="js-view" aria-label="Camera viewpoint">
				<option value="">Views…</option>
				<option value="overview">State overview</option>
				<option value="sierra">Sierra spine</option>
				<option value="SHA">Shasta Dam</option>
				<option value="ORO">Oroville Spillway</option>
				<option value="delta">Delta &amp; Aqueduct</option>
				<option value="socal">SoCal terminus</option>
			</select>
		</label>
		<button type="button" class="chip js-snap" title="Download a clean annotated PNG of this 3D view">
			<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h3l1.5-2h7L17 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm8 3.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><span>Save PNG</span>
		</button>
		<label class="chip select-chip"><span class="sr-only">Time of day</span>
			<select class="js-sky" aria-label="Time of day">
				${Object.entries(PRESETS).map(([ k, p ]) => `<option value="${k}">${p.label}</option>`).join("")}
			</select>
		</label>
		<label class="chip select-chip"><span class="sr-only">Quality</span>
			<select class="js-quality" aria-label="Render quality">
				<option value="low">Low quality</option>
				<option value="high">High quality</option>
			</select>
		</label>`;
	stage.appendChild(bar);

	const split = document.createElement("div");
	split.className = "compare-split";
	split.hidden = true;
	split.innerHTML = `
		<div class="compare-tag compare-left">
			<select class="js-compare-month" aria-label="Month on the left">
				${data.months.map((m, i) => `<option value="${i}">${fmtMonth(data.dates[i])}</option>`).join("")}
			</select>
			<p class="compare-stat js-stat-left" aria-live="polite"></p>
		</div>
		<div class="compare-tag compare-right">
			<span class="js-compare-now"></span>
			<select class="js-compare-right" aria-label="Month on the right">
				${data.months.map((m, i) => `<option value="${i}">${fmtMonth(data.dates[i])}</option>`).join("")}
			</select>
			<p class="compare-stat js-stat-right" aria-live="polite"></p>
		</div>
		<button type="button" class="compare-exit">Close then and now</button>
		<div class="compare-handle" role="slider" tabindex="0" aria-label="Compare divider" aria-valuemin="5" aria-valuemax="95" aria-valuenow="50"><span></span></div>`;
	stage.appendChild(split);

	const $ = (s, root = bar) => root.querySelector(s);
	$(".js-replay").addEventListener("click", () => handlers.replay());
	$(".js-follow").addEventListener("click", () => handlers.follow());
	if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
		$(".js-follow").disabled = true;
		$(".js-follow").title = "Camera follow is off while the system asks for reduced motion";
	}
	$(".js-compare").addEventListener("click", () => handlers.compare());
	$(".js-links").addEventListener("click", () => handlers.links());
	$(".js-view").addEventListener("change", (e) => {
		const v = e.target.value;
		e.target.value = "";
		if (v && handlers.view) handlers.view(v);
	});
	$(".js-snap").addEventListener("click", () => { if (handlers.snap) handlers.snap(); });
	$(".js-sky").addEventListener("change", (e) => handlers.sky(e.target.value));
	$(".js-quality").addEventListener("change", (e) => handlers.quality(e.target.value));
	split.querySelector(".js-compare-month").addEventListener("change", (e) => handlers.compareMonth(+e.target.value));

	split.querySelector(".js-compare-right").addEventListener("change", (e) => handlers.rightMonth(+e.target.value));
	split.querySelector(".compare-exit").addEventListener("click", () => {
		handlers.compare();
		$(".js-compare").focus();
	});

	const handle = split.querySelector(".compare-handle");
	let frac = 0.5;
	let stacked = false;
	let lakeOf;
	let wasOn = false;
	// On one dam's land the line stays in the part of the picture beside the detail card.
	const leastFrac = () => {
		const card = stage.querySelector(".detail-card");
		if (stacked || !split.classList.contains("on-land") || !card || card.hidden) return 0.05;
		return Math.min(0.6, Math.max(0.05, (card.offsetLeft + card.offsetWidth + 130) / stage.clientWidth));
	};
	const setFrac = (f) => {
		frac = Math.min(0.95, Math.max(leastFrac(), f));
		split.style.setProperty("--split", `${frac * 100}%`);
		handle.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
		handlers.divider(frac);
	};
	handle.addEventListener("pointerdown", (e) => {
		handle.setPointerCapture(e.pointerId);
		e.stopPropagation();
		const move = (ev) => {
			const r = stage.getBoundingClientRect();
			setFrac(stacked ? (ev.clientY - r.top) / r.height : (ev.clientX - r.left) / r.width);
		};
		const up = () => {
			handle.removeEventListener("pointermove", move);
			handle.removeEventListener("pointerup", up);
		};
		handle.addEventListener("pointermove", move);
		handle.addEventListener("pointerup", up);
	});
	handle.addEventListener("keydown", (e) => {
		if (e.key === "ArrowLeft" || e.key === "ArrowUp") setFrac(frac - 0.05);
		if (e.key === "ArrowRight" || e.key === "ArrowDown") setFrac(frac + 0.05);
		if (e.key === "Home") setFrac(0);
		if (e.key === "End") setFrac(0.95);
		if (/^(Arrow|Home|End)/.test(e.key)) e.preventDefault();
	});
	setFrac(0.5);

	const stageRoot = stage.closest?.("#stage") || stage.parentElement || stage;
	return {
		// How far down the toolbar reaches from the top of the stage with no detail card open (it wraps
		// beside one), also while it is still hidden.
		barBottom() {
			const was = bar.hidden;
			bar.hidden = false;
			bar.style.maxWidth = "calc(100% - 24px)";
			const y = bar.offsetTop + bar.offsetHeight;
			bar.style.maxWidth = "";
			bar.hidden = was;
			return y;
		},
		show(on) {
			bar.hidden = !on;
			if (!on) {
				split.hidden = true;
				delete stageRoot.dataset.sky;
			}
		},
		// land: the dam shown on its real land, if one is: { r, metres(i): its water level in month i, or null }.
		setState({ replaying, comparing, links, sky, quality, compareIndex, dateIndex, follow, land = null }) {
			bar.dataset.sky = sky;
			if (!bar.hidden) stageRoot.dataset.sky = sky;
			$(".js-follow").setAttribute("aria-pressed", String(Boolean(follow)));
			$(".js-links").setAttribute("aria-pressed", String(Boolean(links)));
			$(".js-replay").setAttribute("aria-pressed", String(replaying));
			$(".js-replay span").textContent = replaying ? "Stop replay" : "Drought replay";
			$(".js-compare").setAttribute("aria-pressed", String(comparing));
			$(".js-sky").value = sky;
			$(".js-quality").value = quality;
			split.hidden = !comparing;
			split.querySelector(".js-compare-month").value = String(compareIndex);
			split.querySelector(".js-compare-now").textContent = fmtMonth(data.dates[dateIndex]);
			split.classList.toggle("on-land", Boolean(land));
			$(".js-compare span").textContent = land ? "Then and now" : "Compare";
			$(".js-compare").title = land ? "Drag a line between two months of this lake" : "Compare two months";
			split.querySelector(".js-compare-right").value = String(dateIndex);
			if (land && comparing && split.hidden === false && !wasOn) {
				const least = leastFrac();
				setFrac(least > 0.05 ? (least - 130 / stage.clientWidth + 1) / 2 : 0.5);
			}
			wasOn = Boolean(land) && comparing;
			// Months without a reading for this lake cannot be picked.
			if (comparing && land?.r.id !== lakeOf) {
				lakeOf = land?.r.id;
				for (const s of split.querySelectorAll("select")) for (const o of s.options) {
					const none = Boolean(land) && land.r.series[+o.value] === null;
					o.disabled = none;
					o.textContent = fmtMonth(data.dates[+o.value]) + (none ? " (no reading)" : "");
				}
			}
			const own = (i, other) => {
				const v = land.r.series[i];
				if (v === null) return "No reading for this lake in this month, so no water is drawn.";
				const [ a, b ] = [ land.metres(i), land.metres(other) ];
				const d = a === null || b === null ? 0 : Math.round(a - b);
				return `<strong>${fmtPct(v / land.r.capacity)}</strong> full${d ? `<span class="compare-keys">water ${Math.abs(d)} m ${d > 0 ? "higher" : "lower"}</span>` : ""}`;
			};
			const stat = (i) => {
				const keys = KEY.map((id) => data.reservoirs.find((r) => r.id === id)).filter(Boolean)
					.map((r) => `${short(r.name)} ${fmtPct(r.series[i] === null ? null : r.series[i] / r.capacity)}`);
				return `<strong>${fmtPct(data.totals[i].pct)}</strong> full statewide<span class="compare-keys">${keys.map((k) => `<span>${k}</span>`).join(" · ")}</span>`;
			};
			split.querySelector(".js-stat-left").innerHTML = land ? own(compareIndex, dateIndex) : stat(compareIndex);
			split.querySelector(".js-stat-right").innerHTML = land ? own(dateIndex, compareIndex) : stat(dateIndex);
		},
		get divider() {
			return frac;
		},
		// Portrait stages split top (picked month) / bottom (current month).
		get stacked() {
			return stacked;
		},
		setStacked(on) {
			stacked = on;
			split.classList.toggle("stacked", on);
			handle.setAttribute("aria-orientation", on ? "vertical" : "horizontal");
			split.querySelector(".js-compare-month").setAttribute("aria-label", on ? "Month on top" : "Month on the left");
		},
		tagRects: () => (split.hidden ? [] : [ ...split.querySelectorAll(".compare-tag") ].map((t) => t.getBoundingClientRect())),
	};
}
