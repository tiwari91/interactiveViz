// A short card for first-time visitors: what the map shows, this month's statewide figure
// (from the data, never typed in), and two ways in. Closed for good once dismissed.
import { fmtPct, fmtMonthLong } from "./scales.js";

const KEY = "cdi-welcome-seen";

export function createWelcome(stage, store, data, { skip = false, onTour = null } = {}) {
	let seen = false;
	try {
		seen = localStorage.getItem(KEY) === "1";
	} catch (e) { /* storage unavailable */ }
	if (seen || skip) return null;

	const i = store.get().dateIndex;
	const t = data.totals[i];
	const el = document.createElement("section");
	el.className = "welcome";
	el.setAttribute("aria-labelledby", "welcome-title");
	const avg = t.ofAvg ? `, ${fmtPct(t.ofAvg)} of the usual level for ${d3.timeFormat("%B")(data.dates[i])}` : "";
	const last = data.dates.length - 1;
	const now = document.querySelector(".then-now") && i !== last ? ` Press <strong>Now</strong> by the timeline for ${fmtMonthLong(data.dates[last])}: ${fmtPct(data.totals[last].pct)}.` : "";
	el.innerHTML = `
		<button type="button" class="welcome-close" aria-label="Close">&times;</button>
		<h2 id="welcome-title">How full were California’s reservoirs?</h2>
		<p>Each lake on the map rises and falls with its real storage, month by month from ${fmtMonthLong(data.dates[0])} to ${fmtMonthLong(data.dates[data.dates.length - 1])}.</p>
		<p>You are looking at <strong>${fmtMonthLong(data.dates[i])}</strong>. The ${data.tracked.length} tracked reservoirs held <strong>${fmtPct(t.pct)}</strong> of their capacity${avg}.${now}</p>
		<div class="welcome-actions">
			${onTour ? `<button type="button" class="welcome-tour">Take the guided tour</button>` : ""}
			<button type="button" class="welcome-play">Play the drought replay</button>
			<button type="button" class="welcome-explore">Explore the map</button>
		</div>`;
	stage.appendChild(el);

	let open = true;
	const close = () => {
		if (!open) return;
		open = false;
		el.remove();
		try {
			localStorage.setItem(KEY, "1");
		} catch (e) { /* storage unavailable */ }
	};
	el.querySelector(".welcome-close").addEventListener("click", close);
	el.querySelector(".welcome-explore").addEventListener("click", close);
	el.querySelector(".welcome-tour")?.addEventListener("click", () => {
		close();
		onTour();
	});
	el.querySelector(".welcome-play").addEventListener("click", () => {
		close();
		// In 3D the replay flies the camera along the drought; elsewhere the timeline plays.
		const replay = store.get().mode === "3d" ? document.querySelector(".js-replay") : null;
		if (replay && replay.offsetParent !== null) replay.click();
		else store.set({ playing: true });
	});
	el.addEventListener("keydown", (e) => {
		if (e.key === "Escape") close();
	});
	// Picking a lake or switching view means the visitor has found their way in.
	const off = store.subscribe((s, changed) => {
		if (changed.includes("selected") || changed.includes("mode")) {
			close();
			if (typeof off === "function") off();
		}
	});
	return { el, close, get open() { return open; } };
}
