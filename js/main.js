// Entry point: loads data, wires the store to the 2D/3D views, timeline, legend and summary.
import { loadData, monthsBehind, ORIGINAL_MONTH } from "./data.js";
import { createStore } from "./state.js";
import { createTooltip } from "./tooltip.js";
import { createZoomMenu } from "./zoomMenu.js";
import { createTimeline } from "./timeline.js";
import { createSummary } from "./summary.js";
import { renderLegend } from "./legend.js";
import { initTheme } from "./theme.js";
import { createMap2D } from "./map2d.js";
import { createView3D } from "./view3d.js";
import { createDetailCard } from "./detailCard.js";
import { createAudio } from "./audio/engine.js";
import { createLayers, createReservoirCard } from "./panels.js";
import { keyEvents, createCharts } from "./insights.js";
import { createResearchPanel } from "./research.js";
import { createYearCharts } from "./yearCharts.js";
import { initSoundControls } from "./audio/controls.js";
import { createWood } from "./wood/viewWood.js";
import { createProjection } from "./projection.js";
import { createWelcome } from "./welcome.js";
import { createTour } from "./tour.js";
import { createHands } from "./hands.js";

// On a phone the legend folds away behind "Legend", so the map is near the top of the screen;
// wider screens keep it open (its summary line is hidden there by CSS).
{
	const lw = document.getElementById("legendWrap");
	if (lw && window.matchMedia && window.matchMedia("(max-width: 700px)").matches) { lw.open = false; }
}
import { flowScale } from "./scales.js";
import { createRelease } from "./release.js";

const $ = (sel) => document.querySelector(sel);
const d3 = window.d3;

const MODE_KEY = "cdi-mode";

const MODES = [ "2d", "3d", "wood" ];

// 3D by default; an explicit ?mode= wins, then the visitor's last choice. No WebGL -> 2D
// (the wood view is plain SVG, so it works without WebGL too).
function initialMode(params) {
	const canvas = document.createElement("canvas");
	let gl = false;
	try {
		gl = Boolean(window.WebGLRenderingContext && (canvas.getContext("webgl2") || canvas.getContext("webgl")));
	} catch (e) { /* no WebGL */ }
	const ok = (m) => MODES.includes(m) && (gl || m !== "3d");
	const asked = params.get("mode");
	if (ok(asked)) return asked;
	try {
		const saved = localStorage.getItem(MODE_KEY);
		if (ok(saved)) return saved;
	} catch (e) { /* storage unavailable */ }
	return gl ? "3d" : "2d";
}

function setProgress(f, text) {
	const el = document.querySelector("#loading");
	el.querySelector(".loading-bar span").style.width = `${Math.round(f * 100)}%`;
	if (text) el.querySelector(".loading-text").textContent = text;
}

// Every count and date range in the page copy comes from the data.
function fillCounts(data) {
	const long = d3.timeFormat("%B %Y");
	const year = d3.timeFormat("%Y");
	const names = (list) => list.map((r) => r.name.replace(/ (Dam|Reservoir)$/, "")).join(" and ");
	const values = {
		mapped: data.reservoirs.length,
		reporting: data.reservoirs.filter((r) => r.hasData).length,
		tracked: data.tracked.length,
		"flood-names": names(data.floodControl),
		"no-data-names": names(data.noData),
		range: `${d3.timeFormat("%b %Y")(data.dates[0])} – ${d3.timeFormat("%b %Y")(data.dates[data.dates.length - 1])}`,
		first: long(data.dates[0]),
		last: long(data.dates[data.dates.length - 1]),
		"first-year": year(data.dates[0]),
		"last-year": year(data.dates[data.dates.length - 1]),
		gauges: data.gauges.length,
		"gauges-flow": data.gauges.filter((g) => g.flow).length,
	};
	document.querySelectorAll("[data-count]").forEach((el) => {
		const v = values[el.dataset.count];
		if (v !== undefined) el.textContent = String(v);
	});
	const desc = document.querySelector("meta[name=description]");
	if (desc) desc.content = `Interactive 2D and 3D visualization of storage in ${values.reporting} California reservoirs, ${values["first-year"]} to ${values["last-year"]}.`;
}

// "Data through Nov 2026 · updated 12 Dec 2026" in the top bar and the footer, from the data
// files (data/data_status.json). A late refresh or an extra file that did not load is said too.
function showDataLine(data) {
	const st = data.status;
	const through = d3.timeFormat("%b %Y")(d3.timeParse("%Y-%m")(st.through));
	const upd = st.updated ? d3.timeFormat("%-d %b %Y")(d3.timeParse("%Y-%m-%d")(st.updated)) : null;
	const behind = monthsBehind(st.through);
	const names = { "snowpack_monthly.json": "snowpack", "precip_monthly.json": "precipitation", "data_status.json": "update date" };
	const missing = st.missing.filter((f) => f !== "data_status.json" || !st.updated).map((f) => names[f] || f);
	const text = `Data through ${through}${upd ? ` · updated ${upd}` : ""}`;
	const title = `Latest complete month from CDEC: ${through}.${upd ? ` The data files last changed on ${upd}.` : ""} The data is refreshed on the 12th of each month.${behind > 0 ? ` The refresh is ${behind} month${behind > 1 ? "s" : ""} late.` : ""}${missing.length ? ` Not loaded: ${missing.join(", ")}.` : ""}`;
	document.querySelectorAll(".data-line").forEach((el) => {
		el.textContent = text;
		el.title = title;
		el.classList.toggle("is-late", behind > 0 || missing.length > 0);
		if (behind > 0 || missing.length) {
			const note = document.createElement("span");
			note.className = "data-line-warn";
			note.textContent = missing.length ? ` · ${missing.join(", ")} not loaded` : " · refresh late";
			el.appendChild(note);
		}
	});
}

// On phones the intro is clamped so the map shows in the first screen; the button expands it.
function setupLede() {
	const btn = document.querySelector(".lede-toggle");
	if (!btn) return;
	btn.addEventListener("click", () => {
		const open = btn.getAttribute("aria-expanded") !== "true";
		btn.setAttribute("aria-expanded", String(open));
		btn.textContent = open ? "Show less" : "Read more";
		document.querySelector(".lede").classList.toggle("expanded", open);
	});
}

// Top-bar tabs jump to the map, the charts or the notes; the current one follows the scroll.
function setupTabs() {
	const tabs = [ ...document.querySelectorAll(".top-tabs a") ];
	const mark = (id) => tabs.forEach((t) => t.setAttribute("aria-current", String(t.dataset.tab === id)));
	tabs.forEach((t) => t.addEventListener("click", () => mark(t.dataset.tab)));
	if (!window.IntersectionObserver) return;
	const io = new IntersectionObserver((entries) => {
		const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
		if (vis) mark(vis.target.id);
	}, { threshold: [ 0.35, 0.6 ] });
	tabs.forEach((t) => {
		const sec = document.getElementById(t.dataset.tab);
		if (sec) io.observe(sec);
	});
}

async function start() {
	setupLede();
	const stage = $("#stage");
	const loading = $("#loading");
	let data;
	try {
		data = await loadData();
	} catch (err) {
		// Name the files that failed and offer a retry; opened from disk (file://) nothing can load.
		const text = loading.querySelector(".loading-text");
		const files = err.files?.length ? err.files.join(", ") : "the data files";
		text.textContent = location.protocol === "file:"
			? "The data files cannot load from a file on disk. Serve this folder over HTTP (see README)."
			: `Could not load ${files}. Check the connection and try again.`;
		loading.classList.add("failed");
		if (!loading.querySelector(".loading-retry")) {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "loading-retry";
			b.textContent = "Try again";
			b.addEventListener("click", () => location.reload());
			text.after(b);
		}
		console.warn(err);
		return;
	}

	const params = new URLSearchParams(location.search);
	const startMonth = params.get("month") ?? ORIGINAL_MONTH;
	const startResRaw = params.get("res");
	const startRes = startResRaw && data.byId.has(startResRaw.toUpperCase()) ? startResRaw.toUpperCase() : null;
	setProgress(0.04, "Loading data…");
	const startIndex = Math.max(0, data.months.indexOf(startMonth));
	const store = createStore({
		dateIndex: startIndex >= 0 ? startIndex : data.months.length - 1,
		playing: false,
		mode: initialMode(params),
		selected: startRes,
	});
	// Keep shareable deep-link params (?mode, ?month, ?res) in sync without adding history entries.
	let urlTimer = null;
	store.subscribe((s, changed) => {
		if (!changed.some((k) => k === "mode" || k === "dateIndex" || k === "selected")) return;
		clearTimeout(urlTimer);
		urlTimer = setTimeout(() => {
			try {
				const u = new URL(location.href);
				u.searchParams.set("mode", s.mode);
				u.searchParams.set("month", data.months[s.dateIndex]);
				if (s.selected) u.searchParams.set("res", s.selected);
				else u.searchParams.delete("res");
				history.replaceState(null, "", u);
			} catch (e) { /* ignore restricted history */ }
		}, 120);
	});

	const tooltip = createTooltip($("#tooltip"), stage, data);
	fillCounts(data);
	showDataLine(data);
	const audio = createAudio();
	const views = {
		"2d": createMap2D($("#view-2d"), data, store, tooltip, audio),
		"3d": createView3D($("#view-3d"), data, store, tooltip, audio),
		wood: createWood($("#view-wood"), data, store, tooltip),
	};
	const release = createRelease(data);
	const soundUi = { turnOn: async () => {} };
	createDetailCard(stage, data, store, { audio, release, turnOn: () => soundUi.turnOn() });

	// Statewide sound mood for a month: storage drives water vs. wind, flow adds body.
	const gaugesWithFlow = data.gauges.filter((g) => g.flow);
	const mood = (i) => {
		const wet = Math.min(1, Math.max(0, (data.totals[i].pct - 0.3) / 0.45));
		const flow = gaugesWithFlow.reduce((acc, g) => acc + flowScale(g.flow[i] ?? 0), 0) / Math.max(1, gaugesWithFlow.length);
		audio.setMonth(wet, flow);
	};
	const sound = initSoundControls($("#sound"), audio, () => {
		mood(store.get().dateIndex);
		audio.setDamLevels(release.voicesAt(store.get().dateIndex));
	});
	soundUi.turnOn = sound.turnOn;
	audio.setDamLevels(release.voicesAt(store.get().dateIndex));
	store.subscribe((s, changed) => {
		if (changed.includes("dateIndex")) {
			// An open tooltip follows the timeline instead of showing the old month.
			tooltip.refresh(s.dateIndex);
			audio.tick();
			mood(s.dateIndex);
			audio.setDamLevels(release.voicesAt(s.dateIndex));
			audio.note(data.totals[s.dateIndex].pct, data.totals[s.dateIndex].ofAvg);
		}
		if (changed.includes("selected")) {
			if (s.selected) audio.select();
			audio.setFocus(s.selected);
			if (audio.solo && audio.solo !== s.selected) audio.setSolo(null);
		}
	});

	const events = keyEvents(data);
	createTimeline($("#timeline"), data, store, events, { onThenNow: (i, other) => views["3d"].thenNow(i, other) });
	const charts = createCharts($("#analysis"), data, store, (id) => views["3d"].riverProfile(id));
	createYearCharts($("#analysis"), data, store);
	createResearchPanel($("#research"), data, store, (r) => views[store.get().mode].focusReservoir(r));
	createLayers($("#layers"), views["3d"], store);
	createReservoirCard($("#res-card"), data, store);
	setupTabs();
	createSummary($("#summary"), data, store, (r) => {
		const again = store.get().selected === r.id;
		store.set({ selected: r.id });
		if (again) views[store.get().mode].focusReservoir(r);
	});

	const modeButtons = document.querySelectorAll(".mode-switch button");
	modeButtons.forEach((b) => b.addEventListener("click", () => {
		store.set({ mode: b.dataset.mode });
		try {
			localStorage.setItem(MODE_KEY, b.dataset.mode);
		} catch (e) { /* storage unavailable */ }
	}));
	if (!views["3d"].available) {
		const b3 = document.querySelector(".mode-switch button[data-mode=\"3d\"]");
		b3.disabled = true;
		b3.title = "3D needs WebGL, which is turned off in this browser";
	}
	views["3d"].onProgress = setProgress;

	async function showMode(mode) {
		tooltip.hide();
		modeButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
		renderLegend($("#legend"), mode);
		$("#stage-hint").textContent = views[mode].hint;
		for (const m of MODES) {
			$(`#view-${m}`).hidden = m !== mode;
			if (m !== mode) views[m].pause();
		}
		const url = new URL(location.href);
		if (url.searchParams.has("mode")) {
			url.searchParams.set("mode", mode);
			history.replaceState(null, "", url);
		}
		const first3d = mode === "3d" && !views["3d"].debug();
		const firstWood = mode === "wood" && !views.wood.debug();
		if (first3d || firstWood) {
			loading.classList.remove("done");
			setProgress(0.05, first3d ? "Loading 3D terrain…" : "Cutting the wood layers…");
		}
		try {
			await views[mode].mount(setProgress);
			if (first3d) {
				setProgress(1, "Ready");
				charts.redraw();
			}
		} finally {
			loading.classList.add("done");
		}
		document.body.dataset.mode = mode;
	}

	store.subscribe((s, changed) => {
		if (changed.includes("mode")) showMode(s.mode);
	});

	$("#reset-view").addEventListener("click", () => views[store.get().mode].resetView());
	createZoomMenu($("#zoom-menu"), views, store);
	// Full screen for the map card, where the browser allows it (not inside some embedded viewers).
	const fsBtn = $("#fullscreen");
	const mapCard = $("#map");
	if (document.fullscreenEnabled && mapCard.requestFullscreen) {
		fsBtn.hidden = false;
		fsBtn.addEventListener("click", () => {
			if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
			else mapCard.requestFullscreen().catch(() => {});
		});
		document.addEventListener("fullscreenchange", () => {
			const on = document.fullscreenElement === mapCard;
			fsBtn.textContent = on ? "Exit full screen" : "Full screen";
			fsBtn.setAttribute("aria-label", fsBtn.textContent);
			window.dispatchEvent(new Event("resize"));
		});
	}

	// "More" holds the less-used map options so the dock stays short.
	const moreBtn = $("#more-btn");
	const moreList = $("#more-list");
	const setMore = (open) => {
		moreList.hidden = !open;
		moreBtn.setAttribute("aria-expanded", String(open));
	};
	moreBtn.addEventListener("click", () => setMore(moreList.hidden));
	moreList.addEventListener("click", (e) => {
		const b = e.target.closest("button");
		if (b && b.id !== "copy-link") setMore(false);
	});
	document.addEventListener("pointerdown", (e) => { if (!moreList.hidden && !e.target.closest("#more-menu")) setMore(false); });
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !moreList.hidden) {
			setMore(false);
			moreBtn.focus();
		}
	});

	const projection = createProjection($("#projection"), stage, store, data);
	const hands = createHands($("#hands"), stage, store, data);

	initTheme($("#theme-toggle"), (theme) => views["3d"].setTheme(theme));

	await showMode(store.get().mode);

	// Shareable link: ?month=YYYY-MM&mode=2d|3d&res=ID reopens the map at the same moment.
	const askedRes = params.get("res");
	if (askedRes && data.reservoirs.some((r) => r.id === askedRes)) store.set({ selected: askedRes });
	const linkBtn = $("#copy-link");
	const linkFor = () => {
		const s = store.get();
		const q = new URLSearchParams({ month: data.months[s.dateIndex], mode: s.mode });
		if (s.selected) q.set("res", s.selected);
		return location.origin + location.pathname + "?" + q.toString();
	};
	linkBtn.addEventListener("click", () => {
		const url = linkFor();
		history.replaceState(null, "", url);
		const done = (text) => { linkBtn.textContent = text; setTimeout(() => { linkBtn.textContent = "Copy link"; }, 1800); };
		if (navigator.clipboard?.writeText) navigator.clipboard.writeText(url).then(() => done("Link copied"), () => done("Link in address bar"));
		else done("Link in address bar");
	});
	window.droughtViz_linkFor = linkFor;
	// First visit only, and not for a shared link that already points at a month or a reservoir.
	const tour = createTour(stage, data, store, views);
	document.querySelectorAll(".js-tour").forEach((b) => b.addEventListener("click", () => { $("#map").scrollIntoView({ behavior: "smooth", block: "start" }); tour.start(); }));
	const welcome = createWelcome(stage, store, data, { skip: params.has("month") || params.has("res"), onTour: () => tour.start() });
	document.body.dataset.ready = "true";

	// Small hook for the automated checks in tests/check.mjs.
	window.droughtViz = { store, data, views, audio, projection, hands, welcome, tour };
}

start();
