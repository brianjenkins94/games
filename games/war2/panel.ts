import { cardOf, madeBy, whoIsChosen } from "./card";
import { drawIcon, ICON } from "./looks";

const making = document.querySelector<HTMLElement>("#making");
const portrait = document.querySelector<HTMLElement>("#portrait");
const card = document.querySelector<HTMLElement>("#card");

const shown = new Map<HTMLElement, string>();

// (made again only as it changes, so a button that's being pressed stays)
function fill(element: HTMLElement, says: unknown, make: () => (Node | string)[]) {
	const said = JSON.stringify(says);

	if (shown.get(element) !== said) {
		shown.set(element, said);
		element.replaceChildren(...make());
	}
}

function iconOf(scene, team: string, icon: string) {
	const canvas = document.createElement("canvas");

	Object.assign(canvas, ICON);
	drawIcon(canvas, scene, team, icon);

	return canvas;
}

function buttonOf(scene, team: string, { icon, key, says }: { "icon": string; "key"?: string; "says": string }, choose: () => void) {
	const button = document.createElement("button");

	button.append(iconOf(scene, team, icon));
	button.ariaLabel = says;
	button.title = key === undefined
		? says
		: `${says} (${key === "Escape"
			? "Esc"
			: key})`;

	if (key?.length === 1) {
		const letter = document.createElement("kbd");

		letter.textContent = key;
		button.append(letter);
	}

	button.addEventListener("click", function() {
		choose();
		// (or the space bar would press it again)
		button.blur();
		showPanel(scene);
	});

	return button;
}

export function showPanel(scene) {
	const chosen = whoIsChosen(scene);
	const team = chosen?.team;
	const choices = cardOf(scene);
	const made = madeBy(scene);

	fill(portrait, chosen === undefined
		? []
		: [team, chosen.icon, chosen.count, chosen.health], () => (chosen === undefined
		? []
		: [
				iconOf(scene, team, chosen.icon),
				chosen.count === 1
					? `${chosen.name} ${String(chosen.health.left)} / ${String(chosen.health.most)}`
					: `${chosen.name} ×${String(chosen.count)}`
			]));

	fill(card, choices.map((choice) => choice?.says), () => choices.map((choice, slot) => (choice === undefined
		? document.createElement("span")
		: buttonOf(scene, team, choice, () => cardOf(scene)[slot]?.choose()))));

	const steps = chosen?.steps ?? 0;

	fill(making, [steps, ...made.map(({ says }) => says)], () => (steps > 0
		? [`Queued: ${String(steps)} step${steps === 1
			? ""
			: "s"}`]
		: made.map(function(each, index) {
				const button = buttonOf(scene, team, each, () => { madeBy(scene)[index]?.choose(); });

				button.append(document.createElement("progress"));

				return button;
			})));

	for (const [index, bar] of making.querySelectorAll("progress").entries()) {
		bar.value = made[index].part;
	}
}
