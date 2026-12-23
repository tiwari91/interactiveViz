// Runs the end-to-end checks fast with GPU-aware scheduling, one shared HTTP server, and one shared Chrome:
//   - Heavy 3D parts (3d-b, 3d-a, ux, land) run one at a time on a dedicated GPU lane so they never fight over the GPU.
//   - Lighter parts (base, phone, 2d, motion) run in parallel alongside the GPU lane (default 2 light workers).
//   - JOBS=1 runs everything strictly one at a time; SHARED=0 gives each part its own Chrome and HTTP server.
//   - node tests/run.mjs 3d-a phone      runs only the named parts.
import { spawn } from "child_process";
import { createRequire } from "module";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? process.env.PW_REQUIRE ?? "/Users/shankartiwar/Cayuse/s2s-web-client/package.json");
const { chromium } = require("playwright");

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".csv": "text/csv", ".svg": "image/svg+xml", ".png": "image/png", ".bin": "application/octet-stream", ".glb": "model/gltf-binary" };
const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME_EXEC = process.env.CHROME_BIN || (process.platform === "darwin" && fs.existsSync(MAC_CHROME) ? MAC_CHROME : undefined);
const CHROME_ARGS = [ ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(/\s+/) : process.platform === "darwin" ? [ "--use-gl=angle", "--use-angle=metal" ] : [ "--use-angle=swiftshader", "--enable-unsafe-swiftshader" ]), "--ignore-gpu-blocklist", "--autoplay-policy=user-gesture-required" ];

const ALL = [ "3d-b", "3d-a", "base", "phone", "2d", "motion", "ux", "land" ];
const GPU_PARTS = new Set([ "3d-b", "3d-a", "ux", "land" ]);
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
const serial = Number(process.env.JOBS) === 1;
const lightWorkers = serial ? 1 : Math.max(1, Number(process.env.LIGHT_JOBS) || 2);
const useShared = process.env.SHARED !== "0";
const start = Date.now();
const secs = (t) => ((Date.now() - t) / 1000).toFixed(0);

function startServer() {
	const srv = http.createServer((req, res) => {
		const url = new URL(req.url, "http://x");
		let file = path.join(ROOT, decodeURIComponent(url.pathname));
		if (!file.startsWith(ROOT)) return res.writeHead(403).end();
		if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
		if (!fs.existsSync(file)) return res.writeHead(404).end("not found");
		res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
		fs.createReadStream(file).pipe(res);
	});
	return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv)));
}

const server = useShared ? await startServer() : null;
const sharedUrl = server ? `http://127.0.0.1:${server.address().port}` : null;
const browserServer = useShared ? await chromium.launchServer({ executablePath: CHROME_EXEC, args: CHROME_ARGS }) : null;

function runPart(part) {
	return new Promise((resolve) => {
		const t0 = Date.now();
		const env = {
			...process.env,
			SECTION: part,
			...(sharedUrl ? { SHARED_URL: sharedUrl } : {}),
			...(browserServer ? { BROWSER_WS: browserServer.wsEndpoint() } : {}),
		};
		const child = spawn(process.execPath, [ path.join(HERE, "check.mjs") ], { env, stdio: [ "ignore", "pipe", "pipe" ] });
		let out = "";
		child.stdout.on("data", (d) => { out += d; });
		child.stderr.on("data", (d) => { out += d; });
		child.on("close", (code) => {
			const lines = out.split("\n").filter((l) => /^(PASS|FAIL)\s/.test(l));
			const failed = lines.filter((l) => l.startsWith("FAIL"));
			const crashed = code !== 0 && failed.length === 0;
			console.log(`[${part}] ${lines.length - failed.length}/${lines.length} passed in ${secs(t0)} s${crashed ? " (CRASHED)" : ""}`);
			for (const l of failed) console.log(`  [${part}] ${l}`);
			if (crashed) console.log(out.split("\n").slice(-15).map((l) => `  [${part}] ${l}`).join("\n"));
			resolve({ part, pass: lines.length - failed.length, total: lines.length, ok: code === 0, out });
		});
	});
}

const results = [];
if (serial) {
	for (const p of parts) results.push(await runPart(p));
} else {
	const gpuQueue = parts.filter((p) => GPU_PARTS.has(p));
	const lightQueue = parts.filter((p) => !GPU_PARTS.has(p));
	const drain = async (q) => { while (q.length) results.push(await runPart(q.shift())); };
	await Promise.all([
		...(gpuQueue.length ? [ drain(gpuQueue) ] : []),
		...Array.from({ length: Math.min(lightWorkers, lightQueue.length) }, () => drain(lightQueue)),
	]);
}

if (browserServer) await browserServer.close();
if (server) server.close();

const pass = results.reduce((n, r) => n + r.pass, 0);
const total = results.reduce((n, r) => n + r.total, 0);
const bad = results.filter((r) => !r.ok).map((r) => r.part);
console.log(`\n${pass}/${total} checks passed in ${secs(start)} s (${serial ? "serial" : `1 GPU + ${lightWorkers} light lanes`}).${bad.length ? ` Failed parts: ${bad.join(", ")}` : ""}`);
process.exit(bad.length ? 1 : 0);
