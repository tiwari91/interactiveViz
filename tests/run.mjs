// Runs the end-to-end checks in parts, side by side, and adds up the results.
//   node tests/run.mjs                 all parts, one at a time. Two 3D parts at once fight over the GPU and
//                                      run about ten times slower (measured 3 Dec 2026), so JOBS=1 is the default.
//   JOBS=2 node tests/run.mjs          two at a time: only useful on a machine with a GPU per browser
//   node tests/run.mjs 3d-a phone      only the named parts
// Every other variable (CHROME_BIN, SHOTS, ...) passes through to tests/check.mjs.
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Longest first, so the slow parts start at once and the short ones fill the gaps.
const ALL = [ "3d-b", "3d-a", "base", "phone", "2d", "motion" ];
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
const jobs = Math.max(1, Number(process.env.JOBS) || 1);
const start = Date.now();
const secs = (t) => ((Date.now() - t) / 1000).toFixed(0);

function runPart(part) {
	return new Promise((resolve) => {
		const t0 = Date.now();
		const child = spawn(process.execPath, [ path.join(HERE, "check.mjs") ], { env: { ...process.env, SECTION: part }, stdio: [ "ignore", "pipe", "pipe" ] });
		let out = "";
		child.stdout.on("data", (d) => { out += d; });
		child.stderr.on("data", (d) => { out += d; });
		child.on("close", (code) => {
			const lines = out.split("\n").filter((l) => /^(PASS|FAIL)\s/.test(l));
			const failed = lines.filter((l) => l.startsWith("FAIL"));
			// A crash before the summary counts as a failure even with no FAIL line.
			const crashed = code !== 0 && failed.length === 0;
			console.log(`[${part}] ${lines.length - failed.length}/${lines.length} passed in ${secs(t0)} s${crashed ? " (CRASHED)" : ""}`);
			for (const l of failed) console.log(`  [${part}] ${l}`);
			if (crashed) console.log(out.split("\n").slice(-15).map((l) => `  [${part}] ${l}`).join("\n"));
			resolve({ part, pass: lines.length - failed.length, total: lines.length, ok: code === 0, out });
		});
	});
}

const queue = [ ...parts ];
const results = [];
await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
	while (queue.length) results.push(await runPart(queue.shift()));
}));

const pass = results.reduce((n, r) => n + r.pass, 0);
const total = results.reduce((n, r) => n + r.total, 0);
const bad = results.filter((r) => !r.ok).map((r) => r.part);
console.log(`\n${pass}/${total} checks passed in ${secs(start)} s (${jobs} at a time).${bad.length ? ` Failed parts: ${bad.join(", ")}` : ""}`);
process.exit(bad.length ? 1 : 0);
