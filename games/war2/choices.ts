import { choicesOf } from "./rules";

const row = document.querySelector<HTMLElement>("#choices");

let shown = "";

// (made again only as they change, so one that's being pressed stays)
export function showChoices(scene) {
	const choices = choicesOf(scene);
	const said = choices.map(({ key, says }) => `${String(key)} ${says}`).join("\n");

	if (said !== shown) {
		shown = said;
		row.replaceChildren(...choices.map(function(_, index) {
			const button = document.createElement("button");

			button.addEventListener("click", function() {
				choicesOf(scene)[index]?.choose();
				// (or the space bar would press it again)
				button.blur();
				showChoices(scene);
			});

			return button;
		}));
	}

	for (const [index, { key, part, says }] of choices.entries()) {
		row.children[index].textContent = `${says}${part === undefined
			? ""
			: ` ${String(part)}%`}${key === undefined
			? ""
			: ` (${key === "Escape"
				? "Esc"
				: key})`}`;
	}
}
