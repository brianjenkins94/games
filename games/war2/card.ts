import { healthOf, myTeam, progressOf, siteAt, stepsLeft } from "../../util/match";
import { named } from "../../util/match/history";
import { build, cancel, stop, train } from "../../util/phaser/things";
import { BUILDS, chooseUnits, chosenUnits, isBuilding, isTapOnGround, keyOf, kinds, LEFT, nameOf, RIGHT, sendUnits } from "./rules";

// Three rows of three, each in the same place whoever's chosen.
const SLOTS = 9;
const [MOVE, STOP, ATTACK, BUILD, CANCEL] = [0, 1, 2, 6, 8];

interface Choice { "icon": string; "key": string; "says": string; "choose": () => void }

// Which page of the card a player's on, and what the pointer is to do next: send whoever's chosen, to fight or not, or put a building there.
interface Doing { "page"?: "build"; "aim"?: "attack" | "move" | { "build": string } }

const doings = new WeakMap<object, Doing>();

const doingOf = (scene): Doing => doings.get(scene) ?? {};

function goTo(scene, doing: Doing) {
	doings.set(scene, doing);
	scene.input.setDefaultCursor(doing.aim === undefined
		? "default"
		: "crosshair");
}

export const isAiming = (scene) => doingOf(scene).aim !== undefined;

// One step at a time: from aiming to the page it was from, and from that to the first.
function goBack(scene) {
	const { aim, page } = doingOf(scene);

	goTo(scene, aim === undefined
		? {}
		: { "page": page });
}

export function siteUnderPointer(scene) {
	const { aim } = doingOf(scene);

	if (typeof aim !== "object") {
		return undefined;
	}

	const { x, y } = scene.input.activePointer;
	const place = scene.cameras.main.getWorldPoint(x, y);
	const site = siteAt(scene, aim.build, place.x, place.y);

	return site === undefined
		? undefined
		: { ...site, "kind": aim.build };
}

function cardOfBuilding(scene, building): Choice[] {
	const { part, queue } = progressOf(building);
	const isUp = part === 1;
	const card: Choice[] = isUp
		? (kinds[building.getData("kind")].trains ?? []).map((each) => ({
				"icon": each,
				"key": keyOf(scene, each),
				"says": `Train ${named(nameOf(scene, each))}`,
				"choose": () => { train(building, each); }
			}))
		: [];

	if (!isUp || queue.length > 0) {
		card[CANCEL] = {
			"icon": "cancel",
			"key": "Escape",
			"says": "Cancel",
			// (the last it was told to train)
			"choose": () => {
				cancel(building, isUp
					? queue.length - 1
					: undefined);
			}
		};
	}

	return card;
}

function cardOfUnit(scene, unit): Choice[] {
	const { page } = doingOf(scene);
	const builds = BUILDS[unit.getData("kind")] ?? [];
	const card: Choice[] = [];

	if (page === "build") {
		for (const each of builds) {
			card.push({
				"icon": each,
				"key": keyOf(scene, each),
				"says": `Build ${named(nameOf(scene, each))}`,
				"choose": () => {
					goTo(scene, {
						"page": page,
						"aim": { "build": each }
					});
				}
			});
		}

		card[CANCEL] = { "icon": "cancel", "key": "Escape", "says": "Cancel", "choose": () => { goBack(scene); } };

		return card;
	}

	card[MOVE] = { "icon": "move", "key": "M", "says": "Move", "choose": () => { goTo(scene, { "aim": "move" }); } };
	card[STOP] = {
		"icon": "stop",
		"key": "S",
		"says": "Stop",
		"choose": () => {
			goTo(scene, {});
			stop(chosenUnits(scene));
		}
	};

	card[ATTACK] = { "icon": "attack", "key": "A", "says": "Attack", "choose": () => { goTo(scene, { "aim": "attack" }); } };

	if (builds.length > 0) {
		card[BUILD] = { "icon": "build", "key": "B", "says": "Build", "choose": () => { goTo(scene, { "page": "build" }); } };
	}

	return card;
}

// What there is to do with the first of those chosen, each by a button or a key.
export function cardOf(scene): (Choice | undefined)[] {
	const [first] = chosenUnits(scene);

	if (first === undefined) {
		return [];
	}

	const card = isBuilding(first)
		? cardOfBuilding(scene, first)
		: cardOfUnit(scene, first);

	return Array.from({ "length": SLOTS }, (_, slot) => card[slot]);
}

export function pressKey(scene, key: string) {
	if (key === "Escape" && isAiming(scene)) {
		goBack(scene);
	} else {
		cardOf(scene).find((choice) => choice?.key.toLowerCase() === key.toLowerCase())?.choose();
	}
}

// What the one that's chosen is making, or is being made itself, with how far along the first of them is. Each is called off
// by choosing it.
export function madeBy(scene): { "icon": string; "says": string; "part": number; "choose": () => void }[] {
	const [first] = chosenUnits(scene);

	if (first === undefined || !isBuilding(first)) {
		return [];
	}

	const { made, part, queue } = progressOf(first);

	return (part < 1
		? [first.getData("kind")]
		: queue).map((each, index) => ({
		"icon": each,
		"says": `Call off the ${nameOf(scene, each)}`,
		"part": part < 1
			? part
			: index === 0
				? made
				: 0,
		"choose": () => {
			cancel(first, part < 1
				? undefined
				: index);
		}
	}));
}

export function whoIsChosen(scene): { "icon": string; "name": string; "count": number; "health"?: { "left": number; "most": number }; "steps": number; "team": string } | undefined {
	const chosen = chosenUnits(scene);
	const [first] = chosen;

	return first === undefined
		? undefined
		: {
				"icon": first.getData("kind"),
				"name": nameOf(scene, first.getData("kind")),
				"count": chosen.length,
				"health": healthOf(first),
				"steps": stepsLeft(first),
				"team": myTeam(scene)
			};
}

// What's being aimed goes where the left button is let go, and the right one only puts it away. (with shift there's another
// building to put somewhere)
function aimAt(scene, pointer) {
	const { aim, page } = doingOf(scene);

	if (pointer.button === RIGHT) {
		goBack(scene);
	} else if (typeof aim !== "object") {
		sendUnits(scene, pointer, aim === "attack");
		goBack(scene);
	} else {
		const { x, y } = scene.cameras.main.getWorldPoint(pointer.x, pointer.y);

		if (build(scene, aim.build, x, y) && !pointer.event?.shiftKey) {
			goTo(scene, { "page": page });
		}
	}
}

// The left button chooses units, by a drag or on one, and the right one sends them. A finger is only ever the left one,
// so where it taps the ground it sends them too.
export function followPointer(scene, pointer) {
	if (isAiming(scene)) {
		aimAt(scene, pointer);
	} else if (pointer.button === RIGHT || (pointer.wasTouch && isTapOnGround(scene, pointer))) {
		sendUnits(scene, pointer);
	} else if (pointer.button === LEFT) {
		chooseUnits(scene, pointer);
		goTo(scene, {});
	}
}
