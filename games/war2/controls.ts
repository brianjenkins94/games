import { SPEEDS } from "../../util/match/simulation";

const NAMES = { "0.25": "¼×", "0.5": "½×" };

const speed = document.querySelector<HTMLSelectElement>("#speed");
const pause = document.querySelector<HTMLButtonElement>("#pause");
const step = document.querySelector<HTMLButtonElement>("#step");

export interface Played { "paused": boolean; "speed": number; "pause": (paused: boolean) => void; "setSpeed": (speed: number) => void; "step": () => void }

export function control(played: Played) {
	speed.append(...SPEEDS.map((each) => new Option(NAMES[each] ?? `${String(each)}×`, String(each))));
	speed.addEventListener("change", function() {
		played.setSpeed(Number(speed.value));
	});
	pause.addEventListener("click", function() {
		played.pause(!played.paused);
		showControls(played, true);
	});
	step.addEventListener("click", function() {
		played.step();
		showControls(played, true);
	});
}

export function showControls({ paused, "speed": at }: Pick<Played, "paused" | "speed">, canSet: boolean) {
	speed.value = String(at);
	pause.textContent = paused
		? "Go on"
		: "Pause";

	for (const each of [speed, pause, step]) {
		each.disabled = !canSet;
	}
}
