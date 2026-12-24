// End-to-end checks for the drought visualization, run in headless Chromium.
//   CHROME_BIN=/path/to/chrome-headless-shell node tests/check.mjs
//   PLAYWRIGHT_FROM (or PW_REQUIRE)=/path/to/package.json picks the playwright install.
//   CHROME_ARGS replaces the default GL flags (Metal on a Mac, SwiftShader elsewhere).
//   ONLY=zoom | layers | drought | firstvisit | years | water | land runs one group of checks.
//   SECTION=base,2d,3d-a,3d-b,motion,ux,land,phone runs only those parts; node tests/run.mjs runs all parts side by side.
//   SHOTS=all also saves the screenshot gallery (close-ups and dam angles), which no check reads.
// Serves the repo on a free port, runs the checks, saves screenshots to tests/screenshots/.
// Every expected count comes from the data files, never a hard-coded number.
import { createRequire } from "module";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? process.env.PW_REQUIRE ?? "/Users/shankartiwar/Cayuse/s2s-web-client/package.json");
const { chromium, devices } = require("playwright");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = path.join(ROOT, "tests", "screenshots");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".csv": "text/csv", ".svg": "image/svg+xml", ".png": "image/png", ".bin": "application/octet-stream", ".glb": "model/gltf-binary" };

function serve() {
	const server = http.createServer((req, res) => {
		const url = new URL(req.url, "http://x");
		let file = path.join(ROOT, decodeURIComponent(url.pathname));
		if (!file.startsWith(ROOT)) return res.writeHead(403).end();
		if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
		if (!fs.existsSync(file)) return res.writeHead(404).end("not found");
		res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
		fs.createReadStream(file).pipe(res);
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

// SECTION=base,2d,3d-a,3d-b,motion,ux,land,phone runs only those parts (tests/run.mjs runs them side by side).
const SECTIONS = process.env.SECTION ? process.env.SECTION.split(",") : null;
const want = (s) => !SECTIONS || SECTIONS.includes(s);
const ALL_SHOTS = process.env.SHOTS === "all";

const results = [];
const preloadWarnings = [];
function check(name, ok, detail = "") {
	results.push({ name, ok: Boolean(ok), detail });
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function openPage(browser, base, { phone = false, scheme = "light", query = "", noWebGL = false, reducedMotion = "no-preference", welcome = false, viewport = { width: 1440, height: 1000 } } = {}) {
	const ctx = await browser.newContext({ ...(phone ? devices["iPhone 12"] : { viewport }), colorScheme: scheme, reducedMotion });
	const page = await ctx.newPage();
	if (noWebGL) {
		await page.addInitScript(() => {
			const orig = HTMLCanvasElement.prototype.getContext;
			HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
				return /webgl/.test(type) ? null : orig.call(this, type, ...rest);
			};
		});
	}
	// The first-visit card would sit over the map in every fresh context; only its own check shows it.
	if (!welcome) await page.addInitScript(() => { try { localStorage.setItem("cdi-welcome-seen", "1"); } catch (e) { /* no storage */ } });
	const errors = [];
	page.on("console", (m) => m.type() === "error" && errors.push(`${m.text()} @ ${query || "/"} ${m.location().url?.replace(base, "")}:${m.location().lineNumber}`));
	page.on("pageerror", (e) => errors.push(e.message));
	page.on("console", (m) => m.type() === "warning" && /preload/i.test(m.text()) && preloadWarnings.push(`${m.text().slice(0, 160)} @ ${query || "/"}`));
	await page.goto(`${base}/${query}`);
	await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000, polling: 500 });
	return { ctx, page, errors };
}

// The less-used dock buttons sit in the "More" menu; open it before clicking one.
const openMore = async (page) => {
	if (await page.locator("#more-list").isHidden()) await page.locator("#more-btn").click();
};
const stateOf = (page) => page.evaluate(() => window.droughtViz.store.get());
const setState = (page, patch) => page.evaluate((p) => window.droughtViz.store.set(p), patch);
const monthIndex = async (page, m) => {
	const i = await page.evaluate((x) => window.droughtViz.data.months.indexOf(x), m);
	if (i < 0) throw new Error(`month ${m} is not in the data`);
	return i;
};
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const facts = (page) => page.evaluate(() => {
	const d = window.droughtViz.data;
	return {
		months: d.months,
		reservoirs: d.reservoirs.length,
		reporting: d.reservoirs.filter((r) => r.hasData).length,
		tracked: d.tracked.map((r) => r.id),
		flood: d.floodControl.map((r) => r.id),
		links: d.links.length,
	};
});
// A lake's level over the frames right after a month change (then once it has settled).
const levelFrames = (page, id, from, to) => page.evaluate(async ([ id, from, to ]) => {
	const c = window.droughtViz.views["3d"].debug();
	const st = window.droughtViz.store;
	const frame = () => new Promise((r) => requestAnimationFrame(r));
	st.set({ dateIndex: from });
	await new Promise((r) => setTimeout(r, 3000));
	const a = c.level(id);
	st.set({ dateIndex: to });
	const seq = [];
	for (let k = 0; k < 8; k++) {
		await frame();
		seq.push(c.level(id));
	}
	await new Promise((r) => setTimeout(r, 3000));
	return { a, seq, b: c.level(id) };
}, [ id, from, to ]);
const debug3d = (page, expr) => page.evaluate(`(() => { const c = window.droughtViz.views["3d"].debug(); return ${expr}; })()`);

// Element screenshot via a page clip (the WebGL canvas never "settles" for locator screenshots).
async function shot(page, name, selector = null) {
	const opts = { path: path.join(SHOTS, name), timeout: 120000 };
	if (selector) {
		opts.fullPage = true;
		opts.clip = await page.evaluate((s) => {
			const r = document.querySelector(s).getBoundingClientRect();
			return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
		}, selector);
	} else opts.fullPage = true;
	await page.screenshot(opts);
}

async function waitStill(page, ms = 2500) {
	await page.waitForFunction(() => !window.droughtViz.views["3d"].debug()?.moving(), null, { timeout: 30000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

// Every label on the map: names, the path's date, "below 40%" and record-low tags. None may overlap
// another or a button, and each text keeps 4.5:1 on its own plate.
const readLabels = (page) => page.evaluate(() => {
	const seen = (e) => { for (let n = e; n && n !== document.body; n = n.parentElement) { const c = getComputedStyle(n); if (c.display === "none" || c.visibility === "hidden" || +c.opacity < 0.05) return false; } return true; };
	const rgba = (c) => { const m = c.match(/[\d.]+/g).map(Number); const k = c.startsWith("color(") ? 255 : 1; return [ m[0] * k, m[1] * k, m[2] * k, m[3] ?? 1 ]; };
	const lum = (c) => { const [ r, g, b ] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
	const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
	const flat = document.body.dataset.mode === "2d";
	const list = [ ...document.querySelectorAll(flat ? ".map-2d .label, .map-2d .dpath-tag" : ".lbl-text, .dpath-text, .flare-text, .record-text") ].filter((e) => e.textContent && seen(e) && e.getBoundingClientRect().width).map((e) => {
		const r = (e.querySelector("rect") ?? e).getBoundingClientRect(); // a 2D tag without its line
		let ink, plate;
		if (flat) {
			const t = e.matches("text") ? e : e.querySelector("text");
			ink = rgba(getComputedStyle(t).fill);
			plate = rgba(t === e ? getComputedStyle(t).stroke : getComputedStyle(e.querySelector("rect")).fill);
		} else [ ink, plate ] = [ rgba(getComputedStyle(e).color), rgba(getComputedStyle(e).backgroundColor) ];
		// A see-through plate counts at its worst: over white and over black.
		const over = (v) => plate.slice(0, 3).map((c) => c * plate[3] + v * (1 - plate[3]));
		return { text: e.textContent.trim(), tag: !e.matches(".label, .lbl-text"), box: [ r.left, r.top, r.right, r.bottom ], contrast: Math.min(ratio(ink.slice(0, 3), over(255)), ratio(ink.slice(0, 3), over(0))) };
	});
	const hit = (a, b) => a[0] < b[2] - 0.5 && a[2] > b[0] + 0.5 && a[1] < b[3] - 0.5 && a[3] > b[1] + 0.5;
	const ui = [ ...document.querySelectorAll(".controls-3d .chip, .map-dock > *, .stage-hint") ].filter(seen).map((e) => { const r = e.getBoundingClientRect(); return [ r.left, r.top, r.right, r.bottom ]; }).filter((b) => b[2] > b[0]);
	const clash = list.flatMap((a, i) => [ ...list.slice(i + 1).filter((b) => hit(a.box, b.box)).map((b) => `${a.text} / ${b.text}`), ...(ui.some((b) => hit(a.box, b)) ? [ `${a.text} / button` ] : []) ]);
	// The line from the path's tag to its lake crosses no name either.
	for (const e of document.querySelectorAll(flat ? ".map-2d .dpath-tag line" : ".dpath-lead")) {
		if (!seen(e)) continue;
		let ends;
		if (flat) {
			const m = e.getScreenCTM();
			ends = [ 1, 2 ].map((n) => new DOMPoint(e[`x${n}`].baseVal.value, e[`y${n}`].baseVal.value).matrixTransform(m)).map((p) => [ p.x, p.y ]);
		} else {
			const at = e.parentElement.getBoundingClientRect();
			const turn = parseFloat(e.style.transform.slice(7));
			ends = [ [ at.left, at.top ], [ at.left + e.offsetWidth * Math.cos(turn), at.top + e.offsetWidth * Math.sin(turn) ] ];
		}
		for (const l of list) if (!l.tag) {
			for (let k = 0; k <= 1; k += 0.05) {
				const [ x, y ] = [ 0, 1 ].map((i) => ends[0][i] + (ends[1][i] - ends[0][i]) * k);
				if (!hit([ x - 1, y - 1, x + 1, y + 1 ], l.box)) continue;
				clash.push(`${l.text} / line to the path's tag`);
				break;
			}
		}
	}
	return { names: list.filter((l) => !l.tag).length, tags: list.filter((l) => l.tag).map((l) => l.text), clash, contrast: Math.min(...list.map((l) => l.contrast)) };
});

async function labelChecks(browser, base) {
	for (const [ width, height ] of [ [ 1280, 720 ], [ 1920, 1080 ] ]) for (const mode of [ "2d", "3d" ]) {
		const { ctx, page } = await openPage(browser, base, { query: `?mode=${mode}`, viewport: { width, height } });
		if (mode === "3d") await waitStill(page, 1500);
		await page.waitForTimeout(700);
		const l = await readLabels(page);
		check(`Labels ${mode} at ${width}x${height}: nothing overlaps in the opening view`, !l.clash.length && l.names >= 5 && l.tags.some((t) => t.startsWith("Sep 2014")), l.clash.join(", ") || `${l.names} names, ${l.tags.join(", ")}`);
		await ctx.close();
	}
	for (const scheme of [ "light", "dark" ]) {
		for (const mode of [ "2d", "3d" ]) {
			const { ctx, page } = await openPage(browser, base, { query: `?mode=${mode}`, scheme, viewport: { width: 1440, height: 900 } });
			const seen = [];
			const look = async (what) => seen.push({ what, ...(await readLabels(page)) });
			// The opening view while the "below 40%" tags are up, then once they are gone.
			await page.waitForTimeout(mode === "3d" ? 1500 : 500);
			await look("opening");
			if (mode === "3d") {
				await waitStill(page, 1500);
				await look("opening, at rest");
			}
			for (const m of [ "2014-09", "2015-09", "2021-09", "2022-09" ]) {
				await setState(page, { dateIndex: await monthIndex(page, "2013-01") });
				await page.waitForTimeout(150);
				await setState(page, { dateIndex: await monthIndex(page, m) });
				await page.waitForTimeout(900);
				await look(m);
			}
			await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
			if (mode === "2d") for (const k of [ 2, 4, 1 ]) {
				await page.evaluate((z) => window.droughtViz.views["2d"].setZoom(z), k);
				await page.waitForTimeout(800);
				await look(`zoom ${k}`);
			} else for (const [ az, polar, k ] of [ [ -1.2, 0.7, 1 ], [ 0.9, 0.9, 1 ], [ 2.6, 0.8, 1.5 ], [ -0.4, 0.9, 3 ] ]) {
				await page.evaluate(([ a, p, z ]) => {
					const c = window.droughtViz.views["3d"].debug();
					const b = c.basins.byId.get("NML");
					const h = c.homePose();
					c.setPose({ target: z > 1 ? [ b.cx, b.P, b.cz ] : h.target, dist: h.dist / z, az: a, polar: p });
				}, [ az, polar, k ]);
				await page.waitForTimeout(700);
				await look(`turned ${az}, zoom ${k}`);
			}
			const bad = seen.filter((s) => s.clash.length);
			check(`Labels ${mode} ${scheme}: no name or tag overlaps another or a button`, !bad.length && seen.every((s) => s.names >= 5), bad.length ? bad.map((s) => `${s.what}: ${s.clash.join(", ")}`).join("; ") : `${seen.length} views, ${Math.min(...seen.map((s) => s.names))} to ${Math.max(...seen.map((s) => s.names))} names`);
			check(`Labels ${mode} ${scheme}: the opening view shows the path's date in full${mode === "3d" ? ' and "below 40%" tags' : ""}`, seen[0].tags.some((t) => /^Sep 2014 · .+ of avg$/.test(t)) && (mode === "2d" || seen[0].tags.some((t) => /below 40%$/.test(t))), seen[0].tags.join(", "));
			check(`Labels ${mode} ${scheme}: every text at least 4.5:1 on its plate`, seen.every((s) => s.contrast >= 4.5), `lowest ${Math.min(...seen.map((s) => s.contrast)).toFixed(2)}:1`);
			if (mode === "3d" && scheme === "light") {
				await page.evaluate(() => window.droughtViz.views["3d"].resetView());
				await waitStill(page, 900);
				// Playing with the camera at rest: names stay where they are and do not come and go.
				const play = await page.evaluate(async (from) => {
					const st = window.droughtViz.store;
					st.set({ dateIndex: from });
					await new Promise((r) => setTimeout(r, 1200));
					st.set({ playing: true });
					const last = new Map();
					let [ moves, blinks ] = [ 0, 0 ];
					const t0 = performance.now();
					while (performance.now() - t0 < 6000) {
						await new Promise((r) => requestAnimationFrame(r));
						for (const el of document.querySelectorAll(".labels-3d .lbl")) {
							const now = `${!el.querySelector(".lbl-text").classList.contains("far")}|${el.classList.contains("left")}`;
							const was = last.get(el);
							if (was && was.now !== now) {
								moves++;
								if (performance.now() - was.at < 250) blinks++;
							}
							if (!was || was.now !== now) last.set(el, { now, at: performance.now() });
						}
					}
					st.set({ playing: false });
					return { moves, blinks, months: st.get().dateIndex - from };
				}, await monthIndex(page, "2014-06"));
				check("Labels: names do not flicker or jump while the timeline plays", play.blinks === 0 && play.moves <= play.months / 2, `${play.moves} changes, ${play.blinks} within 250 ms, over ${play.months} months`);
			}
			await ctx.close();
		}
	}
}

// Zoom input and exactness, from close, oblique views over steep canyon lakes: every input
// (wheel, ctrl+wheel pinch, Safari gesture events, two-finger touch) zooms the right way; the
// ground point under the pointer stays under it every frame; tilt moves one way per leg without
// jumps; near the ground zoom never bounces back and never puts the camera under ground or water.
async function zoomChecks(page) {
	await page.evaluate(() => window.scrollTo(0, 0));
	const box = await page.locator("#view-3d canvas").boundingBox();
	// Whole pixels: mouse events report integer clientX/Y, so a fractional pointer would put the
	// app's anchor up to half a pixel away from the test's, and zooming magnifies that gap.
	const at = (fx, fy) => [ Math.round(box.x + box.width * fx), Math.round(box.y + box.height * fy) ];
	const fly = async (id) => {
		await debug3d(page, `c.focus("${id}")`);
		await waitStill(page, 400);
	};
	const dist = async () => (await debug3d(page, "c.pose()")).dist;
	const record = (a) => page.evaluate((a) => {
		const c = window.droughtViz.views["3d"].debug();
		const k0 = c.vScale();
		window.__zr = [];
		const f = () => {
			const k = c.vScale();
			const p = c.pose();
			window.__zr.push({ d: p.dist, polar: p.polar, s: a ? c.toClient([ a[0], a[1] / k0 * k, a[2] ]) : null, k, clear: c.nearClear(), m: c.moving() });
			window.__zrr = requestAnimationFrame(f);
		};
		window.__zrr = requestAnimationFrame(f);
	}, a);
	const stop = () => page.evaluate(() => { cancelAnimationFrame(window.__zrr); return window.__zr; });
	const wheel = async (x, y, n, dy, gap = 16) => {
		await page.mouse.move(x, y);
		for (let k = 0; k < n; k++) {
			await page.mouse.wheel(0, dy);
			await page.waitForTimeout(gap);
		}
	};

	// Every input zooms, both ways, from a close view in a canyon.
	const inputs = {};
	const [ cx, cy ] = at(0.45, 0.6);
	const tryInput = async (name, fn) => {
		await fly("PNF");
		const d0 = await dist();
		await fn(-1);
		await waitStill(page, 200);
		const d1 = await dist();
		await fn(1);
		await waitStill(page, 200);
		const d2 = await dist();
		inputs[name] = { ok: d1 < d0 * 0.8 && d2 > d1 * 1.25, txt: `${d0.toFixed(0)}->${d1.toFixed(0)}->${d2.toFixed(0)}` };
	};
	await tryInput("wheel", (dir) => wheel(cx, cy, 6, dir * 100));
	await tryInput("ctrl+wheel", async (dir) => {
		await page.keyboard.down("Control");
		await wheel(cx, cy, 6, dir * 30);
		await page.keyboard.up("Control");
	});
	await tryInput("gesture", (dir) => page.evaluate(([ x, y, dir ]) => {
		const cv = document.querySelector("#view-3d canvas");
		const send = (type, scale) => {
			const e = new Event(type, { bubbles: true, cancelable: true });
			Object.assign(e, { scale, clientX: x, clientY: y });
			cv.dispatchEvent(e);
			return e.defaultPrevented;
		};
		let prevented = send("gesturestart", 1);
		return new Promise((done) => {
			let i = 0;
			const t = setInterval(() => {
				i++;
				prevented = send("gesturechange", Math.pow(dir < 0 ? 1.08 : 1 / 1.08, i)) && prevented;
				if (i === 8) {
					clearInterval(t);
					send("gestureend", Math.pow(dir < 0 ? 1.08 : 1 / 1.08, i));
					done(prevented);
				}
			}, 16);
		});
	}, [ cx, cy, dir ]));
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
	await tryInput("touch pinch", async (dir) => {
		const pts = (s) => [ { x: cx - s, y: cy, id: 1 }, { x: cx + s, y: cy, id: 2 } ];
		const s0 = dir < 0 ? 40 : 120;
		const s1 = dir < 0 ? 120 : 40;
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(s0) });
		for (let i = 1; i <= 10; i++) {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(s0 + (s1 - s0) * i / 10) });
			await page.waitForTimeout(16);
		}
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	});
	await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
	await cdp.detach();
	check("Every zoom input works both ways from a close canyon view (wheel, ctrl+wheel pinch, Safari gesture, touch pinch)", Object.values(inputs).every((v) => v.ok), Object.entries(inputs).map(([ k, v ]) => `${k} ${v.txt}${v.ok ? "" : " FAIL"}`).join("; "));

	// (0) After a fly-to ends the camera stands still: the relief scale follows the distance, and
	// rescaling heights must not change the distance again (a loop that crept for seconds).
	{
		await fly("ORO");
		const poses = [];
		for (let k = 0; k < 6; k++) {
			poses.push(await debug3d(page, "c.pose()"));
			await page.waitForTimeout(300);
		}
		const creep = Math.max(...poses.map((p) => Math.abs(p.dist / poses[0].dist - 1)));
		const tilt = Math.max(...poses.map((p) => Math.abs(p.polar - poses[0].polar)));
		check("Camera stands still once a fly-to ends (no creeping zoom or tilt)", creep < 1e-4 && tilt < 1e-4, `distance change ${(100 * creep).toFixed(3)}%, tilt change ${tilt.toFixed(5)} rad over 1.8 s`);
	}

	// (a) The ground point under an off-centre pointer stays under it, every frame and at rest.
	const drifts = [];
	for (const [ id, n, dy, fx, fy ] of [ [ "PNF", 8, -100, 0.3, 0.62 ], [ "ORO", 16, -200, 0.68, 0.58 ] ]) {
		await fly(id);
		const [ x, y ] = at(fx, fy);
		const a = await debug3d(page, `c.groundUnder(${x}, ${y})`);
		if (!a) {
			drifts.push({ id, miss: true });
			continue;
		}
		await record(a);
		await wheel(x, y, n, dy);
		await waitStill(page, 300);
		const log = await stop();
		let max = 0;
		for (const f of log) max = Math.max(max, Math.hypot(f.s[0] - x, f.s[1] - y));
		const last = log[log.length - 1];
		const ks = log.map((f) => f.k);
		drifts.push({ id, max, rest: Math.hypot(last.s[0] - x, last.s[1] - y), relief: Math.max(...ks) / Math.min(...ks), d: [ log[0].d, last.d ] });
	}
	check("Zoom holds the ground point under the pointer every frame, also while the relief flattens", drifts.every((r) => !r.miss && r.max <= 2 && r.rest <= 2) && drifts.some((r) => r.relief > 1.1),
		drifts.map((r) => r.miss ? `${r.id} no ground` : `${r.id} ${r.d[0].toFixed(0)}->${r.d[1].toFixed(0)} max ${r.max.toFixed(1)} px, at rest ${r.rest.toFixed(1)} px, relief x${r.relief.toFixed(2)}`).join("; "));

	// (b) Tilt changes smoothly and one way per leg through a full zoom in and back out, also on a
	// slow machine: with 60 ms frames each zoom step is several times larger, which must not
	// turn into larger tilt jumps.
	const tiltRun = async (slow) => {
		await fly("PNF");
		await record(null);
		if (slow) await page.evaluate(() => { const f = () => { const t = performance.now(); while (performance.now() - t < 60); window.__busy = requestAnimationFrame(f); }; window.__busy = requestAnimationFrame(f); });
		const [ tx, ty ] = at(0.55, 0.55);
		await wheel(tx, ty, 12, -200);
		await waitStill(page, 200);
		const inLen = (await page.evaluate(() => window.__zr.length));
		await wheel(tx, ty, 12, 200);
		await waitStill(page, 200);
		if (slow) await page.evaluate(() => cancelAnimationFrame(window.__busy));
		const tl = await stop();
		// Over high ground zooming in may look down more (to stay clear) or tilt toward the horizon,
		// but each leg turns at most once: no back-and-forth swinging.
		let jump = 0;
		let jumpAt = "";
		const turns = [ 0, 0 ];
		const sign = [ 0, 0 ];
		for (let i = 1; i < tl.length; i++) {
			const dp = tl[i].polar - tl[i - 1].polar;
			if (Math.abs(dp) > jump) jumpAt = `${i < inLen ? "in" : "out"} frame ${i < inLen ? i : i - inLen} of ${i < inLen ? inLen : tl.length - inLen}`;
			jump = Math.max(jump, Math.abs(dp));
			const leg = i < inLen ? 0 : 1;
			if (Math.abs(dp) < 1e-3) continue;
			if (sign[leg] && Math.sign(dp) !== sign[leg]) turns[leg]++;
			sign[leg] = Math.sign(dp);
		}
		return { ok: jump <= 0.02 && Math.max(...turns) <= 1, txt: `${slow ? "60 ms frames" : "full rate"}: largest tilt step ${jump.toFixed(4)} rad/frame (${jumpAt}), reversals in ${turns[0]} out ${turns[1]}; polar ${tl[0].polar.toFixed(2)} -> ${tl[inLen - 1].polar.toFixed(2)} -> ${tl[tl.length - 1].polar.toFixed(2)}` };
	};
	const tilts = [ await tiltRun(false), await tiltRun(true) ];
	check("Zoom tilt is smooth and never swings back and forth (in, then out), also at a low frame rate", tilts.every((r) => r.ok), tilts.map((r) => r.txt).join("; "));

	// (c) Near the ground: zooming hard in over a canyon (and over water) only ever closes in,
	// keeps the camera and its near plane above ground and water, and comes to rest.
	const near = [];
	for (const [ id, fx, fy ] of [ [ "PNF", 0.6, 0.55 ], [ "ORO", 0.5, 0.5 ] ]) {
		await fly(id);
		await record(null);
		const [ x, y ] = at(fx, fy);
		await wheel(x, y, 25, -400, 40);
		const t0 = Date.now();
		await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().moving(), null, { timeout: 5000, polling: 50 }).catch(() => {});
		const rest = (Date.now() - t0) / 1000;
		await page.waitForTimeout(500);
		const log = await stop();
		let lo = Infinity;
		let bounce = 0;
		for (const f of log) {
			lo = Math.min(lo, f.d);
			bounce = Math.max(bounce, f.d / lo - 1);
		}
		// Stillness is judged on the frames after the zoom has come to rest (a slow software-GL
		// frame rate would otherwise put part of the zoom itself in a fixed-size tail).
		const lastMoving = log.reduce((j, f, i) => (f.m ? i : j), -1);
		const tail = log.slice(lastMoving + 1).map((f) => f.d);
		near.push({ id, bounce, clear: Math.min(...log.map((f) => f.clear)), rest, still: Math.max(...tail) - Math.min(...tail), tailN: tail.length, d: [ log[0].d, log[log.length - 1].d ] });
	}
	check("Zooming in to the ground never bounces, never goes under ground or water, and comes to rest", near.every((r) => r.bounce <= 0.005 && r.clear > 0 && r.rest < 3 && r.tailN >= 5 && r.still < 1e-3),
		near.map((r) => `${r.id} ${r.d[0].toFixed(0)}->${r.d[1].toFixed(1)} bounce ${(100 * r.bounce).toFixed(1)}%, min clearance ${r.clear.toFixed(2)}, rest in ${r.rest.toFixed(1)} s, still ${r.still.toExponential(1)} over ${r.tailN} frames`).join("; "));
	// (d) Shift + wheel gives fine steps (about a quarter of a plain notch).
	{
		await fly("PNF");
		const [ x, y ] = at(0.5, 0.5);
		const d0 = await dist();
		await wheel(x, y, 1, -100);
		await waitStill(page, 200);
		const plain = Math.log(d0 / (await dist()));
		await fly("PNF");
		const d1 = await dist();
		await page.keyboard.down("Shift");
		await wheel(x, y, 1, -100);
		await page.keyboard.up("Shift");
		await waitStill(page, 200);
		const fine = Math.log(d1 / (await dist()));
		check("Shift + wheel zooms in fine steps (about a quarter of a notch)", plain > 0 && fine > 0 && Math.abs(fine / plain - 0.25) < 0.08, `plain ${(100 * (1 - Math.exp(-plain))).toFixed(1)}%, shift ${(100 * (1 - Math.exp(-fine))).toFixed(1)}%`);
	}
	// (e) Shift + double-click zooms out; the dock's + and - buttons step the zoom.
	{
		await fly("PNF");
		const [ x, y ] = at(0.5, 0.5);
		const d0 = await dist();
		await page.keyboard.down("Shift");
		await page.mouse.dblclick(x, y);
		await page.keyboard.up("Shift");
		await waitStill(page, 200);
		const out = await dist();
		await page.locator(".zoom-step[data-dir=\"1\"]").click();
		await waitStill(page, 200);
		const plus = await dist();
		await page.locator(".zoom-step[data-dir=\"-1\"]").click();
		await waitStill(page, 200);
		const minus = await dist();
		check("Shift + double-click zooms out, and the + and - buttons zoom in and out", out > d0 * 1.6 && plus < out * 0.8 && minus > plus * 1.25, `${d0.toFixed(1)} -> shift dblclick ${out.toFixed(1)} -> + ${plus.toFixed(1)} -> - ${minus.toFixed(1)}`);
	}
	// (f) On a reservoir the zoom menu offers street level; away from lakes, zooming in past the
	// limit shows a short note instead of silently doing nothing.
	{
		await fly("ORO");
		await page.locator(".zoom-btn").click();
		const names = await page.locator(".zoom-list [role=menuitem]").allInnerTexts();
		const hasStreet = names.some((n) => /^Street/.test(n));
		if (hasStreet) await page.locator(".zoom-list [role=menuitem]").last().click();
		await waitStill(page, 300);
		const street = await dist();
		await debug3d(page, "c.home()");
		await waitStill(page, 300);
		await debug3d(page, "c.zoomTo(1000)");
		await waitStill(page, 300);
		const [ x, y ] = at(0.5, 0.5);
		const lim = { d: await dist(), floor: await debug3d(page, "c.minDist()") };
		await wheel(x, y, 2, -200);
		lim.after = await dist();
		const note = await page.locator(".zoom-limit-note").isVisible();
		const text = note ? await page.locator(".zoom-limit-note").innerText() : "";
		check("Zoom menu offers Street on a reservoir, and a note shows when zoom in reaches its limit", hasStreet && street < 1 && note && /Closest view/.test(text), `menu ${names.map((n) => n.split("\n")[0]).join(", ")}; street distance ${street.toFixed(2)}; at limit ${lim.d.toFixed(2)} (floor ${lim.floor.toFixed(2)}) -> ${lim.after.toFixed(2)}; note "${text}"`);
	}
	await debug3d(page, "c.home()");
	await waitStill(page, 500);
}

// Snowpack layer: processed CDEC data on the page, the summary figure, the 3D snow cover and
// its toggle, and meltwater pulses only in the melt months.
async function precipOutlookChecks(page) {
	const J = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "precip_monthly.json"), "utf8"));
	const n8 = J.indexes.north;
	check("Precipitation data: three Sierra indexes, monthly from October 2011, 8SI averaging about 53 in a year (as DWR publishes)",
		J.months[0] === "2011-10" && Object.keys(J.indexes).join() === "north,sanjoaquin,tulare" && Math.abs(n8.water_year_normal_in - 53.2) < 1.5 && n8.inches.length === J.months.length,
		`${J.months.length} months, 8SI ${n8.water_year_normal_in} in`);
	const samples = [];
	for (const m of [ "2015-03", "2017-04", "2021-09" ]) {
		await setState(page, { dateIndex: await monthIndex(page, m) });
		const shown = await page.locator(".js-rain").innerText();
		const want = J.sierra.wytd_pct[J.months.indexOf(m)];
		samples.push({ m, want, shown, ok: shown === `${Math.round(want)}%` });
	}
	check("Precipitation, water year to date, matches the JSON in the summary for sample months", samples.every((x) => x.ok), samples.map((x) => `${x.m} ${x.want} -> ${x.shown}`).join("; "));
	check("Water year 2017 was far wetter than 2021 by the Sierra indexes", samples[1].want > 150 && samples[2].want < 60, samples.map((x) => x.want).join(" / "));
	const o = await page.evaluate(async () => {
		const { storageOutlook } = await import("./js/forecast.js");
		const d = window.droughtViz.data, q = storageOutlook(d);
		const top = Array(12).fill(0);
		d.totals.forEach((t, i) => { if (t.reporting) top[d.calMonth[i]] = Math.max(top[d.calMonth[i]], t.pct); });
		return { n: q?.analogs.length, steps: q?.steps.map((s) => ({ m: s.date.getMonth(), lo: s.lo, mid: s.median, hi: s.hi })), top, lastM: d.calMonth[d.totals.length - 1] };
	});
	check("Storage outlook: six months from the last month, from at least ten past years, ordered low <= middle <= high and never above the fullest that month has been",
		o.n >= 10 && o.steps.length === 6 && o.steps.every((s, k) => s.m === (o.lastM + k + 1) % 12 && s.lo <= s.mid && s.mid <= s.hi && s.hi <= o.top[s.m] + 1e-9 && s.lo >= 0),
		JSON.stringify(o.steps?.map((s) => [ s.m, +s.lo.toFixed(2), +s.mid.toFixed(2), +s.hi.toFixed(2) ])));
	await setState(page, { dateIndex: await monthIndex(page, "2015-03") });
	const pastHidden = await page.locator(".js-outlook").isHidden();
	const lastIdx = await page.evaluate(() => window.droughtViz.data.totals.length - 1);
	await setState(page, { dateIndex: lastIdx });
	const latest = await page.locator(".js-outlook").innerText();
	check("The summary shows the outlook on the latest month only", pastHidden && /^Outlook: about \d+% by .+, \d+% by .+ \(likely \d+%–\d+%\)$/.test(latest), latest);
	check("The outlook chart draws its range and middle line", (await page.locator('[data-chart="outlook"] .outlook-band').count()) === 1 && (await page.locator('[data-chart="outlook"] .outlook-line').count()) === 1);
	// The guided tour: every stop moves the timeline, its text has real numbers, the keys move through it.
	await page.evaluate(() => window.droughtViz.tour.start());
	const tour = [];
	const n = await page.evaluate(() => window.droughtViz.tour.stops.length);
	for (let k = 0; k < n; k++) {
		tour.push(await page.evaluate(() => ({ at: window.droughtViz.tour.at, i: window.droughtViz.store.get().dateIndex, want: window.droughtViz.tour.stops[window.droughtViz.tour.at].i, text: document.querySelector(".tour-text").textContent, step: document.querySelector(".tour-step").textContent })));
		if (k < n - 1) await page.keyboard.press("ArrowRight");
	}
	const months = tour.map((x) => x.i);
	check("Guided tour: six or more stops in time order, each moving the timeline to its month, with no missing numbers",
		n >= 6 && tour.every((x, k) => x.at === k && x.i === x.want && x.step === `Stop ${k + 1} of ${n}` && x.text.length > 60 && !/undefined|NaN|null/.test(x.text)) && months.every((m, k) => k === 0 || m >= months[k - 1]),
		tour.map((x) => `${x.i}:${x.text.slice(0, 40)}`).join(" | "));
	check("Guided tour: the last stop ends on the latest month with the outlook", months[n - 1] === lastIdx && /outlook from the record/.test(tour[n - 1].text), tour[n - 1].text.slice(0, 160));
	await page.keyboard.press("ArrowLeft");
	const back = await page.evaluate(() => window.droughtViz.tour.at);
	await page.keyboard.press("Escape");
	check("Guided tour: the left arrow goes back and Escape ends it", back === n - 2 && (await page.locator(".tour-card").count()) === 0, `back to ${back}`);
}

async function snowChecks(page) {
	const J = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "snowpack_monthly.json"), "utf8"));
	const ym = (m) => +m.slice(0, 4) * 12 + +m.slice(5, 7) - 1;
	const page0 = await page.evaluate(() => { const d = window.droughtViz.data; return { months: d.months, snow: d.snow }; });
	check("Snowpack data loaded: one value (or a gap) per month, monthly from October 2011",
		page0.snow.loaded && J.months[0] === "2011-10" && J.months.every((m, i) => i === 0 || ym(m) === ym(J.months[i - 1]) + 1) && [ "statewide", "north", "central", "south" ].every((k) => page0.snow[k].length === page0.months.length && J[k].length === J.months.length),
		`${J.months.length} months in the JSON, ${J.months[0]}..${J.months[J.months.length - 1]}, ${J.statewide.filter((v) => v === null).length} gaps`);
	const samples = [];
	for (const m of [ "2015-04", "2019-03", "2023-04" ]) {
		const i = await monthIndex(page, m);
		await setState(page, { dateIndex: i });
		const shown = await page.locator(".js-snow").innerText();
		const want = J.statewide[J.months.indexOf(m)];
		samples.push({ m, want, page: page0.snow.statewide[i], shown, ok: page0.snow.statewide[i] === want && shown === `${Math.round(want)}%` });
	}
	check("Statewide snowpack % matches the processed JSON for sample months (data and summary card)", samples.every((x) => x.ok), samples.map((x) => `${x.m} ${x.want} -> ${x.shown}`).join("; "));
	const on = () => page.evaluate(() => window.droughtViz.views["3d"].debug().layerOn("snow"));
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"snow\"]").click());
	const off = await on();
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"snow\"]").click());
	check("Layers: the Snowpack toggle hides and shows the 3D snow", off === false && (await on()) === true);
	const cover = async (m) => {
		await setState(page, { dateIndex: await monthIndex(page, m) });
		await page.waitForTimeout(3500);
		return debug3d(page, "c.snowCover()");
	};
	const wet = await cover("2023-04");
	const dry = await cover("2015-04");
	check("Snow cover in April 2023 (wet) is much larger than in April 2015 (dry)", wet.share > 0.3 && wet.share > dry.share * 3 && wet.lines[1] < dry.lines[1], `Apr 2023 ${(wet.share * 100).toFixed(1)}% of snow-capable ground (lines ${wet.lines.map(Math.round).join("/")} m), Apr 2015 ${(dry.share * 100).toFixed(1)}% (${dry.lines.map(Math.round).join("/")} m)`);
	const meltIn = async (m) => {
		await setState(page, { dateIndex: await monthIndex(page, m) });
		await page.waitForTimeout(700);
		return { m, count: await debug3d(page, "c.meltCount()"), rel: Math.max(...(await debug3d(page, "c.meltRel()"))) };
	};
	const melts = [ await meltIn("2023-05"), await meltIn("2019-06"), await meltIn("2023-01"), await meltIn("2022-10"), await meltIn("2023-08") ];
	const lines = await debug3d(page, "c.meltLines()");
	check("Meltwater pulses run down the mountain inflows only in melt months (Apr-Jul)", melts[0].count > 0 && melts[1].count > 0 && melts.slice(2).every((x) => x.count === 0 && x.rel === 0) && lines.length >= 10 && lines.filter((l) => l.y0 > l.y1).length >= lines.length * 0.8,
		`${melts.map((x) => `${x.m}: ${x.count}`).join(", ")}; ${lines.length} inflows, ${lines.filter((l) => l.y0 > l.y1).length} run downhill`);
}

// Water-year charts (js/yearCharts.js), the data line, the Views menu and data-file failures.
// Every expected value is recomputed here from the data files.
async function yearChartChecks(page, browser, base) {
	const status = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "data_status.json"), "utf8"));
	const csvLast = fs.readFileSync(path.join(ROOT, "data", "reservoir_storage_monthly.csv"), "utf8").trim().split("\n").slice(1).map((l) => l.split(",")[1]).sort().pop();
	const MON = [ "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" ];
	const [ sy, sm ] = status.through.split("-").map(Number);
	const [ uy, um, ud ] = status.updated.split("-").map(Number);
	const wantLine = `Data through ${MON[sm - 1]} ${sy} · updated ${ud} ${MON[um - 1]} ${uy}`;
	const line = await page.locator(".top-meta .data-line").innerText();
	check("Data line in the top bar names the last month and the update date from data_status.json", status.through === csvLast && line.startsWith(wantLine), `"${line}" vs "${wantLine}" (CSV ends ${csvLast})`);
	await page.evaluate(() => document.querySelector(".charts-wide").scrollIntoView());
	const d = await page.evaluate(() => {
		const svg = document.querySelector("[data-chart=drought-years] svg");
		return { lines: +svg.dataset.lines, years: [ ...svg.querySelectorAll(".yc-line") ].map((p) => p.dataset.series) };
	});
	check("Drought-years chart draws 2014, 2015, 2021, 2022, the average and this water year", [ "wy2014", "wy2015", "wy2021", "wy2022", "avg", "now" ].every((k) => d.years.includes(k)) && d.lines >= 6, JSON.stringify(d));
	// The average for April, recomputed from the statewide totals over complete water years.
	const avg = await page.evaluate(() => {
		const dv = window.droughtViz.data;
		const by = new Map();
		dv.dates.forEach((dt, i) => {
			const wy = dt.getMonth() >= 9 ? dt.getFullYear() + 1 : dt.getFullYear();
			if (!by.has(wy)) by.set(wy, new Array(12).fill(null));
			by.get(wy)[(dt.getMonth() + 3) % 12] = dv.totals[i].reporting ? dv.totals[i].pct : null;
		});
		const full = [ ...by.values() ].filter((v) => v.every((x) => x !== null));
		const apr = full.reduce((a, v) => a + v[6], 0) / full.length;
		const row = [ ...document.querySelectorAll("[data-chart=drought-years] .js-table tbody tr") ].find((r) => r.querySelector("th").textContent === "Average");
		return { want: Math.round(apr * 100), shown: row ? row.querySelectorAll("td")[6].textContent : null, years: full.length };
	});
	check("Drought-years average (April) matches the mean over complete water years", avg.shown === `${avg.want}%`, JSON.stringify(avg));
	await page.evaluate(() => document.querySelector("[data-chart=drought-years] .yc-key[data-year=\"2014\"]").click());
	const after = await page.evaluate(() => [ ...document.querySelectorAll("[data-chart=drought-years] .yc-line") ].map((p) => p.dataset.series));
	await page.evaluate(() => document.querySelector("[data-chart=drought-years] .yc-key[data-year=\"2014\"]").click());
	check("Drought-years chart: a year's button hides and shows its line", !after.includes("wy2014") && (await page.evaluate(() => Boolean(document.querySelector("[data-chart=drought-years] .yc-line[data-series=wy2014]")))));
	// Snowpack by section: the timeline's month on the chart equals the JSON's statewide value.
	const J = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "snowpack_monthly.json"), "utf8"));
	await setState(page, { dateIndex: await monthIndex(page, "2023-03"), playing: false });
	await page.waitForTimeout(300);
	const sn = await page.evaluate(() => {
		const box = document.querySelector("[data-chart=snow-regions]");
		return { val: box.querySelector(".js-val").textContent, lines: [ ...box.querySelectorAll(".yc-line") ].map((p) => p.dataset.series) };
	});
	const sw = Math.round(J.statewide[J.months.indexOf("2023-03")]);
	check("Snowpack-by-section chart follows the timeline (North, Central, South, statewide and median; Mar 2023 value)", sn.val.startsWith(`${sw}%`) && [ "north", "central", "south", "state", "median" ].every((k) => sn.lines.includes(k)), JSON.stringify(sn));
	// Clicking a month on the snow chart moves the timeline to that month of the same water year.
	const box = await page.locator("[data-chart=snow-regions] svg").boundingBox();
	await page.mouse.click(box.x + 38 + (box.width - 38 - 16) * (6 / 11), box.y + box.height / 2);
	const m = (await page.evaluate(() => window.droughtViz.data.months[window.droughtViz.store.get().dateIndex]));
	check("Clicking the snowpack chart moves the timeline (April of that water year)", m === "2023-04", m);
	// Views menu: every viewpoint leaves the camera at a real position (a NaN camera draws nothing).
	await page.evaluate(() => window.scrollTo(0, 0));
	const cams = [];
	for (const v of [ "sierra", "delta", "socal", "overview" ]) {
		await page.selectOption(".js-view", v);
		await page.waitForTimeout(1600);
		cams.push(await debug3d(page, "c.sc.camera.position.toArray()"));
	}
	check("Views menu: every viewpoint flies the camera to a real position", cams.every((p) => p.every(Number.isFinite)), JSON.stringify(cams.map((p) => p.map(Math.round))));
	// A missing required file: the loading card names it and offers a retry. A missing extra file
	// (snowpack): the page still opens and the data line says so.
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const p2 = await ctx.newPage();
	await p2.route("**/data/reservoir_meta.csv", (r) => r.fulfill({ status: 404, body: "" }));
	await p2.goto(`${base}/?mode=2d`);
	await p2.waitForSelector("#loading.failed", { timeout: 30000 }).catch(() => {});
	const fail = await p2.evaluate(() => ({ text: document.querySelector(".loading-text").textContent, retry: Boolean(document.querySelector(".loading-retry")) }));
	check("A data file that fails to load is named, with a Try again button", /reservoir_meta\.csv/.test(fail.text) && fail.retry, fail.text);
	await p2.unroute("**/data/reservoir_meta.csv");
	await p2.route("**/data/snowpack_monthly.json", (r) => r.fulfill({ status: 404, body: "" }));
	await p2.goto(`${base}/?mode=2d`);
	await p2.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 60000 }).catch(() => {});
	const soft = await p2.evaluate(() => ({ ready: document.body.dataset.ready, line: document.querySelector(".top-meta .data-line")?.textContent }));
	check("A missing snowpack file does not stop the page; the data line says it did not load", soft.ready === "true" && /snowpack not loaded/.test(soft.line), JSON.stringify(soft));
	await ctx.close();
}

// Drought animations (three/droughtFx.js), every expectation recomputed here from the data.
async function droughtChecks(page) {
	const at = async (m, wait = 2200) => {
		await setState(page, { dateIndex: await monthIndex(page, m), playing: false });
		await page.waitForTimeout(wait);
		return debug3d(page, "c.droughtFront()");
	};
	const s15 = await at("2015-09");
	const s17 = await at("2017-09");
	check("Drought front: the dry front covers more ground in Sep 2015 than in Sep 2017", s15.dry > s17.dry * 2 && s15.dryIds.length > s17.dryIds.length && s15.mix > 0.99, `Sep 2015 ${s15.dry} km² round ${s15.dryIds.length} reservoirs, Sep 2017 ${s17.dry} km² round ${s17.dryIds.length}`);
	const want = await page.evaluate(() => {
		const d = window.droughtViz.data;
		const i = d.months.indexOf("2015-09");
		return d.tracked.filter((r) => r.purpose !== "natural-lake").filter((r) => { const a = r.avgByMonth[d.calMonth[i]]; return r.series[i] !== null && a && r.series[i] / a < 0.6; }).map((r) => r.id).sort();
	});
	check("Drought front: in Sep 2015 it spreads from exactly the reservoirs below 60% of average", JSON.stringify([ ...s15.dryIds ].sort()) === JSON.stringify(want), `${want.length}: ${want.join(" ")}`);
	const w17 = await at("2017-03");
	const w23 = await at("2023-03");
	const w17Ids = w17.wetIds.length;
	check("Refill front: present round refilling lakes in Mar 2017 and Mar 2023", w17.wet > 0 && w23.wet > 0 && w17.wetIds.length >= 5, `Mar 2017 ${w17.wet} km² (${w17.wetIds.length} lakes), Mar 2023 ${w23.wet} km² (${w23.wetIds.length})`);
	const mixNext = await page.evaluate(async () => {
		const c = window.droughtViz.views["3d"].debug();
		window.droughtViz.store.set({ dateIndex: window.droughtViz.data.months.indexOf("2015-09") });
		await new Promise((r) => requestAnimationFrame(r));
		await new Promise((r) => requestAnimationFrame(r));
		return c.droughtFront().mix;
	});
	check("Drought front: tweens between months (not a jump)", mixNext > 0 && mixNext < 0.6, `mix two frames after a month change ${mixNext.toFixed(2)}`);
	await page.waitForTimeout(1800);
	const dust = (await debug3d(page, "c.droughtFront()")).dust;
	const cap = await page.evaluate(() => window.droughtViz.views["3d"].ui.quality === "low" ? 18 : 36);
	check("Drought front: a few dust motes drift at the dry edge (capped)", dust > 0 && dust <= cap, `${dust} of at most ${cap}`);
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"front\"]").click());
	await page.waitForTimeout(300);
	const off = await debug3d(page, "c.droughtFront()");
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"front\"]").click());
	await page.waitForTimeout(300);
	const on = await debug3d(page, "c.droughtFront()");
	check("Layers: the Drought front toggle hides and shows the front and its dust", off.on === 0 && off.dust === 0 && on.on === 1, `off ${off.on}/${off.dust}, on ${on.on}`);
	// Close to a refilling lake the teal wash used to dye all the land (Shasta, Apr 2017).
	{
		const picture = () => page.evaluate(() => {
			const c = window.droughtViz.views["3d"].debug();
			const gl = c.sc.renderer.getContext();
			const [ w, h ] = [ gl.drawingBufferWidth, gl.drawingBufferHeight ];
			const px = new Uint8Array(w * h * 4);
			c.sc.renderer.render(c.sc.scene, c.sc.camera);
			gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
			const sum = [ 0, 0, 0 ];
			for (let i = 0; i < px.length; i += 16) for (let k = 0; k < 3; k++) sum[k] += px[i + k];
			return sum.map((v) => v / (px.length / 16));
		});
		const toggled = async () => {
			const a = await picture();
			await page.evaluate(() => document.querySelector("[data-layer-toggle=\"front\"]").click());
			await page.waitForTimeout(400);
			const b = await picture();
			await page.evaluate(() => document.querySelector("[data-layer-toggle=\"front\"]").click());
			await page.waitForTimeout(400);
			return Math.max(...a.map((v, k) => Math.abs(v - b[k])));
		};
		await setState(page, { selected: null, dateIndex: await monthIndex(page, "2017-04") });
		await page.waitForTimeout(2500);
		const wide = await toggled();
		await setState(page, { selected: "SHA" });
		await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().moving(), null, { timeout: 20000, polling: 200 }).catch(() => {});
		await page.waitForTimeout(500);
		const close = await toggled();
		check("Drought front: it colours the wide view and fades out close to a lake (Shasta is not teal)", wide > 1 && close < 1.5, `picture changes by ${wide.toFixed(1)} at the state view, ${close.toFixed(1)} at Shasta (of 255)`);
		await setState(page, { selected: null });
		await page.evaluate(() => window.droughtViz.views["3d"].resetView());
		await page.waitForTimeout(2500);
	}
	{
		await setState(page, { mode: "2d", dateIndex: await monthIndex(page, "2015-09") });
		await page.waitForTimeout(1500);
		const n15 = await page.evaluate(() => [ ...document.querySelectorAll(".drought-2d .front-dry") ].filter((c) => +c.getAttribute("r") > 0).length);
		const path2 = await page.evaluate(() => document.querySelectorAll(".drought-2d .dpath-stop2").length);
		await setState(page, { dateIndex: await monthIndex(page, "2017-03") });
		await page.waitForTimeout(1500);
		const w17 = await page.evaluate(() => ({ dry: document.querySelectorAll(".drought-2d .front-dry").length, wet: document.querySelectorAll(".drought-2d .front-wet").length }));
		await setState(page, { mode: "3d" });
		await waitStill(page, 500);
		check("2D: the drought front draws discs round the dry reservoirs, refill discs in Mar 2017, and the dated path", n15 === s15.dryIds.length && w17.wet === w17Ids && path2 > 0, `Sep 2015 ${n15} dry discs, ${path2} path stops; Mar 2017 ${w17.wet} refill discs`);
	}

	// Flares: the first reservoir (largest) crossing below 40% full in a month, from the data.
	const cross = await page.evaluate(() => {
		const d = window.droughtViz.data;
		const pct = (r, i) => (r.series[i] === null ? null : r.series[i] / r.capacity);
		for (const r of [ ...d.tracked ].sort((a, b) => b.capacity - a.capacity)) {
			if (r.purpose === "natural-lake") continue;
			for (let i = 1; i < d.months.length; i++) {
				if (pct(r, i - 1) !== null && pct(r, i) !== null && pct(r, i - 1) >= 0.4 && pct(r, i) < 0.4) return { id: r.id, m: d.months[i], before: d.months[i - 1] };
			}
		}
		return null;
	});
	const flaresIn = async (m) => {
		await setState(page, { dateIndex: await monthIndex(page, m), playing: false });
		await page.waitForTimeout(150);
		return debug3d(page, "c.flares()");
	};
	const fb = await flaresIn(cross.before);
	const fc = await flaresIn(cross.m);
	const has = (f, id, m) => [ ...f.active, ...f.fired.filter((x) => x.month === m) ].some((x) => x.id === id && x.month === m && x.kind === "cross");
	check("Flare: fires for a reservoir in the month it first drops below 40% full, not the month before", cross && has(fc, cross.id, cross.m) && !fb.active.some((x) => x.id === cross.id), `${cross?.id} ${cross?.before} -> ${cross?.m}; active ${fc.active.map((x) => `${x.id} ${x.kind}`).join(", ")}`);
	const busy = await page.evaluate(() => {
		const d = window.droughtViz.data;
		let best = null;
		for (let i = 1; i < d.months.length; i++) {
			const n = d.tracked.filter((r) => r.purpose !== "natural-lake" && r.series[i - 1] !== null && r.series[i] !== null && r.series[i - 1] / r.capacity >= 0.4 && r.series[i] / r.capacity < 0.4).length;
			if (!best || n > best.n) best = { m: d.months[i], n };
		}
		return best;
	});
	const fbusy = await flaresIn(busy.m);
	await page.waitForTimeout(700);
	const fclash = await debug3d(page, "c.flares()");
	check("Flare labels clear the lake names and each other", fclash.labels > 0 && fclash.clash.length === 0, `${busy.m}: ${fclash.labels} labels${fclash.clash.length ? `; overlap ${fclash.clash.join(", ")}` : ""}`);
	check("Flares: at most three play at once, the rest wait", busy.n > 3 && fbusy.active.length === 3 && fbusy.queued.length >= busy.n - 3, `${busy.m}: ${busy.n} crossings, ${fbusy.active.length} playing, ${fbusy.queued.length} queued`);
	const recM = await page.evaluate(() => {
		const d = window.droughtViz.data;
		const r = d.byId.get("SHA");
		let lo = -1;
		r.series.forEach((v, i) => { if (v !== null && !r.filled[i] && (lo < 0 || v < r.series[lo])) lo = i; });
		return d.months[lo];
	});
	const frec = await flaresIn(recM);
	check("Flare: a teal record-low flare plays on Shasta in its record-low month", [ ...frec.active, ...frec.queued.map((id) => ({ id, kind: "record" })) ].some((x) => x.id === "SHA" && x.kind === "record"), recM);

	// Dated path: each stop is the driest reservoir of 1M AF or more in its month.
	const paths = await debug3d(page, "c.droughtPaths()");
	const minima = await page.evaluate((stops) => {
		const d = window.droughtViz.data;
		return stops.map((s) => {
			const i = d.months.indexOf(s.month);
			let best = null;
			for (const r of d.tracked) {
				if (r.purpose === "natural-lake" || r.capacity < 1e6 || r.filled[i]) continue;
				const a = r.avgByMonth[d.calMonth[i]];
				if (r.series[i] === null || !a) continue;
				if (!best || r.series[i] / a < best.v) best = { id: r.id, v: r.series[i] / a };
			}
			return { month: s.month, id: best?.id, v: best?.v, got: s.id };
		});
	}, paths.flatMap((p) => p.stops));
	check("Drought path: one path per drought, each stop the driest 1M-AF reservoir of its month", paths.length === 2 && minima.length >= 4 && minima.every((x) => x.id === x.got && x.v < 0.85), minima.map((x) => `${x.month} ${x.got}${x.id === x.got ? "" : `≠${x.id}`} ${Math.round(x.v * 100)}%`).join(", "));
	const vis = async (m) => {
		await setState(page, { dateIndex: await monthIndex(page, m), playing: false });
		await page.waitForTimeout(1600);
		return debug3d(page, "c.droughtPaths()");
	};
	const p15 = await vis("2015-09");
	const p19 = await vis("2019-03");
	const p22 = await vis("2022-09");
	check("Drought path: shows only in drought months (Sep 2015 and Sep 2022, not Mar 2019)", p15[0].visible && p15[0].shown === p15[0].stops.length && !p19.some((p) => p.visible) && p22[1].visible && !p22[0].visible, `2015 ${p15.map((p) => p.visible)}, 2019 ${p19.map((p) => p.visible)}, 2022 ${p22.map((p) => p.visible)}`);
	await page.waitForTimeout(800);
	const clash = await page.evaluate(() => {
		const boxes = [ ...document.querySelectorAll(".dpath-stop.on .dpath-text") ].map((e) => e.getBoundingClientRect());
		const names = [ ...document.querySelectorAll(".labels-3d .lbl-text:not(.far)") ].filter((e) => e.closest(".lbl").style.display !== "none" && e.getBoundingClientRect().width).map((e) => e.getBoundingClientRect());
		const ov = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
		return { stops: boxes.length, hits: boxes.filter((b) => names.some((n) => ov(b, n))).length };
	});
	check("Drought path: date labels keep clear of the lake names", clash.stops > 0 && clash.hits === 0, `${clash.stops} stop labels, ${clash.hits} overlapping`);
	// The date label follows the timeline (the latest March / September reading, gone once that is half
	// a year old), and never waits at the edge of a view that has flown in somewhere else.
	const dateLabel = () => page.evaluate(() => {
		const vis = [ ...document.querySelectorAll(".dpath-stop.on:not(.dot-only) .dpath-text") ].filter((e) => getComputedStyle(e).visibility !== "hidden" && e.getBoundingClientRect().width);
		const ui = [ ...document.querySelectorAll(".controls-3d .chip, .detail-card, .stage-btn, .mode-switch") ].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
		const ov = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
		return { texts: vis.map((e) => e.textContent), under: vis.filter((e) => ui.some((r) => ov(e.getBoundingClientRect(), r))).length };
	});
	await vis("2014-10");
	const l14 = await dateLabel();
	await vis("2015-10");
	const l15 = await dateLabel();
	await vis("2017-04");
	const l17 = await dateLabel();
	const fresh = (t, now) => {
		const [ m, y ] = t.split(" ");
		const k = [ "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" ].indexOf(m) + 12 * y;
		return now - k >= 0 && now - k < 6;
	};
	check("Drought path: the date label follows the timeline, never half a year behind it", l14.texts[0]?.startsWith("Sep 2014") && l15.texts[0]?.startsWith("Sep 2015") && l17.texts.every((t) => fresh(t, 2017 * 12 + 3)), `Oct 2014 "${l14.texts}", Oct 2015 "${l15.texts}", Apr 2017 "${l17.texts}"`);
	const flown = [];
	for (const id of [ "ORO", "FOL" ]) {
		await setState(page, { selected: id, dateIndex: await monthIndex(page, "2014-09") });
		await waitStill(page, 600);
		flown.push({ id, ...(await dateLabel()) });
	}
	check("Drought path: flown in elsewhere, no date label sits over or under the toolbar", flown.every((f) => f.under === 0 && f.texts.length === 0), JSON.stringify(flown));
	await setState(page, { selected: null });
	await page.evaluate(() => window.droughtViz.views["3d"].resetView());
	await waitStill(page, 300);
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"path\"]").click());
	await page.waitForTimeout(1500);
	const poff = await debug3d(page, "c.droughtPaths()");
	await page.evaluate(() => document.querySelector("[data-layer-toggle=\"path\"]").click());
	check("Layers: the Drought path toggle hides the path", poff.every((p) => !p.visible), poff.map((p) => p.alpha.toFixed(2)).join(", "));

	// Follow: with Follow on, playing into Sep 2014 glides the camera toward the driest large reservoir.
	await page.evaluate(() => window.droughtViz.views["3d"].debug().home());
	await setState(page, { dateIndex: await monthIndex(page, "2014-08"), playing: false });
	await waitStill(page, 300);
	await page.locator(".js-follow").click();
	const d0 = await page.evaluate(() => {
		const c = window.droughtViz.views["3d"].debug();
		const b = c.basins.byId.get("NML");
		const t = c.pose().target;
		return Math.hypot(t[0] - b.cx, t[2] - b.cz);
	});
	const sep14 = await monthIndex(page, "2014-09");
	await page.evaluate((i) => { const st = window.droughtViz.store; st.set({ playing: true }); st.set({ dateIndex: i }); st.set({ playing: false }); }, sep14);
	await page.waitForTimeout(2600);
	const fol = await page.evaluate(() => {
		const c = window.droughtViz.views["3d"].debug();
		const t = c.pose().target;
		const id = c.followId();
		const b = c.basins.byId.get(id);
		return { id, d: b ? Math.hypot(t[0] - b.cx, t[2] - b.cz) : null, dist: c.pose().dist, pressed: document.querySelector(".js-follow").getAttribute("aria-pressed") };
	});
	const driest = minima.find((x) => x.month === "2014-09")?.id ?? "NML";
	check("Follow: playing through Sep 2014 glides the camera to the driest large reservoir", fol.id === driest && fol.d !== null && fol.d < d0 * 0.2 && fol.pressed === "true", `${fol.id} (driest ${driest}), target ${d0.toFixed(0)} -> ${fol.d?.toFixed(1)} units away`);
	const box = await page.locator("#view-3d canvas").boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.wheel(0, -200);
	await page.waitForTimeout(300);
	check("Follow: a user zoom turns follow off", (await page.locator(".js-follow").getAttribute("aria-pressed")) === "false" && !(await page.evaluate(() => window.droughtViz.views["3d"].ui.follow)));
	await page.evaluate(() => window.droughtViz.views["3d"].debug().home());
	await waitStill(page, 300);
}

// The state view: the whole outline inside the area no button covers, centred, and the same picture
// after "Reset view", at three desktop sizes.
async function homeViewChecks(browser, base) {
	for (const [ width, height ] of [ [ 1280, 720 ], [ 1440, 900 ], [ 1920, 1080 ] ]) {
		const { ctx, page } = await openPage(browser, base, { query: "?mode=3d", viewport: { width, height } });
		await waitStill(page, 600);
		const read = () => page.evaluate(() => {
			const c = window.droughtViz.views["3d"].debug();
			const s = document.querySelector("#stage").getBoundingClientRect();
			const over = [ ...document.querySelectorAll(".controls-3d .chip, .map-dock > *") ].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
			// The free area, measured here from the page itself.
			const top = Math.max(...over.filter((r) => r.top < s.top + s.height / 2).map((r) => r.bottom)) - s.top;
			const bottom = Math.min(...over.filter((r) => r.top > s.top + s.height / 2).map((r) => r.top)) - s.top;
			return { box: c.outlineBox(), free: [ 0, top, s.width, bottom ], pose: c.pose(), az: c.pose().az };
		});
		const a = await read();
		const [ b, f ] = [ a.box, a.free ];
		const size = `${width}x${height}`;
		const offX = (b[0] + b[2] - f[0] - f[2]) / 2;
		const offY = (b[1] + b[3] - f[1] - f[3]) / 2;
		const fill = Math.max((b[2] - b[0]) / (f[2] - f[0]), (b[3] - b[1]) / (f[3] - f[1]));
		check(`State view ${size}: the whole state is inside the free area, centred and filling it`, b[0] >= f[0] && b[1] >= f[1] && b[2] <= f[2] && b[3] <= f[3] && Math.abs(offX) < 6 && Math.abs(offY) < 6 && fill > 0.9,
			`outline ${b.map(Math.round)} in ${f.map(Math.round)}, off centre ${offX.toFixed(1)}, ${offY.toFixed(1)} px, fills ${(fill * 100).toFixed(0)}%`);
		// From another place: fly to a lake (its card opens), then reset.
		await setState(page, { selected: "ORO" });
		await waitStill(page, 300);
		await page.locator("#reset-view").click();
		await setState(page, { selected: null });
		await waitStill(page, 600);
		const z = (await read()).box;
		const drift = Math.max(...z.map((v, i) => Math.abs(v - b[i])));
		check(`State view ${size}: Reset view returns to the same picture`, drift < 1, `outline within ${drift.toFixed(2)} px`);
		if (width === 1440) {
			await page.setViewportSize({ width: 1280, height: 720 });
			await waitStill(page, 800);
			const r = await read();
			check("State view: it refits when the window changes size", r.box[0] >= r.free[0] && r.box[1] >= r.free[1] && r.box[2] <= r.free[2] && r.box[3] <= r.free[3], `${r.box.map(Math.round)} in ${r.free.map(Math.round)}`);
		}
		await ctx.close();
	}
}

// First visit: welcome card, the "More" menu, the stage filling the first screen, one label per drought path,
// and the snow chart's April 1 note.
async function firstVisitChecks(browser, base) {
	{
		const { ctx, page, errors } = await openPage(browser, base, { welcome: true });
		const card = page.locator(".welcome");
		const tracked = await page.evaluate(() => window.droughtViz.data.tracked.length);
		const statePct = (await page.locator(".js-state-pct").innerText()).trim();
		const text = (await card.count()) ? await card.innerText() : "";
		check("First visit: welcome card shows, with this month's statewide figure from the data", (await card.isVisible()) && text.includes(`${tracked} tracked reservoirs`) && text.includes(statePct), text.slice(0, 120));
		await page.locator(".welcome-explore").click();
		check("First visit: Explore closes the card", (await card.count()) === 0);
		await page.reload();
		await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000, polling: 500 });
		check("First visit: the card stays closed after a reload", (await page.locator(".welcome").count()) === 0);
		const moreHidden0 = await page.locator("#more-list").isHidden();
		await page.locator("#more-btn").click();
		const moreOpen = await page.locator("#more-list").isVisible();
		const labels = await page.locator("#more-list button:visible").allInnerTexts();
		await page.keyboard.press("Escape");
		check("More menu: closed by default, opens with Copy link / Projection / Hand control, Escape closes it", moreHidden0 && moreOpen && [ "Copy link", "Projection", "Hand control" ].every((l) => labels.includes(l)) && (await page.locator("#more-list").isHidden()), labels.join(", "));
		const box = await page.evaluate(() => {
			const st = document.querySelector("#stage").getBoundingClientRect();
			const tl = document.querySelector(".bottom-row").getBoundingClientRect();
			return { stageH: Math.round(st.height), tlBottom: Math.round(tl.bottom + scrollY), vh: innerHeight, first: document.querySelector(".sidebar .panel-title").textContent.trim() };
		});
		check("Layout: the stage fills the first screen and the timeline stays on it", box.stageH >= 0.6 * box.vh && box.tlBottom <= box.vh, `stage ${box.stageH} px, timeline bottom ${box.tlBottom} of ${box.vh}`);
		check("Layout: the statewide figure leads the sidebar", box.first === "Statewide this month", box.first);
		await setState(page, { dateIndex: await monthIndex(page, "2015-09") });
		await page.waitForTimeout(1500);
		const stops = await page.evaluate(() => ({ dots: document.querySelectorAll(".dpath-stop.on").length, texts: document.querySelectorAll(".dpath-stop.on:not(.dot-only)").length }));
		check("Drought path: only the newest stop keeps a date label", stops.dots > 1 && stops.texts <= 1, `${stops.dots} stops shown, ${stops.texts} with a label`);
		await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
		const snowVal = await page.locator('[data-chart="snow"] .js-val').innerText();
		const aprDots = await page.locator('[data-chart="snow"] .chart-apr circle').count();
		check("Snow chart: April 1 readings dotted, and an autumn month quotes that year's April 1 figure", aprDots >= 10 && /Apr 1: \d+%/.test(snowVal), `${aprDots} dots, "${snowVal}"`);
		check("First visit: zero console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
		await ctx.close();
	}
	{
		const { ctx, page } = await openPage(browser, base, { welcome: true, query: "?month=2015-03" });
		check("First visit: no welcome card on a shared link", (await page.locator(".welcome").count()) === 0);
		await ctx.close();
	}
}

// Then / Now by the timeline: the original work's month and the latest in the data, in every view.
async function thenNowChecks(browser, base) {
	const { ctx, page, errors } = await openPage(browser, base, { query: "", viewport: { width: 1440, height: 900 } });
	const read = () => page.evaluate(() => {
		const d = window.droughtViz.data;
		const pct = (i) => `${Math.round(d.totals[i].pct * 100)}%`;
		const [ a, z ] = [ d.months.indexOf("2014-09"), d.months.length - 1 ];
		return {
			i: window.droughtViz.store.get().dateIndex, a, z,
			b: [ ...document.querySelectorAll(".then-now button") ].map((b) => ({ on: b.getAttribute("aria-pressed") === "true", text: b.innerText.replace(/\s+/g, " "), label: b.getAttribute("aria-label") })),
			want: [ a, z ].map((i) => [ window.d3.timeFormat("%b %Y")(d.dates[i]), pct(i) ]),
			prov: d.provisional[z],
			w: document.querySelector(".track").clientWidth,
		};
	});
	const s0 = await read();
	check("Then / Now: the page opens on Then, both dates and figures from the data", s0.i === s0.a && s0.b.length === 2 && s0.b[0].on && !s0.b[1].on && s0.b.every((b, k) => s0.want[k].every((t) => b.text.includes(t))), s0.b.map((b) => b.text).join(" | "));
	check("Then / Now: a provisional latest month is marked, in words and to screen readers", !s0.prov || (/provisional/.test(s0.b[1].text) && /provisional/.test(s0.b[1].label)), s0.b[1].label);
	const now = page.locator(".then-now button").nth(1);
	const then = page.locator(".then-now button").nth(0);
	const res = [];
	for (const mode of [ "3d", "2d", "wood" ]) {
		await page.locator(`.mode-switch button[data-mode="${mode}"]`).click();
		await page.waitForFunction((m) => document.body.dataset.mode === m, mode, { timeout: 30000 });
		await now.focus();
		await page.keyboard.press("Enter");
		const n = await read();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Space");
		const t = await read();
		res.push({ mode, ok: n.i === n.z && n.b[1].on && !n.b[0].on && t.i === t.a && t.b[0].on && !t.b[1].on && n.w === t.w });
	}
	check("Then / Now: works from the keyboard in 3D, 2D and Wood, with the pressed state, and the track keeps its width", res.every((r) => r.ok), JSON.stringify(res));
	await setState(page, { dateIndex: 40 });
	const mid = await read();
	check("Then / Now: neither is pressed at any other month", mid.b.every((b) => !b.on));
	await page.locator('.mode-switch button[data-mode="3d"]').click();
	await page.waitForTimeout(500);
	await now.click();
	const link = await page.evaluate(() => window.droughtViz_linkFor());
	check("Then / Now: a copied link carries the month", link.includes(`month=${await page.evaluate(() => window.droughtViz.data.months.at(-1))}`), link.split("?")[1]);
	await page.locator(".js-compare").click();
	await page.waitForTimeout(300);
	const sides = () => page.evaluate(() => [ +document.querySelector(".js-compare-month").value, window.droughtViz.store.get().dateIndex ]);
	const c1 = await sides();
	await then.click();
	const c2 = await sides();
	check("Then / Now: with Compare open the two halves are always the two months", c1.join() === [ s0.a, s0.z ].join() && c2.join() === [ s0.z, s0.a ].join(), `${c1} then ${c2}`);
	await page.locator(".js-compare").click();
	await page.locator(".js-replay").click();
	await page.waitForTimeout(900);
	await now.click();
	await page.waitForTimeout(500);
	const r = await read();
	check("Then / Now: it stops a running drought replay and stays on the month", r.i === r.z && (await page.locator(".js-replay").getAttribute("aria-pressed")) === "false");
	check("Then / Now: zero console errors", errors.length === 0, errors.slice(0, 2).join(" | "));
	await ctx.close();
	{
		const { ctx: c, page: p } = await openPage(browser, base, { welcome: true, query: "?mode=2d" });
		const t = await p.locator(".welcome").innerText();
		check("Then / Now: the welcome card points to it with the latest month's figure", t.includes("Press Now") && t.includes(s0.want[1][1]), t.match(/Press.*/)?.[0]);
		await c.close();
	}
}

// Where each lake's water comes from (js/waterFrom.js, js/three/tunnel.js).
async function waterFromChecks(browser, base) {
	const { ctx, page, errors } = await openPage(browser, base, { query: "?month=2017-04&quality=high", viewport: { width: 1440, height: 900 } });
	const w = await page.evaluate(() => window.droughtViz.views["3d"].debug().inflowWidths());
	const ends = w.filter((x) => !x.fed);
	check("Inflows: every river above a lake starts as a thread and grows, so none has a cut end on a hillside", ends.length > 20 && ends.every((x) => x.start < x.widest * 0.2), `${ends.length} rivers, widest start ${(Math.max(...ends.map((x) => x.start / x.widest)) * 100).toFixed(0)}% of its full width`);
	const wide = (id) => w.find((x) => x.id === id)?.widest ?? 0;
	check("Inflows: lakes filled by pipe (Perris, Diamond Valley) have no made-up river; Castaic Creek is small", !wide("PRR") && !wide("DMV") && wide("CAS") > 0 && wide("CAS") < wide("PNF") * 0.6, `Castaic ${wide("CAS").toFixed(2)}, Pine Flat ${wide("PNF").toFixed(2)}`);
	const dry = [];
	for (const m of [ "2017-04", "2019-06" ]) { // (both are over 90 percent full in June 2019)
		await setState(page, { dateIndex: await monthIndex(page, m) });
		await page.waitForTimeout(3000);
		dry.push(...await page.evaluate(() => {
			const c = window.droughtViz.views["3d"].debug();
			return c.outflow().filter((o) => [ "PRR", "DMV" ].includes(o.id)).map((o) => ({ id: o.id, pct: +o.pct.toFixed(2), length: o.length, water: +(o.width + o.spill + o.mist).toFixed(3), lines: c.riverLinks().filter((l) => l.id === o.id).length }));
		}));
	}
	check("Below Perris and Diamond Valley there is no river, and no water over the spillway even when nearly full (both empty into pipes)", dry.length === 4 && dry.every((o) => !o.length && o.water < 0.01 && !o.lines) && dry.filter((o) => o.pct > 0.9).length === 2, JSON.stringify(dry));
	await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
	const says = async (id) => {
		await setState(page, { selected: id });
		return page.evaluate(() => { const e = document.querySelector(".detail-from"); return e.hidden ? null : e.textContent; });
	};
	const [ cas, prr, dmv, whi, pnf, cla ] = [ await says("CAS"), await says("PRR"), await says("DMV"), await says("WHI"), await says("PNF"), await says("CLA") ];
	check("Detail card: one line says where the water comes from; without a source there is no line", /Angeles Tunnel/.test(cas) && /underground/.test(cas) && /California Aqueduct/.test(prr) && /California Aqueduct/.test(dmv) && /Trinity River/.test(whi) && /Clear Creek Tunnel/.test(whi) && /Kings River/.test(pnf) && cla === null, cas);
	await setState(page, { selected: "CAS" });
	await waitStill(page);
	const tag = await page.evaluate(async () => {
		const c = window.droughtViz.views["3d"].debug();
		const b = c.basins.byId.get("CAS");
		c.sc.camera.position.set(b.cx + 4, 28, b.cz - 45);
		c.sc.controls.target.set(b.cx + 4, 0, b.cz);
		c.sc.controls.update();
		await new Promise((r) => setTimeout(r, 1200));
		const e = document.querySelector(".tunnel-tag");
		const [ r, s ] = [ e.firstChild.getBoundingClientRect(), document.querySelector(".stage").getBoundingClientRect() ];
		return { text: e.innerText, seen: e.style.display !== "none" && !e.classList.contains("no-room"), inside: r.left > s.left && r.right < s.right && r.top > s.top && r.bottom < s.bottom };
	});
	check("Angeles Tunnel: named as underground beside its line, from the north over Castaic", /Angeles Tunnel \(underground\)/.test(tag.text) && tag.seen && tag.inside, JSON.stringify(tag));
	await page.locator(".stage").screenshot({ path: path.join(SHOTS, "3d-castaic-tunnel.png") });
	check("Water sources: zero console errors", errors.length === 0, errors.slice(0, 2).join(" | "));
	await ctx.close();
}

// The surveyed land round seven dams (js/three/site.js).
// The then-and-now line on the surveyed land (js/view3d.js, js/three/controls3d.js).
async function splitChecks(page, ready, debug) {
	await setState(page, { selected: "ORO" });
	await ready(page, "ORO");
	await setState(page, { dateIndex: await monthIndex(page, "2019-06") });
	const btn = page.locator(".js-compare");
	const label = await btn.innerText();
	await btn.click();
	await page.waitForTimeout(1500);
	const read = () => page.evaluate(() => {
		const d = window.droughtViz.data;
		const q = (s) => document.querySelector(s);
		return { open: !q(".compare-split").hidden, left: d.months[+q(".js-compare-month").value], right: d.months[+q(".js-compare-right").value], now: d.months[window.droughtViz.store.get().dateIndex], at: +q(".compare-handle").getAttribute("aria-valuenow"), sel: window.droughtViz.store.get().selected };
	});
	const a = await read();
	check("Then and now: on the land the button opens September 2014 beside April 2017", /Then and now/.test(label) && a.open && a.left === "2014-09" && a.right === "2017-04", JSON.stringify(a));
	const halves = await debug(page, `(c) => {
		const cv = document.createElement("canvas");
		[ cv.width, cv.height ] = [ 200, 100 ];
		return new Promise((done) => requestAnimationFrame(() => {
			const g = cv.getContext("2d");
			g.drawImage(c.sc.renderer.domElement, 0, 0, 200, 100);
			done([ c.site()?.id ]);
		}));
	}`);
	await page.locator(".compare-handle").focus();
	for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
	const r = await read();
	for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowLeft");
	const l = await read();
	await page.keyboard.press("Home");
	const home = await read();
	const card = await page.evaluate(() => {
		const [ h, k ] = [ document.querySelector(".compare-handle").getBoundingClientRect(), document.querySelector(".detail-card").getBoundingClientRect() ];
		return h.left + h.width / 2 - k.right;
	});
	await page.keyboard.press("End");
	const end = await read();
	check("Then and now: arrow keys, Home and End move the line, and it never goes under the card", halves[0] === "ORO" && r.at > a.at && l.at < r.at && home.at < a.at && end.at > r.at && card >= -2, `${a.at} > ${r.at} > ${l.at}, Home ${home.at}, End ${end.at}, ${card.toFixed(0)} px right of the card`);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	const out = await read();
	check("Then and now: Escape closes it first, keeps the dam open and gives the month back", !out.open && out.sel === "ORO" && out.now === "2019-06", `${out.now}`);
	await btn.click();
	await page.waitForTimeout(500);
	await page.locator(".js-compare-right").selectOption(String(await monthIndex(page, "2021-08")));
	const picked = await read();
	await page.locator(".stage").screenshot({ path: path.join(SHOTS, "3d-land-split.png") });
	const exit = page.locator(".compare-exit");
	const seen = await exit.isVisible();
	await exit.click();
	await page.waitForTimeout(300);
	const left = await read();
	check("Then and now: the right month can be changed too, and a plain Close button leaves it on that month", picked.now === "2021-08" && picked.left === "2014-09" && seen && !left.open && left.now === "2021-08", `${picked.left} beside ${picked.now}`);
	// A lake whose readings stop short: months without one are not offered, and the nearest with one stands in.
	const gap = await page.evaluate(() => {
		const d = window.droughtViz.data;
		const r = d.byId.get("NML");
		const i = d.months.indexOf("2017-04");
		const kept = r.series[i];
		r.series[i] = null;
		window.__kept = [ i, kept ];
		return i;
	});
	await setState(page, { selected: "NML" });
	await ready(page, "NML");
	await btn.click();
	await page.waitForTimeout(500);
	const missing = await read();
	const option = await page.evaluate((i) => { const o = document.querySelector(`.js-compare-right option[value="${i}"]`); return [ o.disabled, o.textContent ]; }, gap);
	check("Then and now: a month without a reading is not offered; the nearest month that has one opens", missing.right !== "2017-04" && /2017-0[2-6]/.test(missing.right) && option[0] && /no reading/.test(option[1]), `${missing.right}; "${option[1]}"`);
	await page.evaluate(() => { const [ i, v ] = window.__kept; window.droughtViz.data.byId.get("NML").series[i] = v; });
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	// Wherever the line stands, the lake's own dot and name, in either month, lie on no month box.
	const over = [];
	let shown = 0;
	const named = [];
	for (const id of [ "SHA", "FOL", "ORO", "CLE", "NML", "DNP", "BER" ]) {
		await setState(page, { selected: id, dateIndex: await monthIndex(page, "2017-04") });
		await ready(page, id);
		await page.waitForTimeout(1500);
		await btn.click();
		await page.waitForTimeout(800);
		await page.locator(".compare-handle").focus();
		let seen = 0;
		for (const [ at, key, n ] of [ [ "opens", "", 0 ], [ "middle", "ArrowRight", 4 ], [ "left", "Home", 1 ], [ "two thirds", "ArrowRight", 7 ], [ "right", "ArrowRight", 3 ], [ "end", "End", 1 ] ]) {
			for (let i = 0; i < n; i++) await page.keyboard.press(key);
			await page.waitForTimeout(900);
			const got = await page.evaluate((id) => {
				const name = window.droughtViz.data.byId.get(id).name.split(" ")[0];
				const tags = [ ...document.querySelectorAll(".compare-tag") ].map((e) => e.getBoundingClientRect());
				const own = [ ...document.querySelectorAll(".labels-3d .lbl") ].filter((e) => e.offsetParent && e.textContent.trim().startsWith(name));
				const parts = own.flatMap((e) => [ e.querySelector(".lbl-dot"), e.querySelector(".lbl-text") ]).filter((e) => e.offsetWidth && getComputedStyle(e).visibility !== "hidden" && !e.classList.contains("far")).map((e) => e.getBoundingClientRect());
				return { n: own.length, bad: parts.filter((r) => tags.some((t) => r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top)).length };
			}, id);
			shown += got.n;
			seen += got.n;
			if (got.bad) over.push(`${id} ${at}`);
		}
		if (seen >= 4) named.push(id);
		await page.keyboard.press("Escape");
		await page.waitForTimeout(400);
	}
	check("Then and now: the lake's dot and name lie on no month box, all seven dams, both months, six places of the line", over.length === 0 && named.length === 7, `${shown} dots looked at${over.length ? `; over a box: ${over.join(", ")}` : ""}${named.length < 7 ? `; often without a dot: all but ${named.join(", ")}` : ""}`);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
}

async function landChecks(browser, base) {
	const IDS = [ "SHA", "FOL", "ORO", "CLE", "NML", "DNP", "BER" ];
	const files = Object.fromEntries(IDS.map((id) => [ id, JSON.parse(fs.readFileSync(path.join(ROOT, "data", "land", `${id}.json`), "utf8")) ]));
	const size = [ "SHA", "FOL" ].flatMap((id) => [ `${id}.json`, `${id}.bin.gz` ]).reduce((a, f) => a + fs.statSync(path.join(ROOT, "data", "land", f)).size, 0);
	check("Real land: both dams' files together stay under 1.5 MB", size < 1.5e6, `${(size / 1024).toFixed(0)} KB`);
	const sizes = IDS.map((id) => [ id, [ `${id}.json`, `${id}.bin.gz`, `${id}-towns.json.gz` ].reduce((a, f) => a + fs.statSync(path.join(ROOT, "data", "land", f)).size, 0) / 1024 ]);
	check("Real land: each of the five later dams' files, towns too, stay under 450 KB (Shasta and Folsom under 600)", sizes.every(([ id, kb ]) => kb < (id === "SHA" || id === "FOL" ? 600 : 450)), sizes.map(([ id, kb ]) => `${id} ${kb.toFixed(0)}`).join(", "));
	const debug = (page, fn, arg) => page.evaluate(`(${fn})(window.droughtViz.views["3d"].debug(), ${JSON.stringify(arg ?? null)})`);
	const ready = async (page, id) => {
		await page.waitForFunction((x) => {
			const s = window.droughtViz.views["3d"].debug();
			return x ? s.site()?.id === x : !s.site();
		}, id, { timeout: 60000, polling: 200 });
		await page.waitForTimeout(2200);
	};
	for (const quality of [ "high", "low" ]) {
		const { ctx, page, errors } = await openPage(browser, base, { query: `?month=2014-09&quality=${quality}` });
		const asked = [];
		page.on("request", (r) => /data\/land\//.test(r.url()) && asked.push(r.url().split("/").pop()));
		const early = await page.evaluate(() => performance.getEntriesByType("resource").filter((e) => /data\/land\//.test(e.name)).length);
		if (quality === "high") {
			await setState(page, { selected: "PNF" });
			await page.waitForTimeout(2500);
			check("Real land: not loaded with the page nor for another dam, which keeps the state map", early === 0 && asked.length === 0 && await debug(page, "(c) => !c.site()"), `${early} at start, ${asked.length} for Pine Flat`);
		}
		for (const id of IDS) {
			const f = files[id];
			await setState(page, { selected: id });
			await ready(page, id);
			// The lake as drawn against the surveyed outline: the same points must be lake in both.
			const r = await debug(page, `(c, f) => {
				const s = c.site();
				const [ L, b ] = [ s.land, s.basin ];
				const rings = f.outline.map(({ hole, d }) => {
					let [ x, y ] = [ 0, 0 ];
					const pts = [];
					for (let i = 0; i < d.length; i += 2) pts.push([ (x += d[i]) * f.outlineUnit, (y += d[i + 1]) * f.outlineUnit ]);
					return { hole, pts };
				});
				const within = (pts, e, n) => {
					let odd = false;
					for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if ((pts[i][1] > n) !== (pts[j][1] > n) && e < (pts[j][0] - pts[i][0]) * (n - pts[i][1]) / (pts[j][1] - pts[i][1]) + pts[i][0]) odd = !odd;
					return odd;
				};
				let [ both, either, wet, clear, wrong ] = [ 0, 0, 0, 0, 0 ];
				const step = 150;
				for (let e = L.box[0]; e < L.box[2]; e += step) {
					for (let n = L.box[1]; n < L.box[3]; n += step) {
						const lakeAt = (a, c) => rings.some((q) => !q.hole && within(q.pts, a, c)) && !rings.some((q) => q.hole && within(q.pts, a, c));
						const real = lakeAt(e, n);
						const drawn = L.inLake(...L.toXZ(e, n));
						both += real && drawn;
						either += real || drawn;
						// (Points within one step of the ground's own grid, 90 m at its coarsest, may fall either side.)
						if ([ [ 90, 0 ], [ -90, 0 ], [ 0, 90 ], [ 0, -90 ] ].every(([ a, c ]) => lakeAt(e + a, n + c) === real)) {
							clear += real;
							wrong += real !== drawn;
						}
						wet += drawn && s.groundY(...L.toXZ(e, n)) < s.state.level;
					}
				}
				// The dam: ground reaches up to its ends, lies under its foot, and its crest stands over the full lake.
				const { halfWidth: hw, crest } = b.dam;
				const ends = [ -1, 1 ].map((k) => (s.groundY(...b.toWorld(0, k * (hw + 0.06))) - crest) / f.UP);
				let gap = -99;
				let low = 99;
				for (let k = -9; k <= 9; k++) {
					const v = hw * 0.98 * k / 10;
					const frac = 1 - Math.abs(k) / 10;
					gap = Math.max(gap, s.groundY(...b.toWorld(b.damU(v) - 0.03, v)) - crest);
					low = Math.min(low, s.groundY(...b.toWorld(-0.2, v)) - b.floorAt(0));
				}
				const pad = b.toWorld(-(b.pad.d0 + b.pad.d1) / 2, b.pad.v((b.pad.d0 + b.pad.d1) / 2));
				const trees = s.trees.list();
				const inWater = trees.filter(([ x, y, z ]) => L.inLake(x, z) && y < b.P).length;
				const onWall = trees.filter(([ x, , z ]) => { const [ u, v ] = b.toLocal(x, z); return Math.abs(v) < hw && u > -b.run * 0.6 && u < b.damU(v); }).length;
				const slope = trees.reduce((a, [ x, y, z ]) => Math.max(a, Math.abs(y - s.groundY(x, z))), 0);
				return {
					match: both / either, clear, wrong, km2: wet * step * step / 1e6, level: s.state.level, pool: b.P, ends, gap, low, pad: (s.groundY(...pad) - b.pad.y) / f.UP,
					trees: trees.length, kinds: [ ...new Set(trees.map((t) => t[3])) ].length, inWater, onWall, slope: slope / f.UP, vScale: c.vScale(), mapShown: c.land?.visible,
				};
			}`, { outline: f.outline, outlineUnit: f.outlineUnit, UP: 0.008 / 0.42 });
			const who = `${f.name}, ${quality}`;
			check(`Real land (${who}): the full lake drawn has the surveyed outline`, r.match > 0.9 && r.clear > 500 && r.wrong / r.clear < 0.01, `${(r.match * 100).toFixed(1)}% the same; away from the shoreline ${r.wrong} of ${r.clear} points differ`);
			check(`Real land (${who}): the dam stands in its valley, ground meeting its ends and none over its crest`, r.ends.every((m) => m > -8 && m < 40) && r.gap < 0.02 && r.low < 0.1 && Math.abs(r.pad) < 3, `ends ${r.ends.map((m) => m.toFixed(1))} m from the crest, powerhouse ground ${r.pad.toFixed(1)} m off`);
			check(`Real land (${who}): September 2014's low lake stands below full, with bare shore`, r.level < r.pool && r.km2 < f.areaKm2 * (id === "BER" ? 0.8 : 0.75) && r.km2 > f.areaKm2 * 0.3, `${r.km2.toFixed(1)} of ${f.areaKm2} km2`);
			check(`Real land (${who}): trees of every kind stand on the ground, none in the lake or on the dam`, r.trees > 3000 && r.kinds >= 3 && r.inWater === 0 && r.onWall === 0 && r.slope < 3, `${r.trees} trees, ${r.kinds} kinds, ${r.inWater} in the lake, ${r.onWall} on the dam`);
			check(`Real land (${who}): the detail card names the source and that the lake bottom is estimated`, /U\.?S\.? Geological Survey/.test(await page.locator(".detail-note").innerText()) && /estimated/.test(await page.locator(".detail-note").innerText()) && /true scale/i.test(await page.locator(".detail-note").innerText()));
			const town = await debug(page, `(c) => {
				const s = c.site();
				const [ L, b, t ] = [ s.land, s.basin, s.towns ];
				const m = new (Object.getPrototypeOf(s.group.matrix).constructor)();
				let [ n, wet, dam, off, river ] = [ 0, 0, 0, 0, 0 ];
				t.group.traverse((o) => {
					if (!o.isInstancedMesh) return;
					for (let i = 0; i < o.count; i++) {
						o.getMatrixAt(i, m);
						const [ x, y, z ] = [ m.elements[12], m.elements[13], m.elements[14] ];
						const [ u, v ] = b.toLocal(x, z);
						n++;
						wet += L.inLake(x, z);
						river += L.river(x, z)[0] < 0.5;
						dam += Math.abs(v) < b.dam.halfWidth && u > -b.run * 0.6 && u < b.damU(v);
						off = Math.max(off, Math.abs(y - s.groundY(x, z)) * 0.42 / 0.008);
					}
				});
				// The road surface: never under the ground, never over the lake but on a bridge's deck.
				const road = t.group.children[0].geometry.attributes.position;
				let [ sunk, low ] = [ 0, 0 ];
				for (let i = 0; i < road.count; i += 7) {
					const [ x, y, z ] = [ road.getX(i), road.getY(i), road.getZ(i) ];
					if (y < s.groundY(x, z) - 0.02) sunk++;
					if (L.inLake(x, z) && s.groundY(x, z) < b.P - 0.06 && y < b.P - 0.06) low++;
				}
				return { n, wet, dam, river, off, sunk, low, points: road.count, roads: t.stats.roads, bridges: t.stats.bridges.length };
			}`);
			check(`Real land (${who}): roads and houses stand on the ground, no house in the lake, the river or the dam`, town.n > (quality === "high" ? 1000 : 500) && town.wet === 0 && town.river === 0 && town.dam === 0 && town.off < 12 && town.roads > (quality === "high" ? 300 : 40) && town.sunk === 0 && town.low === 0, JSON.stringify(town));
			if (quality === "high") {
				const card = await page.evaluate(() => ({ homes: document.querySelector(".js-homes").innerText, src: document.querySelector(".detail-homes-source").innerText, links: [ ...document.querySelectorAll(".detail-homes-source a") ].map((a) => a.hostname), af: (() => { const s = window.droughtViz.store.get(); return window.droughtViz.data.byId.get(s.selected).series[s.dateIndex]; })(), note: document.querySelector(".detail-note").innerText }));
				const said = parseFloat(card.homes.match(/about ([\d.,]+)/)[1].replace(/,/g, "")) * (/million/.test(card.homes) ? 1e6 : 1);
				check(`Homes line (${f.name}): two homes per acre-foot of this month's water, to two digits; names the state's source and that most is shared`, said === +(card.af * 2).toPrecision(2) && /if all of it went to homes/.test(card.homes) && card.links.length === 2 && card.links.every((h) => h === "cww.water.ca.gov") && /farms/.test(card.src) && /rivers/.test(card.src), `${card.homes} (${Math.round(card.af).toLocaleString("en-US")} AF)`);
				check(`Real land (${f.name}): the card says the houses are marks, not real single houses, and names the Census Bureau`, /Census/.test(card.note) && /not real single houses/.test(card.note));
			}
			const spread = await page.evaluate(async () => {
				const src = window.droughtViz.views["3d"].debug().sc.renderer.domElement;
				await new Promise((q) => requestAnimationFrame(q));
				const d = window.droughtViz.views["3d"].debug();
				d.sc.renderer.render(d.sc.scene, d.sc.camera);
				const cv = document.createElement("canvas");
				[ cv.width, cv.height ] = [ 64, 48 ];
				const g = cv.getContext("2d");
				g.drawImage(src, 0, 0, 64, 48);
				const p = g.getImageData(0, 0, 64, 48).data;
				return new Set(Array.from({ length: 64 * 48 }, (_, i) => (p[i * 4] >> 4) * 256 + (p[i * 4 + 1] >> 4) * 16 + (p[i * 4 + 2] >> 4))).size;
			});
			check(`Real land (${who}): the picture is drawn`, spread > 40, `${spread} colours`);
			if (quality === "high") await page.locator(".stage").screenshot({ path: path.join(SHOTS, `3d-land-${id}.png`) });
			// A wet month: the water rises over the bare shore, never over the dam.
			await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
			await page.waitForTimeout(3000);
			const up = await debug(page, "(c) => ({ level: c.site().state.level, crest: c.site().basin.dam.crest })");
			check(`Real land (${who}): April 2017's water stands higher, below the crest`, up.level > r.level + 0.1 && up.level < up.crest, `${((up.level - r.level) * 0.42 / 0.008).toFixed(1)} m higher`);
			await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
		}
		if (quality === "high") {
			// The short note stands high on the card: read without scrolling, above the buttons that stay at its foot.
			const unseen = [];
			for (const [ width, height ] of [ [ 1440, 900 ], [ 1280, 720 ] ]) {
				await page.setViewportSize({ width, height });
				for (const id of IDS) {
					await setState(page, { selected: id });
					await page.waitForTimeout(400);
					const ok = await page.evaluate(() => {
						const [ card, e, nav ] = [ ".detail-card", ".detail-made", ".detail-card .detail-nav" ].map((q) => document.querySelector(q));
						card.scrollTop = 0;
						const [ c, r, n ] = [ card, e, nav ].map((x) => x.getBoundingClientRect());
						return /bottom estimated/.test(e.innerText) && /houses and trees placed by rule, not real/.test(e.innerText) && r.height > 0 && r.height < 40 && r.top >= c.top && r.bottom <= Math.min(c.bottom, n.top) && r.bottom < innerHeight;
					});
					if (!ok) unseen.push(`${id} ${width}x${height}`);
				}
			}
			await setState(page, { selected: "PNF" });
			const other = await page.locator(".detail-made").isVisible();
			await page.setViewportSize({ width: 1440, height: 1000 });
			check("Real land: the card says, without scrolling at 1440x900 and 1280x720, that the lake bottom is estimated and that houses and trees are placed by rule; only on the seven dams", unseen.length === 0 && !other, unseen.join(", ") || `${IDS.length} dams, two sizes`);
		}
		check(`Real land (${quality}): each file is fetched once`, asked.length === new Set(asked).size && asked.length === IDS.length * 3, asked.join(", "));
		if (quality === "high") {
			await splitChecks(page, ready, debug);
			// Zooming out by hand gives the state map back, zooming in again the land; so do Reset view and another dam.
			await setState(page, { selected: "SHA" });
			await ready(page, "SHA");
			const box = await page.locator("#view-3d canvas").first().boundingBox();
			await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55);
			const roll = async (dy, until) => {
				for (let k = 0; k < 60 && await debug(page, "(c) => Boolean(c.site())") !== until; k++) {
					await page.mouse.wheel(0, dy);
					await page.waitForTimeout(120);
				}
				return await debug(page, "(c) => Boolean(c.site())") === until;
			};
			const out = await roll(240, false);
			const back = await roll(-240, true);
			check("Real land: zooming out returns to the state map and zooming in to the land", out && back, `out ${out}, in ${back}`);
			await page.locator("#reset-view").click();
			await ready(page, null);
			const home = await debug(page, "(c) => ({ d: c.pose().dist, v: c.vScale() })");
			check("Real land: Reset view goes back to the whole state", home.d > 300 && home.v > 0.9, `distance ${home.d.toFixed(0)}`);
			await setState(page, { selected: "FOL" });
			await ready(page, "FOL");
			await setState(page, { selected: "PNF" });
			await ready(page, null);
			await page.waitForTimeout(1500);
			const other = await debug(page, "(c) => { const p = c.pose(); const b = c.basins.byId.get('PNF'); return Math.hypot(p.target[0] - b.damPoint[0], p.target[2] - b.damPoint[1]); }");
			check("Real land: choosing another dam from it flies there on the state map", other < 6, `${other.toFixed(1)} units off`);
		}
		check(`Real land (${quality}): zero console errors`, errors.length === 0, errors.slice(0, 2).join(" | "));
		await ctx.close();
	}
	// Without the files the dam still opens, on the state map.
	const { ctx, page } = await openPage(browser, base, { query: "?month=2014-09" });
	await page.route("**/data/land/**", (r) => r.abort());
	await setState(page, { selected: "SHA" });
	await page.waitForTimeout(6000);
	const lost = await debug(page, "(c) => { const p = c.pose(); const b = c.basins.byId.get('SHA'); return { site: Boolean(c.site()), state: c.siteState('SHA'), d: p.dist, off: Math.hypot(p.target[0] - b.damPoint[0], p.target[2] - b.damPoint[1]) }; }");
	check("Real land: if its files fail, the dam opens on the state map as before", !lost.site && lost.state === "failed" && lost.d < 30 && lost.off < 6, JSON.stringify(lost));
	await ctx.close();
}

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME_EXEC = process.env.CHROME_BIN || (process.platform === "darwin" && fs.existsSync(MAC_CHROME) ? MAC_CHROME : undefined);
const CHROME_ARGS = [ ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(/\s+/) : process.platform === "darwin" ? [ "--use-gl=angle", "--use-angle=metal" ] : [ "--use-angle=swiftshader", "--enable-unsafe-swiftshader" ]), "--ignore-gpu-blocklist", "--autoplay-policy=user-gesture-required" ];

async function main() {
	fs.mkdirSync(SHOTS, { recursive: true });
	const server = process.env.SHARED_URL ? { close() {} } : await serve();
	const base = process.env.SHARED_URL || `http://127.0.0.1:${server.address().port}`;
	const browser = process.env.BROWSER_WS
		? await chromium.connect(process.env.BROWSER_WS)
		: await chromium.launch({ executablePath: CHROME_EXEC, args: CHROME_ARGS });
	const allErrors = [];

	try {
		// ---------- Default mode and WebGL fallback ----------
		let ctx, page, errors;
		if (process.env.ONLY || want("base")) ({ ctx, page, errors } = await openPage(browser, base));
		if (process.env.ONLY === "layers") {
			await snowChecks(page);
			check("Zero console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
			return;
		}
		if (process.env.ONLY === "drought") {
			await droughtChecks(page);
			check("Zero console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
			return;
		}
		if (process.env.ONLY === "years") {
			await yearChartChecks(page, browser, base);
			check("Zero console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
			return;
		}
		if (process.env.ONLY === "firstvisit") {
			await firstVisitChecks(browser, base);
			return;
		}
		if (process.env.ONLY === "water") return await waterFromChecks(browser, base);
		if (process.env.ONLY === "land") return await landChecks(browser, base);
		if (process.env.ONLY === "zoom") {
			await zoomChecks(page);
			check("Zero console errors", errors.length === 0, errors.slice(0, 3).join(" | "));
			return;
		}
		if (want("base")) {
		const elevMeta = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "elevation.json"), "utf8")).grids;
		check("Elevation grids ship in the compact encoding", Object.values(elevMeta).every((g) => g.encoding === "grad-planes-v1" && fs.statSync(path.join(ROOT, "data", g.file)).size === g.rows * g.cols * 2), Object.values(elevMeta).map((g) => `${g.file} ${g.encoding}`).join(", "));
		const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : e.name.endsWith(".js") ? [ `${d}/${e.name}` ] : []));
		const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
		const preloaded = new Set([ ...html.matchAll(/rel="modulepreload" href="([^"]+)"/g) ].map((m) => m[1]));
		const mods = walk("js");
		check("Every module is preloaded from the page head (no import waterfall), and nothing stale", mods.every((m) => preloaded.has(m)) && preloaded.size === mods.length, `${preloaded.size} preloads, ${mods.length} modules; missing ${mods.filter((m) => !preloaded.has(m)).join(", ") || "none"}`);
		const topImgs = await page.evaluate(() => [ ...document.querySelectorAll(".site-header img") ].map((i) => ({ src: i.getAttribute("src"), ok: i.complete && i.naturalWidth > 0 })));
		check("Top bar images all load (naturalWidth > 0)", topImgs.length > 0 && topImgs.every((i) => i.ok), topImgs.map((i) => `${i.src} ${i.ok ? "ok" : "BROKEN"}`).join(", "));
		check("Default view is 3D",(await stateOf(page)).mode === "3d" && (await page.locator("#view-3d canvas").count()) === 1);
		check("Loading overlay clears after 3D builds", await page.locator("#loading.done").count() === 1);
		await firstVisitChecks(browser, base);
		// ---------- Workspace: layers, step, key events, charts, scale bar ----------
		{
			const on = (n) => page.evaluate((k) => window.droughtViz.views["3d"].debug().layerOn(k), n);
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"rivers\"]");
			check("Layers: unchecking Rivers hides the 3D river objects", (await on("rivers")) === false);
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"rivers\"]");
			check("Layers: checking Rivers shows them again", (await on("rivers")) === true);
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"forest\"]");
			check("Layers: unchecking trees hides the riparian forest", (await on("forest")) === false);
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"forest\"]");
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"labels\"]");
			check("Layers: unchecking Labels hides the 3D labels", await page.evaluate(() => getComputedStyle(document.querySelector(".labels-3d")).display === "none"));
			await page.evaluate((q) => document.querySelector(q).click(), "[data-layer-toggle=\"labels\"]");
			await page.evaluate((v) => { const i = document.querySelector(".layer-opacity"); i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); }, "40");
			const lo = await page.evaluate(() => +getComputedStyle(document.querySelector(".labels-3d")).opacity);
			check("Labels opacity slider sets the label layer opacity", Math.abs(lo - 0.4) < 0.01, String(lo));
			await page.evaluate((v) => { const i = document.querySelector(".layer-opacity"); i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); }, "100");
			check("Scale bar shows a distance in km", /\d km$/.test(await page.locator(".scale-bar .scale-text").innerText()));
			await setState(page, { dateIndex: 40, playing: false });
			await page.evaluate((q) => document.querySelector(q).click(), ".step-btn[data-step=\"1\"]");
			check("Step button advances one month", (await stateOf(page)).dateIndex === 41);
			await page.evaluate((q) => document.querySelector(q).click(), ".step-btn[data-step=\"-1\"]");
			check("Step back button goes back one month", (await stateOf(page)).dateIndex === 40);
			const evAll = await page.evaluate(() => [ ...document.querySelectorAll(".event-btn") ].map((b) => ({ id: b.dataset.event, i: +b.dataset.index, m: window.droughtViz.data.months[+b.dataset.index] })));
			const ev = [ "low-2015", "oroville", "low-2022", "ar-2023" ].map((id) => evAll.find((e) => e.id === id) ?? {});
			check("Key events sit at the right months", ev[0].m >= "2014-01" && ev[0].m <= "2015-12" && ev[1].m === "2017-02" && ev[2].m >= "2021-01" && ev[2].m <= "2022-12" && ev[3].m === "2023-01", JSON.stringify(evAll));
			// Snowpack flags come from the processed JSON: the lowest April under 15%, the highest month over 150%.
			const snowEv = await page.evaluate(() => {
				const d = window.droughtViz.data;
				const sp = d.snow.statewide;
				let lo = -1;
				let hi = -1;
				sp.forEach((v, i) => { if (v === null) return; if (d.calMonth[i] === 3 && (lo < 0 || v < sp[lo])) lo = i; if (hi < 0 || v > sp[hi]) hi = i; });
				return { lo: d.months[lo], loV: sp[lo], hi: d.months[hi], hiV: sp[hi] };
			});
			const sl = evAll.find((e) => e.id === "snow-low");
			const sh = evAll.find((e) => e.id === "snow-high");
			check("Snowpack low and high are flagged on the timeline at the data's months", (snowEv.loV < 15 ? sl?.m === snowEv.lo : !sl) && (snowEv.hiV > 150 ? sh?.m === snowEv.hi : !sh) && sl?.m === "2015-04" && sh?.m.startsWith("2023"), JSON.stringify(snowEv));
			check("Timeline draws a marker per key event", (await page.locator(".track .event-mark").count()) === evAll.length);
			await page.evaluate((q) => document.querySelector(q).click(), ".event-btn[data-event=\"oroville\"]");
			check("A key event jumps the timeline to its month", (await stateOf(page)).dateIndex === ev[1].i);
			const pts = await page.evaluate(() => [ ...document.querySelectorAll(".chart-svg") ].map((el) => +el.dataset.points));
			const want = await page.evaluate(() => { const d = window.droughtViz.data; const big = d.tracked.reduce((a, r) => (r.capacity > a.capacity ? r : a)); return [ d.dates.length, d.totals.filter((t) => t.ofAvg !== null).length, big.series.filter((v) => v !== null).length, d.snow.statewide.filter((v) => v !== null).length, ...(d.precip.loaded ? [ d.precip.series.sierra.wytd.filter((v) => v !== null).length ] : []), d.totals.slice(-24).filter((t) => t.reporting).length ]; });
			check("Charts plot one point per month of data (snowpack and precipitation: one per month with data; the outlook chart its last two years)", JSON.stringify(pts) === JSON.stringify(want), `${pts} vs ${want}`);
			await precipOutlookChecks(page);
			await snowChecks(page);
			await droughtChecks(page);
			await yearChartChecks(page, browser, base);
			await setState(page, { dateIndex: 0, playing: true });
			await page.waitForTimeout(900);
			const pl = await stateOf(page);
			await setState(page, { playing: false });
			check("Timeline player advances the month", pl.dateIndex > 0, String(pl.dateIndex));
			check("Selected reservoir card is empty until a pick", /Click a lake/.test(await page.locator("#res-card").innerText()));
			await setState(page, { selected: "SHA" });
			await page.waitForTimeout(200);
			const card = await page.locator("#res-card").innerText();
			check("Selected reservoir card shows the pick's capacity and storage", /Capacity/.test(card) && /AF/.test(card) && /SHA/.test(card), card.slice(0, 80));
			// River elevation profile below the selected dam, from the terrain's own DEM.
			const prof = await page.evaluate(() => {
				const v = window.droughtViz.views["3d"];
				const dem = v.debug().demRange();
				const svg = document.querySelector("[data-chart=reservoir] svg");
				const shown = { mode: svg.dataset.chartMode, points: +svg.dataset.points, dam: svg.querySelectorAll(".chart-dam circle").length, title: document.querySelector("[data-chart=reservoir] .js-title").textContent };
				const rows = [ "SHA", "ORO", "FOL", "NML", "PNF", "BER" ].map((id) => {
					const p = v.riverProfile(id);
					if (!p) return { id, none: true };
					const m = p.points.map((q) => q.m);
					const km = p.points.map((q) => q.km);
					// Medians of five equal stretches downstream: each no higher than the one before (40 m slack).
					const med = [ 0, 1, 2, 3, 4 ].map((k) => {
						const s = m.slice(Math.floor(m.length * k / 5), Math.floor(m.length * (k + 1) / 5)).sort((a, b) => a - b);
						return s[s.length >> 1];
					});
					return { id, n: m.length, km: km[km.length - 1], start: m[0], end: m[m.length - 1], lo: Math.min(...m), hi: Math.max(...m), med, kmUp: km.every((d, i) => !i || d > km[i - 1]) };
				});
				return { dem, shown, rows, sha: v.riverProfile("SHA")?.points.length };
			});
			const sane = (r) => !r.none && r.n >= 20 && r.km >= 20 && r.km < 400 && r.kmUp && r.lo >= prof.dem[0] && r.hi <= prof.dem[1] && r.start > r.end + 30 && r.med.every((v, i) => !i || v <= r.med[i - 1] + 40);
			check("River profile below the selected dam: DEM heights in metres falling downstream, dam marked", prof.shown.mode === "profile" && prof.shown.points === prof.sha && prof.shown.dam === 1 && /River below Shasta/.test(prof.shown.title) && prof.rows.every(sane),
				`${prof.shown.title}; DEM ${prof.dem[0]}..${prof.dem[1]} m; ` + prof.rows.map((r) => r.none ? `${r.id} none` : `${r.id} ${r.start.toFixed(0)}->${r.end.toFixed(0)} m over ${r.km.toFixed(0)} km, stretch medians ${r.med.map((v) => v.toFixed(0)).join("/")}${sane(r) ? "" : " FAIL"}`).join("; "));
			await setState(page, { selected: null });
			await page.waitForTimeout(200);
			check("With no reservoir selected the third chart falls back to storage", await page.evaluate(() => document.querySelector("[data-chart=reservoir] svg").dataset.chartMode === "series"));
			await page.evaluate(() => window.droughtViz.store.set({ dateIndex: window.droughtViz.data.months.indexOf("2014-09") }));
			await page.locator("#reset-view").click();
			await page.waitForTimeout(1800);
		}
		// ---------- Zoom menu in the map dock ----------
		{
			const zv = async () => parseFloat(await page.locator(".zoom-val").innerText());
			const homeD = await debug3d(page, "c.pose().dist");
			const z0 = await zv();
			await page.locator(".zoom-btn").click();
			const opts = await page.locator(".zoom-list [role=menuitem]").allInnerTexts();
			await page.locator(".zoom-list [role=menuitem][data-k=\"12\"]").click();
			await waitStill(page, 300);
			const basin = { val: await zv(), dist: await debug3d(page, "c.pose().dist"), clear: await debug3d(page, "c.nearClear()"), menu: await page.locator(".zoom-list").isHidden(), cur: await page.locator(".zoom-list [aria-current=true]").getAttribute("data-k") };
			await page.locator(".zoom-btn").click();
			await page.locator(".zoom-list [role=menuitem][data-k=\"1\"]").click();
			await waitStill(page, 300);
			const back = await zv();
			check("Zoom menu flies the 3D camera to a preset and shows the current zoom", Math.abs(z0 - 1) < 0.05 && opts.length === 4 && Math.abs(basin.val / 12 - 1) < 0.1 && Math.abs(homeD / basin.dist / 12 - 1) < 0.1 && basin.clear > 0 && basin.menu && basin.cur === "12" && Math.abs(back - 1) < 0.05,
				`start ${z0}x; options ${opts.map((o) => o.replace(/\s+/g, " ")).join(" | ")}; Basin -> ${basin.val}x (distance ${basin.dist.toFixed(0)} of ${homeD.toFixed(0)}), State -> ${back}x`);
			// The readout follows the wheel too.
			const box = await page.locator("#view-3d canvas").boundingBox();
			await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
			for (let k = 0; k < 4; k++) {
				await page.mouse.wheel(0, -200);
				await page.waitForTimeout(30);
			}
			await waitStill(page, 300);
			const wz = await zv();
			const wd = await debug3d(page, "c.pose().dist");
			check("Zoom readout follows wheel zoom", wz > 1.5 && Math.abs(homeD / wd / wz - 1) < 0.05, `${wz}x at distance ${wd.toFixed(0)}`);
			await page.locator("#reset-view").click();
			await waitStill(page, 300);
		}
		await page.waitForTimeout(700);
		const staleStatus = /Loading data/.test(await page.locator("body").ariaSnapshot());
		check("Screen readers no longer find the loading status once the view is ready", !staleStatus);
		await page.waitForTimeout(2500);
		const named = await page.evaluate(() => [ ...document.querySelectorAll(".labels-3d .lbl") ].filter((e) => e.style.display !== "none" && !e.querySelector(".lbl-text").classList.contains("far")).length);
		check("Overview names at least 6 reservoirs", named >= 6, `${named} named`);
		await page.locator(".mode-switch button[data-mode=\"2d\"]").click();
		await page.reload();
		await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000, polling: 500 });
		check("A saved 2D choice is honoured", (await stateOf(page)).mode === "2d");
		await ctx.close();
		allErrors.push(...errors);
		} else if (ctx) await ctx.close();
		if (want("2d")) {
		({ ctx, page, errors } = await openPage(browser, base, { noWebGL: true }));
		check("Without WebGL the page falls back to 2D", (await stateOf(page)).mode === "2d" && (await page.locator(".mode-switch button[data-mode=\"3d\"]").isDisabled()));
		await ctx.close();

		// ---------- Desktop 2D ----------
		({ ctx, page, errors } = await openPage(browser, base, { query: "?mode=2d" }));
		check("?mode=2d opens the 2D map", (await stateOf(page)).mode === "2d");
		{
			await page.locator(".zoom-btn").click();
			const opts2d = await page.locator(".zoom-list [role=menuitem]").count();
			await page.locator(".zoom-list [role=menuitem][data-k=\"4\"]").click();
			await page.waitForTimeout(800);
			const k2 = await page.evaluate(() => window.droughtViz.views["2d"].zoomLevel());
			const t2 = await page.locator(".zoom-val").innerText();
			await page.locator("#reset-view").click();
			await page.waitForTimeout(800);
			check("Zoom menu zooms the 2D map too", opts2d === 4 && Math.abs(k2 - 4) < 0.01 && t2 === "4.0×" && (await page.locator(".zoom-val").innerText()) === "1.0×", `${t2}, k ${k2}`);
		}
		const F = await facts(page);
		const counts = await page.evaluate(() => ({
			counties: document.querySelectorAll(".map-2d .county").length,
			reservoirs: document.querySelectorAll(".map-2d .res").length,
			streams: document.querySelectorAll(".map-2d .stream-flow").length,
			filled: [ ...document.querySelectorAll(".map-2d .res-fill") ].filter((c) => +c.getAttribute("r") > 0).length,
		}));
		check("2D map renders 58 counties", counts.counties === 58, `${counts.counties}`);
		check("2D renders all reservoirs", counts.reservoirs === F.reservoirs, `${counts.reservoirs} of ${F.reservoirs}`);
		const names2d = await page.evaluate(() => [ ...document.querySelectorAll(".map-2d .label") ].filter((t) => t.getAttribute("display") !== "none").map((t) => t.textContent));
		const kb = await page.evaluate(() => [ ...document.querySelectorAll(".map-2d .res") ].filter((e) => e.getAttribute("tabindex") === "0").length);
		await page.locator(".map-2d .res[tabindex=\"0\"]").focus();
		const kbMonth2d = (await stateOf(page)).dateIndex;
		const kbFirst = await page.evaluate(() => document.activeElement.getAttribute("aria-label"));
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowLeft");
		const second = await page.evaluate(() => ({ label: document.activeElement.getAttribute("aria-label"), month: window.droughtViz.store.get().dateIndex, stops: [ ...document.querySelectorAll(".map-2d .res") ].filter((e) => e.getAttribute("tabindex") === "0").length }));
		await page.keyboard.press("Tab");
		const kbOut = await page.evaluate(() => document.activeElement.closest(".map-2d") ? "map" : "out");
		check("2D map is one tab stop; arrow keys move between reservoirs", kb === 1 && /^Shasta/.test(kbFirst) && second.label !== kbFirst && second.stops === 1 && kbOut === "out" && second.month === kbMonth2d, `${kb} tab stop, ${kbFirst} -> ${second.label}, Tab leaves the map: ${kbOut === "out"}`);
		await page.evaluate(() => document.activeElement.blur());
		check("2D map names southern reservoirs too", [ "Isabella", "Castaic", "Diamond Valley" ].every((n) => names2d.includes(n)) && names2d.length >= 10, names2d.join(", "));
		check("2D renders stream links", counts.streams === F.links, `${counts.streams} of ${F.links}`);
		check("2D reservoirs show storage", counts.filled === F.reporting, `${counts.filled} filled, ${F.reporting} with data`);

		// ---------- Data range ----------
		const ym = (m) => { const [ y, mo ] = m.split("-").map(Number); return y * 12 + mo - 1; };
		const first = F.months[0];
		const last = F.months[F.months.length - 1];
		const now = new Date();
		const prevMonth = now.getFullYear() * 12 + now.getMonth() - 1;
		check("Data starts in October 2011", first === "2011-10", first);
		check("Data runs to a recent complete month", ym(last) >= prevMonth - 3 && ym(last) <= prevMonth, `${last} (previous month ${Math.floor(prevMonth / 12)}-${String(prevMonth % 12 + 1).padStart(2, "0")})`);
		check("Months are contiguous", F.months.every((m, i) => i === 0 || ym(m) === ym(F.months[i - 1]) + 1), `${F.months.length} months`);
		const clash = [];
		const startIndex = (await stateOf(page)).dateIndex;
		for (const m of [ "2014-09", "2014-03", "2021-06" ]) {
			await setState(page, { dateIndex: await monthIndex(page, m) });
			clash.push(await page.evaluate(() => {
				const line = document.querySelector(".track .playhead line").getBoundingClientRect();
				return [ ...document.querySelectorAll(".track .band-label") ].filter((t) => t.style.display !== "none").some((t) => { const b = t.getBoundingClientRect(); return line.left > b.left - 1 && line.left < b.right + 1; });
			}));
		}
		await setState(page, { dateIndex: startIndex });
		check("The playhead never cuts through a drought-band label", !clash.some(Boolean), JSON.stringify(clash));
		const lede = await page.locator(".lede").innerText();
		check("Intro states the derived count and range", lede.includes(`${F.reporting} reservoirs`) && /October 2011/.test(lede) && lede.includes(last.slice(0, 4)), lede.slice(0, 90));
		check("Intro explains 35 vs tracked count", lede.includes(`Statewide totals use ${F.tracked.length} of them`), `tracked ${F.tracked.length}`);
		const tl = await page.evaluate(() => { const i = document.querySelector(".timeline input"); i.value = 40; i.dispatchEvent(new Event("input", { bubbles: true })); const a = document.querySelector(".date-readout").innerText; i.value = 0; i.dispatchEvent(new Event("input", { bubbles: true })); return { a, b: document.querySelector(".date-readout").innerText }; });
		check("Timeline readout flags drought-emergency months only", /drought emergency/.test(tl.a) && !/drought emergency/.test(tl.b), `${tl.a.replace("\n", " ")} | ${tl.b.replace("\n", " ")}`);
		const ac = await page.locator(".js-state-sub").innerText();
		check("Acre-feet abbreviation is spelled out", /acre-feet/.test(ac), ac);
		const lc = await page.evaluate(() => { const l = document.querySelector(".lede"), b = document.querySelector(".lede-toggle"); const vis = getComputedStyle(b).display !== "none"; const h0 = l.getBoundingClientRect().height; if (vis) b.click(); const h1 = l.getBoundingClientRect().height; if (vis) b.click(); return { vis, h0, h1, vw: innerWidth }; });
		check("Phone intro is clamped and expandable; desktop shows it whole", lc.vw <= 560 ? lc.vis && lc.h1 > lc.h0 : !lc.vis, JSON.stringify(lc));
		if (lc.vw > 900) check("Desktop dek is not truncated", await page.evaluate(() => { const l = document.querySelector(".lede"); return l.scrollHeight <= l.clientHeight + 1 && getComputedStyle(l).webkitLineClamp === "none"; }));
		const ticks = await page.evaluate(() => ({ ticks: document.querySelectorAll(".track .year-tick").length, labels: document.querySelectorAll(".track .year-tick text").length, bands: document.querySelectorAll(".track .drought-band").length }));
		check("Timeline has a tick per year and two drought bands", ticks.ticks >= Number(last.slice(0, 4)) - 2011 && ticks.bands === 2, JSON.stringify(ticks));
		const gaps = await page.evaluate(() => {
			const d = window.droughtViz.data;
			const dmv = d.byId.get("DMV");
			const i = d.months.indexOf("2012-11");
			return { filled: dmv.filled[i], value: dmv.series[i], inTotal: d.totals[i].filled.some((r) => r.id === "DMV"), reporting: d.totals[i].reporting, tracked: d.tracked.length };
		});
		check("Missing month (Diamond Valley 2012-11) is interpolated and flagged", gaps.filled === "interpolated" && gaps.value > 0 && gaps.inTotal && gaps.reporting === gaps.tracked, JSON.stringify(gaps));
		await setState(page, { dateIndex: await monthIndex(page, "2012-11") });
		check("Summary names the filled month", /Diamond Valley interpolated/.test(await page.locator(".js-note").innerText()));
		await setState(page, { dateIndex: F.months.length - 1 });
		check("Latest months are marked provisional", /provisional/i.test(await page.locator(".date-readout .meta").innerText()), await page.locator(".date-readout .meta").innerText());
		await setState(page, { dateIndex: await monthIndex(page, "2014-09") });

		// ---------- Colour ramp vs no data ----------
		const ramp = await page.evaluate(async () => {
			const { pctColor, NO_DATA_COLOR } = await import("/js/scales.js");
			const nd = window.d3.lab(NO_DATA_COLOR);
			let minChroma = Infinity;
			let minDist = Infinity;
			for (let k = 0; k <= 200; k++) {
				const c = pctColor(k / 200);
				const l = window.d3.lab(c);
				minChroma = Math.min(minChroma, window.d3.hcl(c).c);
				minDist = Math.min(minDist, Math.hypot(l.l - nd.l, l.a - nd.a, l.b - nd.b));
			}
			const pra = document.querySelector(".map-2d .res.no-data");
			return { minChroma, minDist, hollow: pra && +pra.querySelector(".res-fill").getAttribute("r") === 0, hatch: pra && getComputedStyle(pra.querySelector(".res-cap")).fill };
		});
		check("Ramp stays saturated (chroma >= 30 everywhere)", ramp.minChroma >= 30, `min chroma ${ramp.minChroma.toFixed(1)}`);
		check("Ramp stays far from the no-data neutral (Lab distance >= 25)", ramp.minDist >= 25, `min distance ${ramp.minDist.toFixed(1)}`);
		check("No data is drawn hollow and hatched, not grey-filled", ramp.hollow && /hatch-nodata/.test(ramp.hatch), ramp.hatch);

		// ---------- Flood control ----------
		const flood = await page.evaluate(() => {
			const d = window.droughtViz.data;
			const i = d.months.indexOf("2014-09");
			const t = d.totals[i];
			let s = 0, c = 0, low = 0;
			for (const r of d.reservoirs) {
				if (r.floodControl || r.series[i] === null) continue;
				s += r.series[i];
				c += r.capacity;
				if (r.series[i] / r.capacity < 0.4) low += 1;
			}
			const svo = d.byId.get("SVO");
			return { ok: Math.abs(t.pct - s / c) < 1e-9 && t.low === low, svoPct: svo.series[i] / svo.capacity, svoTracked: d.tracked.includes(svo), marks: document.querySelectorAll(".map-2d .res.flood").length };
		});
		check("Flood-control basins are tagged", F.flood.sort().join() === "PRA,SVO", F.flood.join());
		check("Flood-control basins are left out of the totals and the low count", flood.ok && !flood.svoTracked && flood.svoPct < 0.4, `Seven Oaks ${(flood.svoPct * 100).toFixed(1)}% full, excluded`);
		check("Flood-control basins have their own 2D mark", flood.marks === F.flood.length);
		check("Summary title counts the tracked reservoirs", (await page.locator(".js-state-title").innerText()).toLowerCase().startsWith(`${F.tracked.length} tracked reservoirs`), await page.locator(".js-state-title").innerText());
		await page.locator(".map-2d .res.flood").first().hover({ force: true });
		check("Flood-control tooltip explains it", /kept nearly empty by design/.test(await page.locator("#tooltip").innerText()));
		await page.mouse.move(5, 5);

		// ---------- Tooltip follows the date ----------
		await setState(page, { selected: "SHA", dateIndex: await monthIndex(page, "2014-09") });
		await page.locator(".map-2d .res[aria-label^=\"Shasta\"]").hover({ force: true });
		const tipBefore = await page.locator("#tooltip .tt-pct").innerText();
		await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
		const tipAfter = { pct: await page.locator("#tooltip .tt-pct").innerText(), month: await page.locator("#tooltip .tt-month").innerText() };
		const card = { pct: await page.locator(".detail-grid .js-full").innerText(), month: await page.locator(".date-readout .month").innerText() };
		check("2D tooltip re-renders on a date change", tipBefore !== tipAfter.pct && tipAfter.month === card.month, `${tipBefore} -> ${tipAfter.pct}, ${tipAfter.month}`);
		check("2D tooltip agrees with the detail card", tipAfter.pct === card.pct, `tooltip ${tipAfter.pct}, card ${card.pct}`);
		await setState(page, { selected: null });
		await page.mouse.move(5, 5);

		// ---------- Contrast ----------
		const footer = await page.evaluate(() => {
			const lum = (c) => {
				const [ r, g, b ] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => {
					const x = +v / 255;
					return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
				});
				return 0.2126 * r + 0.7152 * g + 0.0722 * b;
			};
			const fg = lum(getComputedStyle(document.querySelector(".site-footer span")).color);
			const bg = lum(getComputedStyle(document.body).backgroundColor);
			return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
		});
		check("Footer text meets AA contrast (4.5:1)", footer >= 4.5, `${footer.toFixed(2)}:1`);

		await page.locator(".map-2d .res").first().hover({ force: true });
		const tip2d = await page.locator("#tooltip").innerText();
		check("2D hover shows tooltip", await page.locator("#tooltip").isVisible() && /Shasta/.test(tip2d), tip2d.split("\n")[0]);
		await page.mouse.move(5, 5);

		// Hit-testing: the point at each reservoir's centre belongs to that reservoir, even inside a bigger neighbour's ring.
		const hits = await page.evaluate(() => {
			const svg = document.querySelector(".map-2d");
			const box = svg.getBoundingClientRect();
			const wrong = [];
			let overlapped = 0;
			const marks = [ ...svg.querySelectorAll(".res") ];
			const at = (g) => { const m = g.getAttribute("transform").match(/translate\(([-\d.]+),([-\d.]+)\)/); return [ +m[1], +m[2] ]; };
			for (const g of marks) {
				const [ x, y ] = at(g);
				if (x < 0 || y < 0 || x > box.width || y > box.height) continue;
				if (marks.some((o) => o !== g && Math.hypot(at(o)[0] - x, at(o)[1] - y) < +o.querySelector(".res-cap").getAttribute("r"))) overlapped++;
				const hit = document.elementFromPoint(box.left + x, box.top + y)?.closest(".res");
				if (hit !== g) wrong.push(g.getAttribute("aria-label").split(":")[0]);
			}
			return { wrong, overlapped };
		});
		check("Hover targets the reservoir under the pointer, not a neighbour's ring", hits.wrong.length === 0 && hits.overlapped > 0, `${hits.overlapped} markers inside a neighbour's ring; wrong: ${hits.wrong.join(", ") || "none"}`);
		check("2D markers carry no dam bar that reads as a stand", (await page.locator(".map-2d .res .res-dam").count()) === 0);

		// Detail card scene: waterline follows % full, low lakes show a bathtub ring, full ones barely any.
		const scene = async (id, m) => {
			await setState(page, { selected: id, dateIndex: await monthIndex(page, m) });
			// The card's waterline animates; give slow software-rendered frames time to finish it.
			await page.waitForTimeout(3000);
			return page.evaluate(() => {
				const s = document.querySelector(".detail-dam");
				return { pct: +s.dataset.pct, water: +s.querySelector(".dam-water").getAttribute("y"), ring: +s.querySelector("clipPath rect").getAttribute("height"), low: s.classList.contains("low"), label: s.getAttribute("aria-label") };
			});
		};
		const sWet = await scene("ORO", "2017-04");
		const sDry = await scene("ORO", "2014-09");
		check("Detail scene waterline rises with % full", sDry.pct < sWet.pct && sDry.water > sWet.water, `${(sDry.pct * 100).toFixed(0)}% y=${sDry.water.toFixed(1)} vs ${(sWet.pct * 100).toFixed(0)}% y=${sWet.water.toFixed(1)}`);
		check("Low reservoir shows a bathtub ring above the water", sDry.low && sDry.ring > sWet.ring && sDry.ring > 20, `ring ${sDry.ring.toFixed(1)} vs ${sWet.ring.toFixed(1)}`);
		check("Detail scene is labelled with the % full", /Oroville/.test(sDry.label) && /of capacity/.test(sDry.label), sDry.label);
		await shot(page, "desktop-2d-detail-scene-drought.png", ".detail-card");
		await setState(page, { selected: null });

		// % of average: the statewide line for the same calendar month, low in the drought, high after 2017's wet winter.
		const avgOf = async (m) => { await setState(page, { dateIndex: await monthIndex(page, m) }); await page.waitForTimeout(100); return page.locator(".js-state-avg").innerText(); };
		const dryAvg = await avgOf("2014-09"), wetAvg = await avgOf("2017-04");
		const pctIn = (t) => +((t.match(/(\d+)% of average/) || [])[1] || NaN);
		check("Statewide storage is shown as % of the average for that month", /of average( \([^)]*MAF\))? for September/.test(dryAvg) && /of average( \([^)]*MAF\))? for April/.test(wetAvg), `${dryAvg} | ${wetAvg}`);
		check("Sep 2014 is well below average and Apr 2017 above it", pctIn(dryAvg) < 80 && pctIn(wetAvg) > 100, `${pctIn(dryAvg)}% vs ${pctIn(wetAvg)}%`);
		await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
		const before = await page.locator(".js-state-pct").innerText();
		await page.locator(".timeline input[type=range]").focus();
		for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowRight");
		const after = await page.locator(".js-state-pct").innerText();
		check("Timeline scrub changes statewide value", before !== after, `${before} -> ${after}`);
		check("Timeline scrub updates month label", /2016/.test(await page.locator(".date-readout .month").innerText()), await page.locator(".date-readout .month").innerText());
		{
			// Statewide gauge: drains to the month's % full (animated), tick at the monthly average.
			const read = () => page.evaluate(() => {
				const g = document.querySelector(".js-gauge");
				const h = g.clientHeight;
				return { r: g.querySelector(".fill-gauge-water").getBoundingClientRect().height / h, pct: +g.dataset.pct, avg: +g.dataset.avg, tick: parseFloat(getComputedStyle(g.querySelector(".fill-gauge-avg")).bottom) / h, h };
			});
			await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
			await page.waitForTimeout(1200);
			const g0 = await read();
			await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
			await page.waitForTimeout(150);
			const gm = await read();
			await page.waitForTimeout(1200);
			const g1 = await read();
			check("Statewide gauge drains to the month's % full, animated, with an average tick",
				g1.h >= 20 && Math.abs(g0.r - g0.pct) < 0.02 && Math.abs(g1.r - g1.pct) < 0.02 && gm.r < g0.r - 0.01 && gm.r > g1.r + 0.01 && Math.abs(g1.tick - g1.avg) < 0.03 && g1.avg > g1.pct,
				`Apr 2017 ${(g0.r * 100).toFixed(0)}% (data ${(g0.pct * 100).toFixed(0)}%), 150 ms in ${(gm.r * 100).toFixed(0)}%, Sep 2014 ${(g1.r * 100).toFixed(0)}% (data ${(g1.pct * 100).toFixed(0)}%), average tick ${(g1.tick * 100).toFixed(0)}% (data ${(g1.avg * 100).toFixed(0)}%)`);
		}

		check("Timeline marks the selected month with a playhead dot", (await page.locator(".track .playhead circle").count()) === 1);
		const ex = await page.evaluate(() => { const t = window.droughtViz.data.totals; const lo = t.reduce((m, d, i) => (d.pct < t[m].pct ? i : m), 0); return { lo, n: document.querySelectorAll(".track .extreme").length }; });
		check("Timeline marks the record low and high", ex.n === 2);
		await page.locator(".track .extreme").first().dispatchEvent("click");
		check("Clicking the low marker jumps to the lowest month", (await stateOf(page)).dateIndex === ex.lo, String((await stateOf(page)).dateIndex));
		await setState(page, { dateIndex: 40 });
		check("Summary shows change since the previous month", /since/.test(await page.locator(".js-state-delta").innerText()), await page.locator(".js-state-delta").innerText());
		await page.locator(".play-btn").click();
		const i0 = (await stateOf(page)).dateIndex;
		await page.waitForTimeout(1300);
		const s1 = await stateOf(page);
		check("Play advances the timeline", s1.playing && s1.dateIndex > i0, `${i0} -> ${s1.dateIndex}`);
		await page.locator(".play-btn").click();
		check("Pause stops the timeline", !(await stateOf(page)).playing);

		// Keyboard: arrows step a month (Shift a year), Space plays; speed button cycles 1x/2x/4x.
		await page.evaluate(() => { document.activeElement?.blur(); document.body.focus(); });
		await setState(page, { dateIndex: 40 });
		await page.keyboard.press("ArrowRight");
		check("Right arrow steps one month on the page", (await stateOf(page)).dateIndex === 41);
		await page.keyboard.press("Shift+ArrowLeft");
		check("Shift+Left arrow steps back a year", (await stateOf(page)).dateIndex === 29);
		await page.keyboard.press(" ");
		check("Space starts playback", (await stateOf(page)).playing);
		await page.keyboard.press(" ");
		check("Space pauses playback", !(await stateOf(page)).playing);
		await page.locator(".speed-btn").click();
		await page.locator(".speed-btn").click();
		check("Speed button cycles to 4x", /4/.test(await page.locator(".speed-btn").innerText()));
		await setState(page, { dateIndex: 10 });
		await page.locator(".play-btn").click();
		await page.waitForTimeout(1300);
		const fast = (await stateOf(page)).dateIndex - 10;
		await page.locator(".play-btn").click();
		check("4x playback advances faster than 1x would", fast >= 8, `${fast} months in 1.3 s`);
		await page.locator(".speed-btn").click();
		const fit = await page.evaluate(() => { const r = document.querySelector(".timeline").getBoundingClientRect(); return { b: r.bottom, vh: innerHeight, vw: innerWidth }; });
		check("Map, summary and timeline fit the first screen on desktop", fit.vw < 1000 || fit.b <= fit.vh, `timeline bottom ${Math.round(fit.b)} of ${fit.vh}`);
		// Key events are flags on the timeline itself: the timeline spans the card, each flag's staff
		// stands on its month, and no two flag labels overlap.
		const row = await page.evaluate(() => {
			const r = (q) => document.querySelector(q).getBoundingClientRect();
			const tr = r(".timeline-panel .track");
			const d = window.droughtViz.data.dates;
			const x = (i) => tr.left + 2 + (tr.width - 4) * (d[i] - d[0]) / (d[d.length - 1] - d[0]);
			const flags = [ ...document.querySelectorAll(".event-flag") ].map((b) => {
				const br = b.getBoundingClientRect();
				const staff = b.dataset.side === "left" ? br.right : br.left;
				return { off: Math.abs(staff - x(+b.dataset.index)), box: [ br.left, br.right, br.top, br.bottom ] };
			});
			const overlap = flags.some((a, i) => flags.some((b, j) => j > i && a.box[0] < b.box[1] && b.box[0] < a.box[1] && a.box[2] < b.box[3] && b.box[2] < a.box[3]));
			const inside = flags.every((f) => f.box[0] >= tr.left - 1 && f.box[1] <= tr.right + 1);
			return { span: r(".timeline-panel").width / r("#map").width, list: document.querySelectorAll("#key-events, .event-list").length, off: Math.max(...flags.map((f) => f.off)), overlap, inside, n: flags.length, spark: r(".timeline-panel .track svg").height, vw: innerWidth };
		});
		check("Key events are flags on a full-width timeline, at their months, not overlapping", row.n >= 4 && row.list === 0 && row.span > 0.98 && row.off <= 3 && !row.overlap && row.inside && row.spark >= 36, JSON.stringify(row));

		await page.locator(".map-2d .res[aria-label^=\"Oroville\"]").click({ force: true });
		await page.waitForTimeout(300);
		check("2D click opens the detail card", await page.locator(".detail-card").isVisible() && /Oroville/.test(await page.locator(".detail-title").innerText()));
		check("Detail card has a storage sparkline", (await page.locator(".detail-spark .spark-line").count()) === 1);
		check("Sparkline shows capacity label and seasonal-average line", (await page.locator(".detail-spark .spark-cap").count()) === 1 && (await page.locator(".detail-spark .spark-avg").count()) === 1);
		await page.keyboard.press("Escape");
		check("Escape closes the detail card", !(await page.locator(".detail-card").isVisible()));

		// Sound: muted by default; a click builds the graph; a second click mutes.
		const s0 = await page.evaluate(() => window.droughtViz.audio.debugState());
		check("Sound is off by default", s0.context === "none" && s0.muted, JSON.stringify(s0));
		await page.locator(".sound-toggle").click();
		await page.waitForTimeout(800);
		const sOn = await page.evaluate(() => window.droughtViz.audio.debugState());
		check("Sound graph builds after a click", sOn.context === "running" && sOn.nodes > 10 && sOn.gain > 0.05, JSON.stringify(sOn));
		await page.locator(".sound-toggle").click();
		await page.waitForTimeout(900);
		const sOff = await page.evaluate(() => window.droughtViz.audio.debugState());
		check("Mute silences the output", sOff.muted && sOff.gain < 0.02, JSON.stringify(sOff));

		await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
		await shot(page, "desktop-2d-light.png");
		await page.locator("#theme-toggle").click();
		check("Theme toggle switches to dark", (await page.evaluate(() => document.documentElement.dataset.theme)) === "dark");
		await page.waitForTimeout(300);
		await shot(page, "desktop-2d-dark.png");
		allErrors.push(...errors);
		await ctx.close();

		}
		if (want("3d-a")) {
		// ---------- Desktop 3D ----------
		({ ctx, page, errors } = await openPage(browser, base, { query: "?mode=3d&month=2014-09" }));
		await waitStill(page);
		const gl = await debug3d(page, "({ tris: c.renderer.info.render.triangles, calls: c.renderer.info.render.calls })");
		check("3D WebGL terrain renders", gl.tris > 100000, `${gl.tris} triangles, ${gl.calls} draw calls`);
		await shot(page, "3d-wide-drought-sep2014.png", ".stage");

		const lvlDry = await debug3d(page, "c.level('SHA')");
		await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
		await page.waitForTimeout(2500);
		const lvlWet = await debug3d(page, "c.level('SHA')");
		check("Timeline raises Shasta's lake level", lvlWet - lvlDry > 0.5, `${lvlDry.toFixed(2)} -> ${lvlWet.toFixed(2)}`);
		{
			// Receding shoreline: the lake eases down to the new month over several frames.
			const tw = await levelFrames(page, "ORO", await monthIndex(page, "2017-04"), await monthIndex(page, "2014-09"));
			const span = tw.a - tw.b;
			const between = tw.seq.filter((v) => v < tw.a - span * 0.02 && v > tw.b + span * 0.02).length;
			const steady = tw.seq.every((v, k) => k === 0 || v <= tw.seq[k - 1] + 1e-6);
			// Flow pulses ride the rivers: more of them in a wet month than in a drought, none with
			// the Rivers layer off.
			const frames = (n) => page.evaluate((n) => new Promise((r) => { const f = () => (--n <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
			const pulseDry = await debug3d(page, "c.pulseCount()");
			await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
			await page.waitForTimeout(3000);
			const pulseWet = await debug3d(page, "c.pulseCount()");
			await debug3d(page, "c.setLayer('rivers', false)");
			await frames(3);
			const pulseOff = await debug3d(page, "c.pulseCount()");
			await debug3d(page, "c.setLayer('rivers', true)");
			await frames(3);
			check("Flow pulses travel the rivers, scaled by release; none with Rivers off", pulseDry > 0 && pulseWet > pulseDry && pulseOff === 0 && (await debug3d(page, "c.pulseCount()")) > 0, `Sep 2014 ${pulseDry}, Apr 2017 ${pulseWet}, Rivers off ${pulseOff}`);
			await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
			await page.waitForTimeout(2500);
			check("Lake level tweens down to the new month over several frames", span > 0.5 && between >= 4 && steady, `ORO ${tw.a.toFixed(2)} -> ${tw.b.toFixed(2)}; frames ${tw.seq.map((v) => v.toFixed(2)).join(" ")}`);
		}
		{
			// Event moments: Oroville's spillway bursts in Feb 2017 and a rain band crosses the state
			// in Jan 2023, each only in its month and gone a few seconds later or on a month change.
			const fx = () => page.evaluate(() => window.droughtViz.views["3d"].debug().eventFx());
			const iO = await monthIndex(page, "2017-02");
			const iR = await monthIndex(page, "2023-01");
			await setState(page, { dateIndex: iO - 1 });
			await page.waitForTimeout(500);
			const f0 = await fx();
			await setState(page, { dateIndex: iO });
			await page.waitForTimeout(700);
			const f1 = await fx();
			await page.waitForTimeout(4500);
			const f2 = await fx();
			await setState(page, { dateIndex: iR });
			await page.waitForTimeout(1500);
			const f3 = await fx();
			await setState(page, { dateIndex: iR + 1 });
			await page.waitForTimeout(300);
			const f4 = await fx();
			check("Event moments: Oroville spillway burst in Feb 2017, rain band in Jan 2023, only in their month and brief",
				!f0.name && f1.name === "oroville" && f1.spill > 0.5 && !f2.name && f3.name === "rain" && f3.rain && f3.level > 0.3 && !f4.name && !f4.rain,
				`month before ${f0.name}; Feb 2017 ${f1.name} spill ${f1.spill?.toFixed(2)}; 5 s later ${f2.name}; Jan 2023 ${f3.name} rain ${f3.rain} at ${f3.level.toFixed(2)}; next month ${f4.name}`);
		}
		{
			// Record-low marker: only in the month a lake hits its lowest storage, gone the month
			// after, and it fades by itself after a few seconds.
			const rec = await page.evaluate(() => window.droughtViz.views["3d"].debug().recordMonths());
			const at = new Set(rec.map((r) => r.i));
			const pick = rec.filter((r) => !at.has(r.i - 1) && !at.has(r.i + 1)).sort((a, b) => a.pct - b.pct)[0];
			const rl = () => page.evaluate(() => window.droughtViz.views["3d"].debug().recordLow());
			await setState(page, { dateIndex: pick.i - 1 });
			await page.waitForTimeout(300);
			const r0 = await rl();
			await setState(page, { dateIndex: pick.i });
			await page.waitForTimeout(800);
			const r1 = await rl();
			const vis = await page.evaluate(() => +getComputedStyle(document.querySelector(".record-low")).opacity);
			await setState(page, { dateIndex: pick.i + 1 });
			await page.waitForTimeout(300);
			const r2 = await rl();
			await setState(page, { dateIndex: pick.i });
			await page.waitForTimeout(5500);
			const r3 = await rl();
			const pctTxt = `${Math.round(pick.pct * 100)}%`;
			check("Record-low ring shows only in a lake's lowest month, with its % from the data, then fades",
				!r0.on && r1.on && r1.id === pick.ids[0] && r1.text.includes(pctTxt) && /lowest since 2011/.test(r1.text) && vis > 0.5 && !r2.on && !r3.on,
				`${rec.length} record months; ${r1.text} at ${(await stateOf(page)).dateIndex}; month before ${r0.on}, after ${r2.on}, 5.5 s later ${r3.on}`);
			check("Record-low label never covers a lake name (it moves, or the name gives way)", r1.clash.length === 0, r1.clash.join(", ") || "no clash");
			// During the replay at 1x a month lasts a fraction of a second: the ring stays its own
			// few seconds while later months play on, then fades by itself.
			// A record month with no other record in the next two years, so nothing replaces it.
			const lone = rec.find((r) => !rec.some((o) => o !== r && o.i >= r.i - 1 && o.i <= r.i + 24)) ?? pick;
			await setState(page, { dateIndex: lone.i - 1 });
			await page.waitForTimeout(300);
			await page.evaluate(() => window.droughtViz.store.set({ playing: true }));
			await page.waitForFunction((i) => window.droughtViz.store.get().dateIndex >= i, lone.i, { timeout: 15000, polling: 20 });
			await page.waitForTimeout(2500);
			const p1 = await rl();
			const moved = (await stateOf(page)).dateIndex - lone.i;
			await page.waitForTimeout(3000);
			const p2 = await rl();
			await page.evaluate(() => window.droughtViz.store.set({ playing: false }));
			check("Record-low ring stays its full few seconds while the replay plays on, then fades", p1.on && p1.id === lone.ids[0] && moved >= 3 && !p2.on && p1.clash.length === 0, `2.5 s in: ${p1.on} (${p1.id}), ${moved} months later; 5.5 s in: ${p2.on}; clash ${p1.clash.join(", ") || "none"}`);
			const rc = await debug3d(page, "c.rainContrast()");
			check("Rain band reads against the dry valley, with paler streaks", rc.band >= 1.4 && rc.streak >= 2, `band ${rc.band.toFixed(2)}:1 over the valley tan, streaks ${rc.streak.toFixed(2)}:1 over the band`);
		}
		await shot(page, "3d-wide-wet-apr2017.png", ".stage");

		const box = await page.locator("#view-3d").boundingBox();
		const [ sx, sy ] = await page.evaluate(() => window.droughtViz.views["3d"].screenPos("ORO"));
		await page.mouse.move(box.x + sx, box.y + sy);
		await page.waitForTimeout(400);
		const tip3d = await page.locator("#tooltip").innerText().catch(() => "");
		check("3D raycast hover shows tooltip", await page.locator("#tooltip").isVisible() && /Oroville/.test(tip3d), tip3d.split("\n")[0]);
		// The open tooltip in 3D follows the timeline too (the pointer stays still).
		const m3 = await page.locator("#tooltip .tt-month").innerText().catch(() => "");
		await setState(page, { dateIndex: await monthIndex(page, "2015-11") });
		const m3b = await page.locator("#tooltip .tt-month").innerText().catch(() => "");
		check("3D tooltip re-renders on a date change", m3 !== m3b && m3b === await page.locator(".date-readout .month").innerText(), `${m3} -> ${m3b}`);
		await setState(page, { dateIndex: await monthIndex(page, "2017-04") });
		await page.mouse.click(box.x + sx, box.y + sy);
		await page.waitForTimeout(300);
		const sel = await stateOf(page);
		check("3D click selects and starts a fly-to", sel.selected === "ORO" && (await debug3d(page, "c.moving()")), sel.selected);
		await waitStill(page);
		check("Fly-to brings the camera close", (await debug3d(page, "c.pose().dist")) < 120, `${(await debug3d(page, "c.pose().dist")).toFixed(0)} units`);
		await shot(page, "3d-oroville-wet.png", ".stage");

		// (Oroville opens on its own surveyed land; the state map's rivers are read back on the state map.)
		await setState(page, { selected: null });
		await page.locator("#reset-view").click();
		await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().site(), null, { timeout: 30000 });
		await waitStill(page);
		// Every dam visibly releases water, but for the two that empty into pipes (js/waterFrom.js); the spillway cascade only runs above ~90% full.
		for (const month of [ "2014-09", "2017-04" ]) {
			await setState(page, { dateIndex: await monthIndex(page, month) });
			await page.waitForTimeout(3500);
			// SwiftShader can run at ~2 fps; let the eased spill values settle before judging them.
			await page.waitForFunction(() => window.droughtViz.views["3d"].debug().outflow().every((o) => (o.spill > 0.05) === (o.pct !== null && o.pct > 0.9 && ![ "PRR", "DMV" ].includes(o.id))), null, { timeout: 15000, polling: 500 }).catch(() => {});
			const out = await debug3d(page, "c.outflow()");
			const piped = (o) => [ "PRR", "DMV" ].includes(o.id);
			const wet = out.filter((o) => o.pct !== null && o.pct > 0.003 && !piped(o));
			// Long enough to see, unless it runs straight into the next lake downstream.
			const bad = wet.filter((o) => !(o.width > 0.3 && (o.length > 3 || o.into || o.joins)));
			check(`${month}: every dam with water has a visible outflow`, wet.length > 30 && bad.length === 0, `${wet.length} dams, min width ${Math.min(...wet.map((o) => o.width)).toFixed(2)}${bad.length ? `, missing: ${bad.map((o) => o.id).join(",")}` : ""}`);
			const wrong = out.filter((o) => (o.spill > 0.05) !== (o.pct !== null && o.pct > 0.9 && !piped(o)));
			check(`${month}: spillway cascade only above 90% full`, wrong.length === 0, `${out.filter((o) => o.spill > 0.05).map((o) => o.id).join(",") || "none spilling"}${wrong.length ? `; wrong: ${wrong.map((o) => `${o.id}@${(o.pct * 100).toFixed(0)}%`).join(",")}` : ""}`);
		}

		// Rivers follow the month: narrower below the big dams in the drought than in the wet spring of 2017.
		const widthsAt = async (m) => {
			await setState(page, { dateIndex: await monthIndex(page, m) });
			await page.waitForTimeout(1500);
			return debug3d(page, "Object.fromEntries(c.outflow().map((o) => [ o.id, o.width ]))");
		};
		const wDry = await widthsAt("2014-09");
		const wWet = await widthsAt("2017-04");
		const bigDams = [ "SHA", "ORO", "CLE", "NML", "DNP", "FOL" ];
		check("Rivers below the big dams run narrower in the drought", bigDams.every((id) => wDry[id] < wWet[id]), bigDams.map((id) => `${id} ${wDry[id].toFixed(2)}→${wWet[id].toFixed(2)}`).join(", "));
		const clear = await debug3d(page, "c.chuteClearance()");
		check("Spillway chutes sit above the ground across their width", clear.length > 10 && Math.min(...clear) > 0, `${clear.length} chutes, min clearance ${Math.min(...clear).toFixed(2)}`);
		const below = await debug3d(page, "c.lakeBelowDam()");
		const belowBad = below.filter((d) => d.bowl || d.wet);
		check("No lake carving or water downstream of any dam's face (arch walls included)", below.length > 30 && belowBad.length === 0, belowBad.map((d) => `${d.id} bowl ${d.bowl} wet ${d.wet}`).join(", ") || `${below.length} dams, ${below.filter((d) => d.bulge > 0.1).length} arches`);
		const chuteMeet = (ends) => ends.filter((e) => !(e.gap < 0.3 && e.dy < 0.3));
		const chuteFmt = (ends) => { const w = ends.reduce((a, e) => (e.gap > a.gap ? e : a), ends[0]); return `${ends.length} chutes at relief ${ends[0].vScale.toFixed(2)}, worst ${w.id} gap ${w.gap.toFixed(2)} dy ${w.dy.toFixed(2)}`; };
		// (Perris's and Diamond Valley's spillways stay dry and have no river to meet)
		const chuteEnds = async () => (await debug3d(page, "c.chuteEnds()")).filter((e) => ![ "PRR", "DMV" ].includes(e.id));
		const chuteState = await chuteEnds();
		check("Spillway chute water runs on to meet the river ribbon (state view)", chuteState.length > 10 && chuteMeet(chuteState).length === 0, chuteMeet(chuteState).map((e) => `${e.id} ${e.gap.toFixed(2)}/${e.dy.toFixed(2)}`).join(", ") || chuteFmt(chuteState));

		// Fly-to: the camera stays above the ground with the dam in view, for the big lakes.
		const flyIds = [ "SHA", "ORO", "CLE", "NML", "DNP", "BER", "ALM", "FOL", "PNF", "ISB", "MIL" ];
		const flyBad = [];
		for (const id of flyIds) {
			await debug3d(page, `c.focus("${id}")`);
			await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().moving(), null, { timeout: 30000, polling: 200 }).catch(() => {});
			await page.waitForTimeout(400);
			const r = await debug3d(page, `({ clear: c.clearance(), dam: c.damInView("${id}"), dist: c.pose().dist })`);
			if (!(r.clear > 1 && r.dam && r.dist < 60)) flyBad.push(`${id} clear ${r.clear.toFixed(1)} dam ${r.dam} dist ${r.dist.toFixed(0)}`);
		}
		check("Fly-to keeps the camera above ground, close, with the dam in view", flyBad.length === 0, flyBad.join("; ") || `${flyIds.length} lakes`);
		const chuteClose = await chuteEnds();
		check("Spillway chute water meets the river ribbon zoomed in (after the relief rescale)", chuteClose[0].vScale < chuteState[0].vScale && chuteMeet(chuteClose).length === 0, chuteMeet(chuteClose).map((e) => `${e.id} ${e.gap.toFixed(2)}/${e.dy.toFixed(2)}`).join(", ") || chuteFmt(chuteClose));
		// Zoomed right in over the steepest reservoirs: the camera stays well above the local
		// terrain (40% of its distance), sees the target past every wall, and the target sits in
		// the open part of the view, not under the detail card.
		const steepBad = [];
		for (const id of [ "PNF", "NML", "DNP", "ORO", "SHA" ]) {
			await setState(page, { selected: id });
			await waitStill(page, 400);
			const sp = (await debug3d(page, "c.viewCheck()")).screen;
			await page.mouse.move(sp[0], sp[1]);
			for (let k = 0; k < 16; k++) {
				await page.mouse.wheel(0, -400);
				await page.waitForTimeout(60);
			}
			await waitStill(page, 1200);
			const v = await debug3d(page, "c.viewCheck()");
			const card = await page.evaluate(() => { const c = document.querySelector(".detail-card"); if (!c || c.hidden) return null; const r = c.getBoundingClientRect(); return [ r.left, r.top, r.right, r.bottom ]; });
			const [ x, y ] = v.screen;
			const onCanvas = x > v.canvas[0] && x < v.canvas[2] && y > v.canvas[1] && y < v.canvas[3];
			const underCard = card && x > card[0] && x < card[2] && y > card[1] && y < card[3];
			if (!(v.ratio >= 0.38 && v.clear && onCanvas && !underCard)) steepBad.push(`${id} height/dist ${v.ratio.toFixed(2)} sight ${v.clear ? "clear" : "blocked"} at ${x.toFixed(0)},${y.toFixed(0)}${underCard ? " under card" : ""}`);
		}
		await setState(page, { selected: null });
		check("Zoomed in over the steepest lakes: above the terrain, clear sight line, target in view", steepBad.length === 0, steepBad.join("; ") || "PNF, NML, DNP, ORO, SHA");
		// Orbiting right down and zooming in cannot put the camera into the hills.
		await page.evaluate(() => { const c = window.droughtViz.views["3d"].debug(); const t = c.sc.controls.target; const p = c.sc.camera.position; p.set(t.x + 15, t.y - 3, t.z + 15); });
		// A frame or two later (SwiftShader frames can take most of a second).
		await page.waitForFunction(() => window.droughtViz.views["3d"].debug().clearance() > 1, null, { timeout: 6000, polling: 200 }).catch(() => {});
		check("Camera stays above the terrain when pushed into it", (await debug3d(page, "c.clearance()")) > 1, `${(await debug3d(page, "c.clearance()")).toFixed(2)} units`);
		const spike = await debug3d(page, "c.maxSpike()");
		check("No terrain spikes: every land cell within 220 m of its neighbours' mean", spike <= 221, `${spike.toFixed(0)} m`);
		const rip = await debug3d(page, "c.riparian()");
		const bays = await debug3d(page, "[ c.isSea(-122.3, 37.7), c.isSea(-122.35, 38.05), c.isSea(-121.6, 38.05) ]");
		check("San Francisco and San Pablo bays are water; the Delta islands stay land", bays[0] && bays[1] && !bays[2], JSON.stringify(bays));
		const rivers = await debug3d(page, "c.mainRivers()");
		check("Overview shows the main-stem rivers", [ "Sacramento", "Feather", "American", "San Joaquin" ].every((n) => rivers.includes(n)), rivers.join(", "));
		await page.waitForFunction(() => window.droughtViz.views["3d"].debug().riverLevelsReady(), null, { timeout: 30000 });
		const samples0 = await debug3d(page, "c.groundSamples()");
		for (const m of [ "2015-09", "2017-02", "2021-09" ]) await setState(page, { dateIndex: await monthIndex(page, m) });
		const samples1 = await debug3d(page, "c.groundSamples()");
		const gap1 = (await debug3d(page, "c.verifyWater()")).maxGap;
		check("A month change re-places the rivers without re-sampling the terrain, still on the ground", samples1 === samples0 && gap1 < 0.35, `${samples1 - samples0} ground samples over 3 month changes, max gap ${gap1} in Sep 2021`);
		const bare = await debug3d(page, "(() => { let n = 0; c.sc.scene.traverse((o) => { const a = o.geometry?.attributes?.bare; if (a) for (let i = 0; i < a.count; i++) n += a.getX(i) > 0.5; }); return n; })()");
		check("Exposed lake beds are marked bare, so the grass and fields shader skips them", bare > 1000, `${bare} lake-bed vertices`);
		const ww = await debug3d(page, "(() => { const w = c.waterways(); const near = (name, id) => { const b = c.basins.byId.get(id); const e = w.ends[name][1]; return Math.hypot(e[0] - b.cx, e[1] - b.cz); }; return { ...w, pym: near('West Branch', 'PYM'), tunnel: w.tunnels['Angeles Tunnel'].map((p, i, all) => (i === 0 ? c.basins.byId.get('PYM') : i === all.length - 1 ? c.basins.byId.get('CAS') : null)).map((b, i) => b && b.sOf(...b.toLocal(w.tunnels['Angeles Tunnel'][i][0], w.tunnels['Angeles Tunnel'][i][2]))).filter((v) => v !== null), prr: near('East Branch', 'PRR'), ids: window.droughtViz.data.reservoirs.map((r) => r.id) }; })()");
		check("Delta channels, California Aqueduct and Delta-Mendota Canal drawn; branches end at Pyramid and Perris, and the underground tunnel runs on from shore to shore to Castaic", ww.delta.includes("Old River") && [ "California Aqueduct", "West Branch", "East Branch", "Delta-Mendota Canal" ].every((n) => ww.canals.includes(n)) && ww.pym < 0.5 && ww.prr < 0.5 && !ww.canals.includes("Angeles Tunnel") && ww.tunnel.length === 2 && ww.tunnel.every((s) => s > 0.98 && s < 1.25), `${ww.delta.length} Delta channels, ${ww.canals.join(", ")}; tunnel ends at ${ww.tunnel.map((s) => s.toFixed(2)).join(" and ")} of the lakes' outlines`);
		check("San Luis Reservoir is not added (line only)", !ww.ids.some((id) => /^(SNL|SLF|LUS)$/.test(id)) && !(await page.evaluate(() => window.droughtViz.data.reservoirs.some((r) => /san luis/i.test(r.name)))));
		const gentle = await debug3d(page, "Object.fromEntries([ 'DMV', 'PRR', 'ORO', 'PNF' ].map((id) => [ id, c.basins.byId.get(id).gentle ]))");
		check("Open-country lakes sit in a gentle saucer; canyon lakes keep steep sides", gentle.DMV > 0.5 && gentle.PRR > 0.5 && gentle.ORO < 0.2 && gentle.PNF < 0.2, JSON.stringify(Object.fromEntries(Object.entries(gentle).map(([ k, v ]) => [ k, +v.toFixed(2) ]))));
		const gold = [];
		for (const m of [ "2017-04", "2014-09" ]) {
			await setState(page, { dateIndex: await monthIndex(page, m) });
			gold.push(await debug3d(page, "c.gold()"));
		}
		check("Grass is golden in a drought September, green in a wet April", gold[1] > 0.7 && gold[0] < 0.2, `Apr 2017 ${gold[0].toFixed(2)}, Sep 2014 ${gold[1].toFixed(2)}`);
		const rf = await debug3d(page, "c.riparian()");
		check("Woodland and shrubs beyond the river banks", rf.forest > 1000 && rf.shrub > 500, `${rf.forest} forest trees, ${rf.shrub} shrubs`);
		// Trees used to stand several times taller than the dams beside them.
		const size = await debug3d(page, "(() => { let tall = 0; let lake = 0; let n = 0; c.sc.scene.getObjectByName('riparian').traverse((o) => { if (!o.isInstancedMesh || o.name === 'trees-rock' || o.name === 'trees-blob') return; const a = o.instanceMatrix.array; for (let i = 0; i < a.length; i += 16) { n++; tall = Math.max(tall, Math.hypot(a[i + 4], a[i + 5], a[i + 6]) * 1.6); for (const b of c.basins.basins) { if (Math.abs(a[i + 12] - b.cx) > b.reach || Math.abs(a[i + 14] - b.cz) > b.reach) continue; const [ u, v ] = b.toLocal(a[i + 12], a[i + 14]); if (u > b.dam.u && b.sOf(u, v) < 1) lake++; } } }); return { tall, lake, n }; })()");
		check("Trees are smaller than the dams and never stand in a lake", size.n > 1000 && size.tall < 0.8 && size.lake === 0, `tallest ${size.tall.toFixed(2)} units, ${size.lake} of ${size.n} in a lake`);
		check("No lake water above the shoreline: the water fades out where the bed meets the level", await debug3d(page, "c.lakeEdgeSoft()"));
		check("Rivers have trees and boulders along their banks", rip.pine + rip.broad > 1000 && rip.rock > 200, `${rip.pine} conifers, ${rip.broad} broadleaf, ${rip.rock} boulders`);
		check("Bank trees grow only on vegetated ground", rip.minVeg >= 0.05, `lowest vegetation under a tree ${rip.minVeg.toFixed(2)}`);
		const homeDist = Math.round(await debug3d(page, "c.homePose().dist"));
		check("Bank trees fade out well before the state overview", rip.fade[1] < homeDist / 2, `gone by ${rip.fade[1]} units; overview at ${homeDist}`);
			allErrors.push(...errors);
			await ctx.close();
		}
		if (want("3d-b")) {
			({ ctx, page, errors } = await openPage(browser, base, { query: "?mode=3d&month=2014-09" }));
			await waitStill(page);
			const box = await page.locator("#view-3d").boundingBox();
		// Wildlife round the dams (waterbirds, vultures, deer, cattle): skipped at the overview,
		// drawn close in, never on steep ground, and waterbirds sit on the month's water.
		{
			await debug3d(page, "c.home()");
			await waitStill(page, 1500);
			const wildFar = await debug3d(page, "({ on: c.sc.scene.getObjectByName('wildlife').visible, calls: c.renderer.info.render.calls })");
			check("Dam-side wildlife is not drawn at the state overview", !wildFar.on, `${wildFar.calls} draw calls at the overview`);
			const afloat = async (m) => {
				await setState(page, { dateIndex: await monthIndex(page, m) });
				await page.waitForTimeout(3500);
				const w = (await debug3d(page, "c.wildlife().water")).filter((x) => x.id === "FOL");
				const bad = w.filter((x) => !(x.bed < x.level - 0.035) || Math.abs(x.y - x.level) > 1e-4);
				return { n: w.length, bad: bad.length };
			};
			await debug3d(page, "c.focus('FOL')");
			await waitStill(page, 1500);
			const wildNear = await debug3d(page, "({ on: c.sc.scene.getObjectByName('wildlife').visible, ...c.wildlife().stats })");
			check("Close to a dam: waterbirds, vultures, deer and cattle are placed", wildNear.on && wildNear.waterbirds > 100 && wildNear.raptors > 20 && wildNear.deer > 20 && wildNear.cattle > 20,
				`${wildNear.waterbirds} waterbirds, ${wildNear.raptors} raptors, ${wildNear.deer} deer, ${wildNear.cattle} cattle`);
			const ground = await debug3d(page, "(() => { const l = c.wildlife(); return { max: l.groundMax, n: l.groundN }; })()");
			check("Nothing stands on steep ground: grade under every deer and cow", ground.n > 100 && ground.max <= 0.2, `${ground.n} on the ground; steepest ${(ground.max * 100).toFixed(1)}% (limit 20%)`);
			// Near true size: no model drawn more than 4x life.
			const caps = await debug3d(page, "c.wildlife().caps");
			const worst = Object.entries(caps).sort((a, b) => b[1] - a[1])[0];
			check("Wildlife is drawn near true size: nothing over 4x", worst[1] <= 4.01, Object.entries(caps).map(([ k, v ]) => `${k} ${v}x`).join(", "));
			// The on-screen size test: the shaders' pixel scale matches the camera and canvas, and
			// nothing under the threshold is counted as drawn.
			const px = await debug3d(page, "(() => { const l = c.wildlife(); const h = c.sc.renderer.domElement.clientHeight; return { u: l.uniforms.pxScale, want: h / (2 * Math.tan(c.sc.camera.fov * Math.PI / 360)), drawn: l.drawn, min: l.minPx[0], mpu: l.metresPerUnit }; })()");
			const shown = Object.entries(px.drawn).filter(([ , v ]) => v.n > 0);
			check("Wildlife is drawn only while at least ~3 px on screen", Math.abs(px.u - px.want) < 1 && Object.keys(px.drawn).length > 0 && shown.every(([ , v ]) => v.min >= px.min),
				`${shown.length ? shown.map(([ k, v ]) => `${k} ${v.n} (>= ${v.min.toFixed(1)} px)`).join(", ") : "none big enough at this view"}; ${(px.u / px.mpu / 8.8).toFixed(2)} px per metre 8.8 units away`);
			// Street level (a few hundred metres up) is allowed round a lake, not elsewhere, and there
			// the Polyfork shore props are big enough to see: a ramp, a pump house and a windmill.
			const lim = await debug3d(page, "(() => { const b = c.basins.byId.get('SHA'); let far = null; let best = -1; for (let x = -450; x <= 450; x += 15) for (let z = -450; z <= 450; z += 15) { const d = Math.min(...c.basins.basins.map((o) => Math.hypot(x - o.cx, z - o.cz) - o.Lu * 1.6)); if (d > best) { best = d; far = [ x, z ]; } } return { lake: c.minDist(b.cx, b.cz), away: c.minDist(...far) }; })()");
			const placed = await debug3d(page, "c.wildlife().stats");
			const street = {};
			const zb = await page.locator("#view-3d").boundingBox();
			for (const name of [ "ramp", "pumphouse" ]) {
				const p = await debug3d(page, `(() => {
					const m = c.sc.scene.getObjectByName("wildlife-${name}"); const b = c.basins.byId.get("SHA");
					const T = window.THREE; const m4 = new T.Matrix4(); const v = new T.Vector3(); let best = null;
					for (let i = 0; i < m.count; i++) { m.getMatrixAt(i, m4); v.setFromMatrixPosition(m4); const d = Math.hypot(v.x - b.cx, v.z - b.cz); if (!best || d < best.d) best = { d, x: v.x, y: v.y, z: v.z }; }
					const k = c.vScale(); c.sc.controls.target.set(best.x, best.y * k, best.z); c.sc.camera.position.set(best.x + 3, best.y * k + 5, best.z + 3);
					return best;
				})()`);
				await page.waitForTimeout(800);
				await page.mouse.move(zb.x + zb.width / 2, zb.y + zb.height / 2);
				for (let k = 0; k < 40; k++) {
					await page.mouse.wheel(0, -300);
					await page.waitForTimeout(40);
				}
				await page.mouse.move(zb.x + 2, zb.y + zb.height - 2);
				await waitStill(page, 1500);
				street[name] = { at: p, ...(await debug3d(page, "({ dist: c.pose().dist, clear: c.nearClear(), drawn: c.wildlife().drawn })")) };
				await page.screenshot({ path: path.join(SHOTS, `3d-street-${name}.png`) });
			}
			const seen = (n) => Object.values(street).some((v) => v.drawn[n]?.n > 0);
			check("Street level near a lake (not elsewhere): ramp, pump house and windmill are drawn", Math.abs(lim.lake - 0.3) < 0.01 && Math.abs(lim.away - 7) < 0.01 && placed.ramps > 20 && placed.pumps > 20
				&& Object.values(street).every((v) => v.dist < 0.5 && v.clear > 0) && [ "ramp", "pumphouse", "windmill" ].every(seen),
				`closest zoom ${lim.lake.toFixed(2)} at Shasta, ${lim.away.toFixed(1)} away from lakes; ${placed.ramps} ramps, ${placed.pumps} pump sites; ${Object.entries(street).map(([ k, v ]) => `${k} view ${(v.dist * 1000).toFixed(0)} m, clearance ${v.clear.toFixed(2)}, drawn ${Object.entries(v.drawn).filter(([ , d ]) => d.n > 0).map(([ n, d ]) => `${n} ${d.min.toFixed(0)}px`).join(" ")}`).join("; ")}`);
			await debug3d(page, "c.focus('FOL')");
			await waitStill(page, 1500);
			const full = await afloat("2017-05");
			const dry = await afloat("2015-09");
			check("Waterbirds sit on the water at Folsom, full (May 2017) and low (Sep 2015)", full.n > 0 && dry.n > 0 && full.bad === 0 && dry.bad === 0,
				`May 2017: ${full.n} afloat, ${full.bad} off the water; Sep 2015: ${dry.n} afloat, ${dry.bad} off the water`);
			await setState(page, { dateIndex: await monthIndex(page, "2014-09") });
		}
		const aniso = await debug3d(page, "[ c.anisotropy(), c.renderer.capabilities.getMaxAnisotropy() ]");
		check("Terrain detail texture uses the GPU's full anisotropic filtering", aniso[0] === aniso[1] && aniso[0] >= 1, `${aniso[0]} of ${aniso[1]}`);
		// Zooming in hard with the wheel stops at the minimum distance, toward the cursor.
		await debug3d(page, "c.focus('NML')");
		await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().moving(), null, { timeout: 30000, polling: 200 }).catch(() => {});
		const zb = await page.locator("#view-3d").boundingBox();
		const t0 = await debug3d(page, "c.sc.controls.target.toArray()");
		await page.mouse.move(zb.x + zb.width * 0.7, zb.y + zb.height * 0.6);
		for (let k = 0; k < 25; k++) {
			await page.mouse.wheel(0, -400);
			await page.waitForTimeout(40);
		}
		await page.waitForTimeout(1200);
		// The closest zoom depends on the place (street level round a lake): read it at the target.
		const z1 = await debug3d(page, "({ dist: c.pose().dist, min: c.minDist(), t: c.sc.controls.target.toArray(), clear: c.clearance() })");
		check("Zoom stops at the minimum distance and above the ground", z1.dist >= z1.min * 0.93 && z1.clear > Math.min(1, z1.dist * 0.3), `${z1.dist.toFixed(2)} (min ${z1.min.toFixed(2)}), clearance ${z1.clear.toFixed(2)}`);
		check("Wheel zoom moves toward the cursor", Math.hypot(z1.t[0] - t0[0], z1.t[2] - t0[2]) > 1, `target moved ${Math.hypot(z1.t[0] - t0[0], z1.t[2] - t0[2]).toFixed(1)} units`);
		await debug3d(page, "c.home()");
		await waitStill(page, 500);
		// Wheel zoom eases: a burst of notches zooms in (then out) monotonically, never more than
		// about 12% in one frame, and the ground point under the cursor stays under it.
		const easeRun = async (dir) => {
			const box = await page.locator("#view-3d canvas").boundingBox();
			const x = box.x + box.width * 0.55;
			const y = box.y + box.height * 0.55;
			const anchor = await debug3d(page, `c.groundUnder(${x}, ${y})`);
			await page.evaluate((a) => {
				const c = window.droughtViz.views["3d"].debug();
				window.__zl = [];
				const f = () => {
					window.__zl.push({ d: c.pose().dist, s: c.toClient(a) });
					window.__zlr = requestAnimationFrame(f);
				};
				window.__zlr = requestAnimationFrame(f);
			}, anchor);
			await page.mouse.move(x, y);
			for (let k = 0; k < 8; k++) {
				await page.mouse.wheel(0, dir * 100);
				await page.waitForTimeout(16);
			}
			await page.waitForTimeout(300);
			await waitStill(page, 300);
			const log = await page.evaluate(() => { cancelAnimationFrame(window.__zlr); return window.__zl; });
			let mono = true;
			let step = 0;
			let drift = 0;
			for (let i = 1; i < log.length; i++) {
				const r = Math.log(log[i].d / log[i - 1].d);
				if (r * dir < -1e-6) mono = false;
				step = Math.max(step, Math.abs(r));
				drift = Math.max(drift, Math.hypot(log[i].s[0] - x, log[i].s[1] - y));
			}
			return { mono, step: Math.exp(step) - 1, drift, from: log[0].d, to: log[log.length - 1].d, frames: log.length };
		};
		const zin = await easeRun(-1);
		const zout = await easeRun(1);
		const lim = await debug3d(page, "[ c.sc.controls.minDistance, c.sc.controls.maxDistance ]");
		check("Wheel zoom eases smoothly toward the cursor, in and out", zin.mono && zout.mono && zin.to < zin.from * 0.6 && zout.to > zout.from * 1.6 && Math.max(zin.step, zout.step) < 0.13 && Math.max(zin.drift, zout.drift) < 4 && zin.to >= lim[0] && zout.to <= lim[1],
			`in ${zin.from.toFixed(0)}->${zin.to.toFixed(0)} over ${zin.frames} frames, out ->${zout.to.toFixed(0)}; largest step ${(100 * Math.max(zin.step, zout.step)).toFixed(1)}%/frame; cursor point drift ${Math.max(zin.drift, zout.drift).toFixed(1)} px`);
		await debug3d(page, "c.home()");
		await waitStill(page, 500);
		await zoomChecks(page);
		// Keyboard zoom (+ and -) for people who cannot use a wheel or pinch; it tilts toward an oblique view close up.
		const k0 = await debug3d(page, "c.pose()");
		await page.focus("#view-3d canvas");
		for (let k = 0; k < 3; k++) {
			await page.keyboard.press("+");
			await waitStill(page, 600);
		}
		const k1 = await debug3d(page, "c.pose()");
		await page.keyboard.press("-");
		await waitStill(page, 600);
		const k2 = await debug3d(page, "c.pose()");
		check("Keyboard + and - zoom the 3D view", k1.dist < k0.dist * 0.6 && k2.dist > k1.dist * 1.2, `${k0.dist.toFixed(1)} -> ${k1.dist.toFixed(1)} -> ${k2.dist.toFixed(1)}, polar ${k0.polar.toFixed(2)} -> ${k1.polar.toFixed(2)}`);

		// Water on the ground: strips sit on the terrain and never run uphill.
		const water = await debug3d(page, "c.verifyWater()");
		check("Rivers and outflows lie on the terrain", water.maxGap < 0.35, `max gap ${water.maxGap} (${water.worst}), ${water.strips} strips`);
		check("Rivers and outflows only run downhill", water.maxClimb <= 0.46, `max climb ${water.maxClimb}`);
		// Rivers meet as confluences: no two lines cut across each other and run on, and the American
		// River below Folsom runs out of the dam's own river instead of starting beside it.
		const crossings = await debug3d(page, "c.riverCrossings()");
		const american = (await debug3d(page, "c.ribbonEnds()")).find((e) => e.name === "American" && e.which === "start");
		check("Rivers join instead of crossing (Folsom's forks end in its inflow)", crossings.length === 0 && american?.to === "FOL" && american.near < 0.3, `${crossings.length} crossings${crossings.length ? ` ${JSON.stringify(crossings.slice(0, 3))}` : ""}; American starts ${american?.near} from ${american?.to}`);
		// No river stops dead on a slope: each one meets another river, a main stem, a lake or the
		// sea, or fades out (dwindling) where the ground levels out or holds it in a hollow.
		const ends = await debug3d(page, "c.riverEndings()");
		const dangling = ends.filter((e) => e.ending === "fade" && !(e.drop >= -0.2 || e.slope < 0.1));
		const endCounts = ends.reduce((m, e) => ({ ...m, [e.ending]: (m[e.ending] ?? 0) + 1 }), {});
		check("No river ends dangling on a slope", ends.length >= 30 && dangling.length === 0, `${Object.entries(endCounts).map(([ k, v ]) => `${k} ${v}`).join(", ")}${dangling.length ? `; dangling: ${dangling.map((e) => `${e.id} slope ${e.slope} drop ${e.drop}`).join(", ")}` : ""}`);
		// Every outflow starts at its dam and every inflow reaches the water, in a drought, a wet
		// spring, the statewide low and each lake's own record low; no line has a gap in it.
		const riverGaps = await debug3d(page, `(() => {
			const d = window.droughtViz.data;
			const sets = [ "2014-09", "2017-04", "2015-09" ].map((m) => [ d.months.indexOf(m), null ]);
			d.reservoirs.forEach((r) => {
				let bi = -1;
				r.series.forEach((v, i) => { if (v !== null && (bi < 0 || v < r.series[bi])) bi = i; });
				if (bi >= 0) sets.push([ bi, r.id ]);
			});
			const bad = { dam: [], water: [], line: [] };
			let checked = 0;
			for (const [ m, only ] of sets) {
				for (const g of c.riverGaps(m)) {
					if (only && g.id !== only) continue;
					checked++;
					const at = d.months[m] + " " + g.id;
					// (both empty into pipes: no river below them either)
					if ([ "PRR", "DMV" ].includes(g.id) ? g.hasOut : !g.hasOut || g.damGap > 1.0) bad.dam.push(at + " " + g.damGap?.toFixed(2));
					// (pipes fill Perris and Diamond Valley: no river is drawn above them, js/waterFrom.js)
					if ([ "PRR", "DMV" ].includes(g.id) ? g.hasIn : !g.hasIn || g.waterGap > 0.3) bad.water.push(at + " " + g.waterGap?.toFixed(2));
					if (g.lineGap > 2.5) bad.line.push(at + " " + g.lineGap.toFixed(2));
				}
			}
			return { checked, bad };
		})()`);
		check("Every outflow starts at its dam (drought, wet, lows); dams that empty into pipes have none", riverGaps.checked > 100 && riverGaps.bad.dam.length === 0, `${riverGaps.checked} lake-months${riverGaps.bad.dam.length ? `; ${riverGaps.bad.dam.slice(0, 6).join(", ")}` : ""}`);
		check("Every inflow reaches the current water (drought, wet, lows); lakes filled by pipe have none", riverGaps.bad.water.length === 0, riverGaps.bad.water.slice(0, 6).join(", ") || "none short");
		check("No gaps inside any river line", riverGaps.bad.line.length === 0, riverGaps.bad.line.slice(0, 6).join(", ") || "none");
		// Each dam's outflow ribbon is drawn starting at the foot of the dam's downstream face, as
		// rendered: at the state view (with the far-view lift on big rivers) and close in, after the
		// relief has flattened for the near zoom.
		{
			const pose0 = await debug3d(page, "c.pose()");
			await debug3d(page, "c.home()");
			await page.waitForFunction(() => !window.droughtViz.views["3d"].debug().moving(), null, { timeout: 30000 });
			await page.waitForTimeout(300);
			const far = await debug3d(page, "c.riverStartGaps()");
			const near = [];
			for (const g of far) {
				await page.evaluate((id) => {
					const c = window.droughtViz.views["3d"].debug();
					const f = c.damInfo(id).faceBase;
					c.setPose({ target: [ f[0], f[1] * c.vScale(), f[2] ], dist: 6, polar: 1.0, az: 0.7 });
				}, g.id);
				await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
				near.push(await page.evaluate((id) => {
					const c = window.droughtViz.views["3d"].debug();
					return { ...c.riverStartGaps().find((r) => r.id === id), vs: c.vScale(), z: c.zoomFactor() };
				}, g.id));
			}
			await debug3d(page, `c.setPose(${JSON.stringify(pose0)})`);
			// Pixel limits were set on a 530 px tall map; they scale with the map's height on screen.
			const pxScale = Math.max(1, (await page.locator("#view-3d canvas").boundingBox()).height / 530);
			const badFar = far.filter((g) => g.xz > 0.1 || g.px > 4 * pxScale);
			const badNear = near.filter((g) => g.xz > 0.1 || g.dy > 0.08 || g.px > 12 * pxScale);
			const worst = (a, k) => Math.max(...a.map((g) => g[k])).toFixed(2);
			check("Every dam's river leaves from the foot of the dam, at the state view and close in (relief flattened)",
				far.length >= 30 && near.length === far.length && badFar.length === 0 && badNear.length === 0 && near.every((g) => g.vs < 0.5 && g.z > 50),
				`${far.length} dams; state max ${worst(far, "px")} px; close (${near[0]?.z.toFixed(0)}x, relief ${near[0]?.vs.toFixed(2)}) max ${worst(near, "xz")} across, ${worst(near, "dy")} up, ${worst(near, "px")} px${[ ...badFar, ...badNear ].length ? `; off: ${[ ...badFar, ...badNear ].map((g) => g.id).join(", ")}` : ""}`);
		}
		// Seen from above, the river starts under what shows of its dam: no strip of bare ground
		// between the foot of the face and the river head (as below Perris, where the face goes
		// under the high ground downstream well short of its full run).
		{
			const gaps = await debug3d(page, "c.basins.basins.map((b) => c.damRiverGap(b.r.id)).filter(Boolean)");
			const off = gaps.filter((g) => g.gap > 0.1 || g.lateral > g.halfWidth);
			check("Every dam's river head is within 0.1 of where the dam shows above the ground (high quality)",
				gaps.length >= 30 && off.length === 0,
				`${gaps.length} dams; max ${Math.max(...gaps.map((g) => g.gap)).toFixed(3)}${off.length ? `; off: ${off.map((g) => `${g.id} ${g.gap}`).join(", ")}` : ""}`);
		}
		// A river that ends at a main stem ends on the drawn main-stem ribbon (the same ribbon is
		// drawn at every zoom, so this holds at the overview, mid and close zooms), and no river
		// line hooks or doubles back on itself.
		const stemJoin = await debug3d(page, `(() => {
			const sp = c.stemPoints();
			const off = c.riverEndings().filter((e) => e.ending === "stem").filter((e) => !sp.some((p) => Math.hypot(p[0] - e.x, p[1] - e.z) < 2.5));
			const hooks = c.riverLinks().filter((l) => l.turn > 120).map((l) => l.id + (l.kind ? " inflow " : " outflow ") + l.turn.toFixed(0));
			return { stems: c.riverEndings().filter((e) => e.ending === "stem").length, off: off.map((e) => e.id), hooks, ribbon: sp.length };
		})()`);
		check("Rivers that reach a main stem end on the drawn main-stem ribbon", stemJoin.stems >= 8 && stemJoin.ribbon > 500 && stemJoin.off.length === 0, `${stemJoin.stems} joins, ${stemJoin.ribbon} ribbon points${stemJoin.off.length ? `; off the ribbon: ${stemJoin.off.join(", ")}` : ""}`);
		check("No river line turns back on itself (no hooks over 120 degrees)", stemJoin.hooks.length === 0, stemJoin.hooks.join(", ") || "none");
		// No square corners or stair-steps: over 1.5 units (about 2 km) either side of any point, no
		// outflow or main-stem river turns by more than about 60 degrees.
		{
			const LIMIT = 60;
			// (A stub under 3 units long, such as a short reach from a dam straight into the river below it, has no
			// 1.5-unit window on both sides to measure over.)
			const turns = (await debug3d(page, "c.riverTurns(1.5)")).filter((t) => (t.kind === "outflow" || t.kind === "main") && t.length >= 3);
			// Clear Lake's outflow is the one known exception: its last reach climbs round a corner of the
			// coarse elevation grid to Indian Valley, where the river cannot curve without running uphill.
			const EXCEPT = { CLA: 80 };
			const sharp = turns.filter((t) => t.turn > (EXCEPT[t.name] ?? LIMIT)).sort((a, b) => b.turn - a.turn);
			check(`No outflow or main river turns more than ${LIMIT} degrees within 1.5 units`, turns.length >= 40 && sharp.length === 0,
				`${turns.length} lines, sharpest ${Math.max(...turns.filter((t) => !(t.name in EXCEPT)).map((t) => t.turn)).toFixed(0)} (CLA ${turns.find((t) => t.name === "CLA")?.turn.toFixed(0)})${sharp.length ? `; over: ${sharp.map((t) => `${t.name} ${t.turn.toFixed(0)}`).join(", ")}` : ""}`);
		}
		// Close up, no ribbon stops square in the middle of a field: every end meets another river,
		// a lake or the sea, or narrows away to nothing (a river fading into the valley floor).
		const ribEnds = await debug3d(page, "c.ribbonEnds()");
		const cut = ribEnds.filter((e) => e.near > 1 && !e.lake && !e.sea && !e.tapered);
		check("No river ribbon ends cut off: each end joins a river, a lake or the sea, or tapers away", ribEnds.length > 60 && cut.length === 0, `${ribEnds.length} ends, ${ribEnds.filter((e) => e.near <= 1).length} joined, ${ribEnds.filter((e) => e.tapered).length} tapered${cut.length ? `; cut off: ${cut.map((e) => `${e.name} ${e.which} ${e.near}`).join(", ")}` : ""}`);
		const longOut = await debug3d(page, "c.outflow().filter((o) => o.length >= 8 || o.joins).length");
		const nOut = await debug3d(page, "c.outflow().length");
		check("Most outflows run well downstream", longOut >= 28, `${longOut} of ${nOut} longer than 8 units or joining a bigger river`);

		// 3D labels: text stays fully opaque; only the plate fades.
		const lbl = await page.evaluate(() => [ ...document.querySelectorAll(".labels-3d .lbl-text") ]
			.filter((e) => e.offsetParent && getComputedStyle(e).visibility !== "hidden")
			.map((e) => +getComputedStyle(e).opacity));
		check("3D label text is never faded", lbl.length > 0 && lbl.every((o) => o === 1), `${lbl.length} visible labels`);

		// Gauge links are data: hidden by default, shown for a selection or with the toggle.
		await setState(page, { selected: null });
		await page.mouse.move(box.x + 5, box.y + 5);
		await page.waitForTimeout(400);
		check("No gauge links visible by default", (await debug3d(page, "c.linksVisible()")) === 0);
		await page.locator(".js-links").click();
		await page.waitForTimeout(300);
		check("Gauge links toggle shows all links", (await debug3d(page, "c.linksVisible()")) === (await facts(page)).links);
		await shot(page, "3d-gauge-links-on.png", ".stage");
		await page.locator(".js-links").click();
		await setState(page, { selected: "PNF" });
		await page.waitForTimeout(300);
		check("Selecting a reservoir shows only its gauge links", (await debug3d(page, "c.linksVisible()")) === 1);
		await setState(page, { selected: null });

		const closeUps = [
			[ "SHA", "2014-09", "day", "3d-shasta-drought.png" ],
			[ "SHA", "2017-04", "day", "3d-shasta-wet-spilling.png" ],
			[ "SHA", "2017-04", "night", "3d-shasta-wet-night.png" ],
			[ "WSN", "2017-04", "day", "3d-wishon-apr2017-day.png" ],
			[ "WSN", "2017-04", "night", "3d-wishon-apr2017-night.png" ],
			[ "FOL", "2014-09", "day", "3d-folsom-drought.png" ],
			[ "FOL", "2014-09", "night", "3d-folsom-drought-night.png" ],
			[ "ORO", "2017-04", "day", "3d-oroville-apr2017.png" ],
			[ "ORO", "2017-04", "night", "3d-oroville-apr2017-night.png" ],
			[ "PNF", "2014-09", "day", "3d-pineflat-sep2014-day.png" ],
			[ "PNF", "2014-09", "night", "3d-pineflat-sep2014-night.png" ],
		];
		// The full close-up gallery is for eyes only (SHOTS=all); the moon check needs Pine Flat at night.
		for (const [ id, month, sky, file ] of closeUps.filter((u) => ALL_SHOTS || (u[0] === "PNF" && u[2] === "night"))) {
			await page.selectOption(".js-sky", sky);
			await setState(page, { dateIndex: await monthIndex(page, month), selected: id });
			await waitStill(page, 3000);
			await shot(page, file, ".stage");
			if (sky === "night" && id === "PNF") {
				// The moon's reflection path runs through the middle of the view: moon ahead, at the view's pitch.
				const mv = await debug3d(page, "(() => { const m = c.sc.scene && window.droughtViz.views['3d'].debug(); const f = c.sc.controls.target.clone().sub(c.sc.camera.position).normalize(); const d = c.moonDir(); return { cos: f.x * d.x + f.y * -d.y + f.z * d.z, y: d.y }; })()");
				check("Night: the moon sits ahead of the camera so lakes show its path", mv.cos > 0.95 && mv.y > 0.1, `alignment ${mv.cos.toFixed(3)}`);
			}
		}
		await page.selectOption(".js-sky", "day");

		// Same dams from behind (upstream), the side and low down, to catch floating or upright water.
		const orbit = async (daz, dpol) => page.evaluate(([a, b]) => {
			const c = window.droughtViz.views["3d"].debug();
			const h = window.__pose;
			const az = h.az + a;
			const pol = Math.min(1.42, h.polar + b);
			const d = h.dist * (b ? 0.7 : 1);
			const t = h.target;
			c.sc.controls.target.set(...t);
			c.sc.camera.position.set(t[0] + Math.sin(pol) * Math.sin(az) * d, t[1] + Math.cos(pol) * d, t[2] + Math.sin(pol) * Math.cos(az) * d);
			c.sc.controls.update();
		}, [ daz, dpol ]);
		for (const [ id, month, sky ] of (ALL_SHOTS ? [ [ "PNF", "2014-09", "night" ], [ "WSN", "2017-04", "day" ], [ "SHA", "2017-04", "night" ], [ "ORO", "2017-04", "day" ], [ "FOL", "2014-09", "night" ] ] : [])) {
			await page.selectOption(".js-sky", sky);
			await setState(page, { dateIndex: await monthIndex(page, month), selected: id });
			await waitStill(page, 1500);
			await page.evaluate(() => { window.__pose = window.droughtViz.views["3d"].debug().pose(); });
			for (const [ name, a, b ] of [ [ "behind", Math.PI, 0 ], [ "side", Math.PI / 2, 0 ], [ "low", 0.4, 0.38 ] ]) {
				await orbit(a, b);
				await page.waitForTimeout(1200);
				await shot(page, `3d-angle-${id.toLowerCase()}-${name}-${sky}.png`, ".stage");
			}
		}
		await page.selectOption(".js-sky", "day");
		await setState(page, { selected: null });

		await page.selectOption(".js-sky", "golden");
		await page.waitForTimeout(400);
		check("Time of day switches to golden hour", (await debug3d(page, "c.presetName")) === "Golden hour");
		await shot(page, "3d-folsom-golden.png", ".stage");
		await page.selectOption(".js-sky", "night");
		await setState(page, { selected: null });
		await page.locator("#reset-view").click();
		await waitStill(page);
		await shot(page, "3d-wide-night.png", ".stage");
		await page.selectOption(".js-sky", "day");

		await page.locator(".js-compare").click();
		await page.waitForTimeout(1500);
		check("Compare mode shows the split", await page.locator(".compare-split").isVisible());
		await waitStill(page);
		const cmp = await debug3d(page, "({ az: c.pose().az, ribbons: c.ribbonCompare() })");
		check("Compare from the overview turns the state across the screen, so both halves hold reservoirs", Math.abs(cmp.az + 1.02) < 0.05, `azimuth ${cmp.az.toFixed(2)}`);
		check("Compare: the left half draws its own month's river widths, then the main widths come back", cmp.ribbons.placed && cmp.ribbons.mainBound, JSON.stringify(cmp.ribbons));
		const halves = await page.evaluate(() => {
			const layers = [ ...document.querySelectorAll(".labels-3d") ];
			const dots = (l) => [ ...l.querySelectorAll(".lbl") ].filter((e) => e.style.display !== "none").map((e) => e.querySelector(".lbl-dot").style.background);
			return { layers: layers.length, left: dots(layers[1] ?? layers[0]), right: dots(layers[0]), stats: [ ...document.querySelectorAll(".compare-stat") ].map((p) => p.textContent) };
		});
		check("Compare: each half shows its own month's reservoir dots and a statewide summary", halves.layers === 2 && halves.left.length >= 6 && halves.right.length >= 4 && halves.stats.length === 2 && halves.stats[0] !== halves.stats[1] && halves.stats.every((t) => /full statewide/.test(t) && /Shasta/.test(t)), `${halves.left.length} dots left, ${halves.right.length} right; ${halves.stats.map((t) => t.split(" full")[0]).join(" vs ")}`);
		const nd = await debug3d(page, "c.northDeg()");
		check("A north arrow turns with the camera (north points left in the compare framing)", nd < -60 && nd > -120, `${nd} deg`);
		await shot(page, "3d-compare.png", ".stage");
		await page.locator(".js-compare").click();
		await waitStill(page);
		await page.locator("#view-3d canvas").focus();
		const kbMonth = (await stateOf(page)).dateIndex;
		await page.keyboard.press("ArrowRight");
		const kb1 = await debug3d(page, "c.keyboardPick()");
		await page.keyboard.press("ArrowDown");
		const kb2 = await debug3d(page, "c.keyboardPick()");
		const kbTip = await page.locator("#tooltip").innerText();
		await page.keyboard.press("Enter");
		await page.waitForTimeout(300);
		const kbState = await stateOf(page);
		const kbSel = kbState.selected;
		check("3D keyboard: arrows move between lakes (announced in the live tooltip), Enter flies to one, the month stays put", kb1 && kb2 && kb1 !== kb2 && kbSel === kb2 && kbTip.length > 0 && kbState.dateIndex === kbMonth, `${kb1} -> ${kb2}, selected ${kbSel}, month ${kbMonth} -> ${kbState.dateIndex}`);
		await page.keyboard.press("Escape");
		await waitStill(page);
		await page.evaluate(() => document.activeElement.blur());

		// Per-dam sound: level follows storage + release; spillway layer above ~90% full.
		await page.locator(".sound-toggle").click();
		await page.waitForTimeout(500);
		const damSound = async (month) => {
			await setState(page, { dateIndex: await monthIndex(page, month), selected: "SHA" });
			await waitStill(page, 2500);
			return page.evaluate(() => window.droughtViz.audio.debugLevels());
		};
		const dry = await damSound("2014-09");
		const wet = await damSound("2017-04");
		const voice = (d, id) => d.voices.find((v) => v.id === id) ?? { live: 0, crash: 0 };
		check("Shasta's dam voice is much louder in Apr 2017 than Sep 2014", voice(wet, "SHA").live > 1.8 * voice(dry, "SHA").live,
			`gain ${voice(dry, "SHA").live.toFixed(3)} -> ${voice(wet, "SHA").live.toFixed(3)}`);
		check("A small, low reservoir is far quieter than Shasta", wet.levels.BLB.level < 0.3 * wet.levels.SHA.level && dry.levels.BLB.level < 0.3 * dry.levels.SHA.level,
			`Black Butte ${dry.levels.BLB.level} vs Shasta ${dry.levels.SHA.level} (Sep 2014)`);
		check("Spillway layer only when over 90% full", voice(wet, "SHA").crash > 0.05 && voice(dry, "SHA").crash === 0 && wet.levels.SHA.spill > 0,
			`crash ${voice(dry, "SHA").crash} -> ${voice(wet, "SHA").crash.toFixed(3)}`);
		check("Detail card shows the dam's sound level", /spilling/.test(await page.locator(".detail-sound-val").innerText()));
		await page.locator(".detail-listen").click();
		await page.waitForTimeout(300);
		check("Listen solos the selected dam", (await page.evaluate(() => window.droughtViz.audio.solo)) === "SHA");
		await page.locator(".detail-listen").click();
		await page.locator(".sound-toggle").click();
		await setState(page, { selected: null });

		await page.locator(".js-replay").click();
		await page.waitForTimeout(3500);
		const rp = await stateOf(page);
		check("Drought replay runs the months", rp.dateIndex > 1, `month index ${rp.dateIndex}`);
		await shot(page, "3d-replay.png", ".stage");
		await page.locator(".js-replay").click();
		check("Replay stops on request", (await page.locator(".js-replay").getAttribute("aria-pressed")) === "false");
		allErrors.push(...errors);
		await ctx.close();

		}
		if (want("motion")) {
		// ---------- Reduced motion: replay cuts between stops ----------
		({ ctx, page, errors } = await openPage(browser, base, { query: "?mode=3d", reducedMotion: "reduce" }));
		await waitStill(page, 500);
		await page.locator(".js-replay").click();
		const poses = [];
		for (let k = 0; k < 40; k++) {
			poses.push(await debug3d(page, "(() => { const p = c.pose(); return [ p.dist, p.az, p.polar, ...p.target ].map((v) => v.toFixed(2)).join(','); })()"));
			await page.waitForTimeout(100);
		}
		const changes = poses.filter((p, k) => k > 0 && p !== poses[k - 1]).length;
		const rm = await stateOf(page);
		check("Reduced motion: replay cuts between stops instead of flying", changes <= 2 && rm.dateIndex > 3, `${changes} camera changes in 4 s, month index ${rm.dateIndex}`);
		await page.locator(".js-replay").click();
		{
			const tw = await levelFrames(page, "ORO", await monthIndex(page, "2017-04"), await monthIndex(page, "2014-09"));
			check("Reduced motion: no flow pulses", (await debug3d(page, "c.pulseCount()")) === 0);
			await setState(page, { dateIndex: await monthIndex(page, "2023-05") });
			await page.waitForTimeout(500);
			check("Reduced motion: no meltwater pulses", (await debug3d(page, "c.meltCount()")) === 0);
			await setState(page, { dateIndex: await monthIndex(page, "2017-02") });
			await page.waitForTimeout(500);
			check("Reduced motion: no event animations", (await debug3d(page, "c.eventFx()")).name === null);
			{
				await setState(page, { dateIndex: await monthIndex(page, "2017-09") });
				await page.waitForTimeout(400);
				await setState(page, { dateIndex: await monthIndex(page, "2015-09") });
				await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
				const f = await debug3d(page, "c.droughtFront()");
				const fl = await debug3d(page, "c.flares()");
				const fol = await page.evaluate(() => document.querySelector(".js-follow").disabled);
				check("Reduced motion: drought front changes at once, no dust, no flares, no camera follow", f.mix === 1 && f.dust === 0 && fl.active.length === 0 && fl.fired.length === 0 && fol, `mix ${f.mix}, dust ${f.dust}, flares ${fl.fired.length}, follow disabled ${fol}`);
			}
			check("Reduced motion: lake level changes at once, no tween", Math.abs(tw.seq[1] - tw.b) < 1e-3 && tw.a - tw.b > 0.5, `frames ${tw.seq.slice(0, 3).map((v) => v.toFixed(2)).join(" ")}, final ${tw.b.toFixed(2)}`);
		}
		allErrors.push(...errors);
		await ctx.close();

		// ---------- Wood view, cut file, projection, hand control, data melody ----------
		{
			const requests = [];
			({ ctx, page, errors } = await openPage(browser, base, { query: "?mode=wood&month=2014-09" }));
			page.on("request", (r) => requests.push(r.url()));
			await page.reload();
			await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 120000, polling: 500 });
			await page.waitForTimeout(600);
			const w = await page.evaluate(() => {
				const v = window.droughtViz.views.wood.debug();
				const m = window.droughtViz.data.months;
				return {
					mode: window.droughtViz.store.get().mode,
					visible: [ ...document.querySelectorAll(".view") ].filter((e) => !e.hidden).map((e) => e.id),
					layers: v.layers,
					pieces: v.pieces,
					wanted: [ "2012-09", "2013-09", "2014-09", "2015-09", "2016-09", "2017-09" ].filter((k) => m.includes(k)).length,
					dry14: v.dryShare(m.indexOf("2014-09")),
					dry17: v.dryShare(m.indexOf("2017-04")),
					deep14: v.dryShare(m.indexOf("2014-09"), 0.55),
					credit: Boolean(document.querySelector('.wood-credit a[href*="yoonchunghan.com"]')),
				};
			});
			check("?mode=wood opens the wood view, alone", w.mode === "wood" && w.visible.join() === "view-wood" && w.layers >= 4, `${w.layers} layers`);
			check("Wood: six pieces, every one a month in the data", w.pieces.length === 6 && w.wanted === 6, w.pieces.join(" "));
			check("Wood: Sep 2014 is mostly walnut, Apr 2017 almost none; dark walnut is part of it", w.dry14 > 0.5 && w.dry17 < 0.1 && w.deep14 > 0 && w.deep14 < w.dry14, `${(w.dry14 * 100).toFixed(0)}% vs ${(w.dry17 * 100).toFixed(0)}%, dark ${(w.deep14 * 100).toFixed(0)}%`);
			check("Wood: credits Yoon Chung Han with a link to her page", w.credit);
			check("Wood: loads no three.js and no hand tracking", !requests.some((u) => /three(\.min)?\.js|OrbitControls|mediapipe/.test(u)), requests.filter((u) => /three|mediapipe/.test(u)).join(" "));
			await page.locator(".wood-piece").nth(5).click();
			check("Wood: a piece jumps the timeline to its month", (await page.evaluate(() => window.droughtViz.data.months[window.droughtViz.store.get().dateIndex])) === "2017-09");
			const cut = await page.evaluate(() => {
				const i = window.droughtViz.data.months.indexOf("2014-09");
				const t = window.droughtViz.views.wood.cutFile(i);
				const d = new DOMParser().parseFromString(t, "image/svg+xml");
				const paths = [ ...d.querySelectorAll("g[id^=sheet], g[id^=inlay]") ].map((g) => g.querySelector("path"));
				return {
					ok: !d.querySelector("parsererror"),
					w: d.documentElement.getAttribute("width"),
					sheets: d.querySelectorAll("g[id^=sheet]").length,
					inlays: d.querySelectorAll("g[id^=inlay]").length,
					hairline: paths.every((p) => p.getAttribute("fill") === "none" && p.getAttribute("stroke") === "#ff0000"),
				};
			});
			check("Cut file: valid SVG in mm, one group per sheet, inlays, red hairline cuts", cut.ok && cut.w === "210mm" && cut.sheets >= 5 && cut.inlays === 2 && cut.hairline, JSON.stringify(cut));
			const [ dl ] = await Promise.all([ page.waitForEvent("download"), page.locator(".wood-cut").click() ]);
			check("Cut file downloads named by month", dl.suggestedFilename() === "california-drought-2017-09.svg", dl.suggestedFilename());
			// 3D print: generated on demand in the browser as a binary STL for any month on the timeline.
			await page.waitForFunction(() => !document.querySelector(".wood-print").hidden);
			const pr = await page.evaluate(() => {
				const v = window.droughtViz.views.wood, ms = window.droughtViz.data.months;
				const a = document.querySelector(".wood-print");
				return { label: a.textContent, mar15: v.printFor(ms.indexOf("2015-03"))?.month, first: v.printFor(0)?.month };
			});
			check("3D print button names the active month and supports any month", pr.label === "Download 3D print, Sep 2017 (STL)" && pr.mar15 === "2015-03" && pr.first === "2011-10", JSON.stringify(pr));
			const [ pdl ] = await Promise.all([ page.waitForEvent("download"), page.locator(".wood-print").click() ]);
			const stlPath = path.join(SHOTS, "_tmp-print.stl");
			await pdl.saveAs(stlPath);
			const stl = fs.readFileSync(stlPath);
			fs.rmSync(stlPath, { force: true });
			const tris = stl.readUInt32LE(80);
			check("3D print downloads as a binary STL named by month", pdl.suggestedFilename() === "california-reservoirs-2017-09.stl" && tris > 1000 && stl.length === 84 + tris * 50, `${pdl.suggestedFilename()}, ${tris} triangles`);
			await shot(page, "desktop-wood.png", "#map");

			// Projection mode
			await openMore(page);
			await page.locator("#projection").click();
			await page.keyboard.press("Shift+ArrowRight");
			await page.keyboard.press("+");
			await page.keyboard.press("PageDown");
			const pj = await page.evaluate(() => ({ on: window.droughtViz.projection.on, fit: window.droughtViz.projection.fit, cls: document.body.classList.contains("projecting"), month: window.droughtViz.data.months[window.droughtViz.store.get().dateIndex], dock: [ ...document.querySelectorAll(".map-dock button") ].filter((e) => e.offsetParent !== null && getComputedStyle(e).display !== "none").map((e) => e.id || e.className) }));
			check("Projection: map only, keys move and size it, PageDown steps the month", pj.on && pj.cls && pj.fit.x === 20 && pj.fit.s > 1 && pj.month === "2017-08" && pj.dock.join() === "projection", JSON.stringify(pj));
			await shot(page, "desktop-projection.png");
			await page.keyboard.press("0");
			await page.keyboard.press("Escape");
			check("Projection: Esc leaves", !(await page.evaluate(() => window.droughtViz.projection.on || document.body.classList.contains("projecting"))));

			// Hand control stays off until asked
			check("Hand control: off by default, no camera", (await page.locator("#hands").getAttribute("aria-pressed")) === "false" && !(await page.evaluate(() => window.droughtViz.hands.active)) && (await page.locator(".hands-panel").isHidden()));
			{
				const m = await page.evaluate(async () => {
					const h = await import("./js/hands.js");
					const n = window.droughtViz.data.months.length;
					return {
						left: h.monthFromHand(0, n), start: h.monthFromHand(0.15, n), mid: h.monthFromHand(0.5, n), end: h.monthFromHand(0.85, n), right: h.monthFromHand(1, n), n,
						pinch: h.isPinch({ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.51 }), open: h.isPinch({ x: 0.5, y: 0.3 }, { x: 0.4, y: 0.5 }),
					};
				});
				check("Hand control: left edge is the first month, right edge the last, middle the middle; pinch detected", m.left === 0 && m.start === 0 && m.end === m.n - 1 && m.right === m.n - 1 && Math.abs(m.mid - (m.n - 1) / 2) <= 1 && m.pinch && !m.open, JSON.stringify(m));
				// A start turned off while the camera is still being granted must release the camera.
				await page.evaluate(() => {
					window.__camStops = 0;
					navigator.mediaDevices.getUserMedia = () => new Promise((res) => {
						window.__grant = () => res({ getTracks: () => [ { stop: () => { window.__camStops += 1; } } ] });
					});
				});
				await openMore(page);
				await page.locator("#hands").click();
				await openMore(page);
				await page.locator("#hands").click();
				await page.evaluate(() => window.__grant());
				await page.waitForTimeout(200);
				const cam = await page.evaluate(() => ({ stops: window.__camStops, active: window.droughtViz.hands.active, hidden: document.querySelector(".hands-panel").hidden, pressed: document.querySelector("#hands").getAttribute("aria-pressed") }));
				check("Hand control: turned off before the camera answers, the camera is released, not left on", cam.stops === 1 && !cam.active && cam.hidden && cam.pressed === "false", JSON.stringify(cam));
			}

			// Keyboard: one tab stop for the wood reservoirs, arrows move between them, not the month
			{
				const before = await page.evaluate(() => window.droughtViz.store.get().dateIndex);
				await page.locator('.map-wood .wres[tabindex="0"]').focus();
				const first = await page.evaluate(() => document.activeElement.__data__?.id);
				await page.keyboard.press("ArrowDown");
				const after = await page.evaluate(() => ({ id: document.activeElement.__data__?.id, tabs: document.querySelectorAll('.map-wood .wres[tabindex="0"]').length, month: window.droughtViz.store.get().dateIndex, tip: !document.querySelector("#tooltip").hidden }));
				await page.keyboard.press("Enter");
				const sel = await page.evaluate(() => window.droughtViz.store.get().selected);
				check("Wood: arrow keys move between reservoirs (one tab stop), Enter selects, the month stays", first && after.id && after.id !== first && after.tabs === 1 && after.month === before && after.tip && sel === after.id, `${first} -> ${after.id}, selected ${sel}`);
				await page.evaluate(() => window.droughtViz.store.set({ selected: null }));
			}

			// Data melody
			await page.locator(".sound-toggle").click();
			await page.locator("#sound-melody").check();
			await page.evaluate(() => window.droughtViz.store.set({ dateIndex: window.droughtViz.data.months.indexOf("2014-09") }));
			await page.waitForTimeout(200);
			const mel = await page.evaluate(() => window.droughtViz.audio.debugState());
			check("Data melody: plays a note for the month when turned on", mel.melody && mel.lastFreq > 100 && mel.lastFreq < 600, `${mel.lastFreq.toFixed(1)} Hz`);
			await page.locator("#sound-melody").uncheck();
			await page.locator(".sound-toggle").click();

			// Back to 2D and 3D still work
			await page.locator('.mode-switch button[data-mode="2d"]').click();
			await page.waitForTimeout(400);
			check("Switching wood -> 2D shows only the 2D map", (await page.evaluate(() => [ ...document.querySelectorAll(".view") ].filter((e) => !e.hidden).map((e) => e.id).join())) === "view-2d");
			const ex = await page.evaluate(() => ({ section: Boolean(document.getElementById("exhibitions")), link: Boolean(document.querySelector('#exhibitions a[href*="yoonchunghan.com"]')), media: document.querySelectorAll("#exhibitions iframe, #exhibitions img, #exhibitions video").length }));
			check("Original installation section links to her page and copies none of her media", ex.section && ex.link && ex.media === 0);
			allErrors.push(...errors);
			await ctx.close();
		}

		}
		if (want("ux")) {
			await homeViewChecks(browser, base);
			await labelChecks(browser, base);
			await thenNowChecks(browser, base);
		}
		if (want("land")) {
			await waterFromChecks(browser, base);
			await landChecks(browser, base);
		}
		if (want("phone")) {
		// ---------- iPhone 12 ----------
		for (const scheme of [ "light", "dark" ]) {
			for (const mode of [ "2d", "3d" ]) {
				({ ctx, page, errors } = await openPage(browser, base, { phone: true, scheme, query: `?mode=${mode}` }));
				if (mode === "3d") await waitStill(page, 1500);
				else await page.waitForTimeout(400);
				check(`iPhone 12 ${mode} ${scheme}: no horizontal scroll`, await noHScroll(page));
				if (mode === "3d" && scheme === "light") {
					check("iPhone 12 defaults to low quality", (await page.locator(".js-quality").inputValue()) === "low");
					const gapsLow = await debug3d(page, "c.basins.basins.map((b) => c.damRiverGap(b.r.id)).filter(Boolean)");
					const offLow = gapsLow.filter((g) => g.gap > 0.1 || g.lateral > g.halfWidth);
					check("Every dam's river head is within 0.1 of where the dam shows above the ground (low quality)",
						gapsLow.length >= 30 && offLow.length === 0,
						`${gapsLow.length} dams; max ${Math.max(...gapsLow.map((g) => g.gap)).toFixed(3)}${offLow.length ? `; off: ${offLow.map((g) => `${g.id} ${g.gap}`).join(", ")}` : ""}`);
					const ripLow = await debug3d(page, "c.riparian()");
					check("Low quality keeps trees light", ripLow.bank <= 2200 && ripLow.forest <= 1600 && ripLow.shrub <= 1200 && ripLow.rock <= 400, `${ripLow.bank} bank + ${ripLow.forest} forest trees, ${ripLow.shrub} shrubs, ${ripLow.rock} boulders`);
					check("Bank trees are skipped at the overview", !(await debug3d(page, "c.sc.scene.getObjectByName('riparian').visible")));
					const wildLow = await debug3d(page, "c.wildlife().stats");
					check("Low quality draws no dam-side wildlife", wildLow.waterbirds === 0 && wildLow.deer === 0 && wildLow.cattle === 0 && wildLow.raptors === 0, JSON.stringify(wildLow));
					const phoneNamed = await page.evaluate(() => {
						const byName = new Map(window.droughtViz.data.reservoirs.map((r) => [ r.name.replace(/ \(.*\)$/, "").replace(/ (Dam|Reservoir)$/, ""), r ]));
						return [ ...document.querySelectorAll(".labels-3d .lbl") ].filter((e) => e.style.display !== "none" && !e.querySelector(".lbl-text").classList.contains("far")).map((e) => byName.get(e.querySelector(".lbl-name").textContent)).filter(Boolean).map((r) => ({ id: r.id, lat: r.lat }));
					});
					const overlaps = async () => {
						const boxes = await page.evaluate(() => [ ...document.querySelectorAll(".labels-3d .lbl-text:not(.far)") ].filter((t) => t.closest(".lbl").style.display !== "none").map((t) => t.getBoundingClientRect()).map((b) => [ b.left, b.top, b.right, b.bottom ]));
						return boxes.some((a, i) => boxes.some((b, j) => j > i && a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]));
					};
					let overlap = await overlaps();
					// Values change the text width: still no overlaps after a month change (labels re-measure).
					await setState(page, { dateIndex: await monthIndex(page, "2017-02") });
					await page.waitForTimeout(300);
					overlap = overlap || await overlaps();
					check("iPhone 12 overview names at least 6 reservoirs, southern ones too, none overlapping", phoneNamed.length >= 6 && phoneNamed.some((r) => r.lat < 35) && !overlap, `${phoneNamed.map((r) => r.id).join(", ")}${overlap ? "; names overlap" : ""}`);
					await page.locator(".js-compare").click();
					await waitStill(page);
					const pc = await page.evaluate(() => {
						const split = document.querySelector(".compare-split");
						const chips = [ ...split.querySelectorAll(".compare-tag") ].map((t) => t.getBoundingClientRect());
						const layers = [ ...document.querySelectorAll(".labels-3d") ];
						const vis = (l) => [ ...l.querySelectorAll(".lbl") ].filter((e) => e.style.display !== "none");
						const names = layers.flatMap((l) => vis(l).map((e) => e.querySelector(".lbl-text")).filter((t) => !t.classList.contains("far")).map((t) => t.getBoundingClientRect()));
						const under = names.some((b) => chips.some((c) => b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top));
						return { stacked: split.classList.contains("stacked"), top: vis(layers[1] ?? layers[0]).length, bottom: vis(layers[0]).length, under, az: window.droughtViz.views["3d"].debug().pose().az };
					});
					check("iPhone 12 compare splits top/bottom with north up, lakes in both halves, no name under a chip", pc.stacked && Math.abs(pc.az) < 0.05 && pc.top >= 6 && pc.bottom >= 4 && !pc.under, JSON.stringify(pc));
					await shot(page, "iphone12-3d-compare.png", ".viz-card");
					await page.locator(".js-compare").click();
					await waitStill(page);
					await page.locator("#view-3d").scrollIntoViewIfNeeded();
					const b2 = await page.locator("#view-3d").boundingBox();
					const [ x, y ] = await page.evaluate(() => window.droughtViz.views["3d"].screenPos("SHA"));
					await page.touchscreen.tap(b2.x + x, b2.y + y);
					await page.waitForTimeout(500);
					check("iPhone 12 3D tap opens the detail card", await page.locator(".detail-card").isVisible());
					await waitStill(page, 2000);
					await shot(page, "iphone12-3d-shasta.png", ".viz-card");
					await setState(page, { selected: null });
				}
				await page.evaluate(() => window.scrollTo(0, 0));
				await shot(page, `iphone12-${mode}-${scheme}.png`);
				allErrors.push(...errors);
				await ctx.close();
			}
		}

		}
		check("No preload warnings (each preload is used, with matching credentials)", preloadWarnings.length === 0, preloadWarnings.slice(0, 2).join(" | "));
		check("Zero console errors", allErrors.length === 0, allErrors.slice(0, 3).join(" | "));
	} finally {
		await browser.close();
		server.close();
	}

	const failed = results.filter((r) => !r.ok);
	console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${path.relative(ROOT, SHOTS)}/`);
	process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
