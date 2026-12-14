// Sound toggle in the header: muted by default, remembered once the user opts in.
const KEY = "cdi-sound";

const ICON_OFF = "<svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 9.5h3.5L12 5.5v13l-4.5-4H4z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M16 9.5l5 5M21 9.5l-5 5\"/></svg>";
const ICON_ON = "<svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M4 9.5h3.5L12 5.5v13l-4.5-4H4z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11\"/></svg>";

function load() {
	try {
		return JSON.parse(localStorage.getItem(KEY)) ?? {};
	} catch (e) {
		return {};
	}
}

function save(v) {
	try {
		localStorage.setItem(KEY, JSON.stringify(v));
	} catch (e) { /* storage unavailable */ }
}

export function initSoundControls(root, audio, onEnable) {
	const saved = load();
	if (typeof saved.volume === "number") audio.setVolume(saved.volume);
	root.innerHTML = `
		<button type="button" class="sound-toggle" aria-pressed="false" aria-label="Turn sound on">${ICON_OFF}</button>
		<button type="button" class="sound-opts" hidden aria-expanded="false" aria-label="Show sound settings" title="Sound settings"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5l3-3"/></svg></button>
		<div class="sound-pop" hidden>
			<div class="sound-pop-head">
				<label for="sound-volume">Volume</label>
				<button type="button" class="sound-pop-close" aria-label="Hide sound controls" title="Hide">×</button>
			</div>
			<input id="sound-volume" type="range" min="0" max="1" step="0.05" value="${audio.volume}">
			<label class="sound-melody"><input type="checkbox" id="sound-melody"> Data melody (wood notes)</label>
		</div>`;
	const btn = root.querySelector(".sound-toggle");
	const optsBtn = root.querySelector(".sound-opts");
	const pop = root.querySelector(".sound-pop");
	const closeBtn = root.querySelector(".sound-pop-close");
	const slider = root.querySelector("#sound-volume");
	const melody = root.querySelector("#sound-melody");
	let popOpen = false;
	melody.checked = Boolean(saved.melody);
	audio.setMelody(melody.checked);
	const store = () => save({ on: !audio.muted, volume: audio.volume, melody: audio.melody });

	function sync() {
		const on = !audio.muted;
		if (!on) popOpen = false;
		btn.innerHTML = on ? ICON_ON : ICON_OFF;
		btn.setAttribute("aria-pressed", String(on));
		btn.setAttribute("aria-label", on ? "Turn sound off" : "Turn sound on");
		optsBtn.hidden = !on;
		optsBtn.setAttribute("aria-expanded", String(on && popOpen));
		pop.hidden = !(on && popOpen);
	}

	async function turnOn(showPop = true) {
		await audio.enable();
		onEnable();
		popOpen = showPop;
		store();
		sync();
	}

	btn.addEventListener("click", async () => {
		if (audio.muted) await turnOn(true);
		else {
			audio.mute();
			popOpen = false;
			store();
			sync();
		}
	});
	optsBtn.addEventListener("click", () => {
		popOpen = !popOpen;
		sync();
	});
	closeBtn.addEventListener("click", () => {
		popOpen = false;
		sync();
	});
	// Clicking anywhere outside the sound control or pressing Escape hides the popover without muting.
	document.addEventListener("pointerdown", (e) => {
		if (popOpen && !root.contains(e.target)) {
			popOpen = false;
			sync();
		}
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape" && popOpen) {
			popOpen = false;
			sync();
		}
	});
	slider.addEventListener("input", () => {
		audio.setVolume(+slider.value);
		store();
	});
	melody.addEventListener("change", () => {
		audio.setMelody(melody.checked);
		store();
	});

	// Browsers block audio until a gesture: resume a remembered "on" at the first one (keep popover hidden).
	if (saved.on) {
		const first = () => {
			window.removeEventListener("pointerdown", first, true);
			window.removeEventListener("keydown", first, true);
			if (audio.muted) turnOn(false);
		};
		window.addEventListener("pointerdown", first, true);
		window.addEventListener("keydown", first, true);
	}
	document.addEventListener("visibilitychange", () => (document.hidden ? audio.suspend() : audio.resume()));
	sync();
	return { turnOn: () => (audio.muted ? turnOn(false) : Promise.resolve()), sync };
}
