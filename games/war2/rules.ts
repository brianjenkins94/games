import type { Kind } from "../../util/match/history";
import Phaser from "phaser";
import { myTeam, progressOf, seenAt, siteAt } from "../../util/match";
import { shapeOfBuilding } from "../../util/match/ground";
import { named } from "../../util/match/history";
import { octagon } from "../../util/match/shape";
import { build, cancel, moveTo, stop, thenMoveTo, train } from "../../util/phaser/things";

// How fast each goes, in pixels a second, how far it sees, in tiles, how much room it takes, in pixels, and how many seconds
// it takes to make. A building is so many tiles across.
export const kinds = {
	"footman": {
		"speed": 120,
		"sight": 4,
		"shape": octagon(64),
		"time": 3
	},
	"archer": {
		"speed": 120,
		"sight": 6,
		"shape": octagon(64),
		"time": 3.5
	},
	"knight": {
		"speed": 160,
		"sight": 5,
		"shape": octagon(64),
		"time": 4.5
	},
	"farm": {
		"speed": 0,
		"sight": 4,
		"size": 2,
		"shape": shapeOfBuilding(2),
		"time": 5
	},
	"barracks": {
		"speed": 0,
		"sight": 5,
		"size": 3,
		"shape": shapeOfBuilding(3),
		"time": 10,
		"trains": ["footman", "archer", "knight"]
	}
} satisfies Record<string, Kind>;

const KEYS = {
	"footman": "F",
	"archer": "A",
	"knight": "K",
	"farm": "F",
	"barracks": "B"
};

// The ground nobody on a player's side sees now, and what they never have, from 0 up to 1.
const DIM = 0.5;
const UNSEEN = 1;

const TAP = 8;
const [LEFT, RIGHT] = [0, 2];
// How near the edge the pointer moves the view from, and how fast it moves, in pixels a second.
const EDGE = 24;
const VIEW_SPEED = 1000;

// On the field, wherever the view is over it. (a pixel at least: Phaser has a box of no size touch nothing)
export function dragged(scene, pointer) {
	const camera = scene.cameras.main;
	const from = camera.getWorldPoint(pointer.downX, pointer.downY);
	const to = camera.getWorldPoint(pointer.x, pointer.y);

	return new Phaser.Geom.Rectangle(
		Math.min(from.x, to.x),
		Math.min(from.y, to.y),
		Math.max(1, Math.abs(to.x - from.x)),
		Math.max(1, Math.abs(to.y - from.y))
	);
}

export const isBuilding = (thing) => kinds[thing.getData("kind")].size !== undefined;

// Units, all that are in the box, or one building where there are none.
function chooseUnits(scene, pointer) {
	const box = dragged(scene, pointer);
	const mine = scene.query(myTeam(scene));
	const inBox = mine.filter((unit) => Phaser.Geom.Intersects.RectangleToRectangle(unit.getBounds(), box));
	const units = inBox.filter((unit) => !isBuilding(unit));
	const chosen = units.length > 0
		? units
		: inBox.slice(0, 1);

	for (const unit of mine) {
		unit.setData("chosen", chosen.includes(unit));
	}
}

const chosenUnits = (scene) => scene.query(myTeam(scene)).filter((unit) => unit.getData("chosen"));
const chosenBuilding = (scene) => chosenUnits(scene).find(isBuilding);

// With shift, they go there once they've been everywhere they were already told to go.
function sendUnits(scene, pointer) {
	const { x, y } = scene.cameras.main.getWorldPoint(pointer.x, pointer.y);

	if (pointer.event?.shiftKey) {
		thenMoveTo(chosenUnits(scene), x, y);
	} else {
		moveTo(chosenUnits(scene), x, y);
	}
}

export function stopUnits(scene) {
	stop(chosenUnits(scene));
}

// The kind of building the pointer has, to put somewhere.
const placing = new WeakMap<object, string>();

export function siteUnderPointer(scene) {
	const kind = placing.get(scene);
	const { x, y } = scene.input.activePointer;
	const place = scene.cameras.main.getWorldPoint(x, y);
	const site = kind === undefined
		? undefined
		: siteAt(scene, kind, place.x, place.y);

	return site === undefined
		? undefined
		: { ...site, "kind": kind };
}

// (with shift there's another to put somewhere)
function buildUnderPointer(scene, pointer) {
	const { x, y } = scene.cameras.main.getWorldPoint(pointer.x, pointer.y);

	if (build(scene, placing.get(scene), x, y) && !pointer.event?.shiftKey) {
		placing.delete(scene);
	}
}

interface Choice { "key"?: string; "says": string; "part"?: number; "choose": () => void }

const percent = (part: number) => Math.floor(100 * part);

// What there is to do with what's chosen, each by a button or a key.
export function choicesOf(scene): Choice[] {
	const kind = placing.get(scene);

	if (kind !== undefined) {
		return [
			{
				"key": "Escape",
				"says": `Don't build ${named(kind)}`,
				"choose": () => { placing.delete(scene); }
			}
		];
	}

	const building = chosenBuilding(scene);

	if (building === undefined) {
		return Object.keys(kinds).filter((each) => kinds[each].size !== undefined).map((each) => ({
			"key": KEYS[each],
			"says": `Build ${named(each)}`,
			"choose": () => { placing.set(scene, each); }
		}));
	}

	const { made, part, queue } = progressOf(building);

	if (part < 1) {
		return [
			{
				"key": "Escape",
				"says": `Call off the ${building.getData("kind")}`,
				"part": percent(part),
				"choose": () => { cancel(building); }
			}
		];
	}

	return [
		...(kinds[building.getData("kind")].trains ?? []).map((each) => ({
			"key": KEYS[each],
			"says": `Train ${named(each)}`,
			"choose": () => { train(building, each); }
		})),
		// (the last is by the key)
		...queue.map((each, index) => ({
			"key": index === queue.length - 1
				? "Escape"
				: undefined,
			"says": `Call off the ${each}`,
			"part": index === 0
				? percent(made)
				: undefined,
			"choose": () => { cancel(building, index); }
		}))
	];
}

export function pressKey(scene, key: string) {
	choicesOf(scene).find((choice) => choice.key?.toLowerCase() === key.toLowerCase())?.choose();
}

function isTapOnGround(scene, pointer) {
	const box = dragged(scene, pointer);
	const isOnUnit = scene.query(myTeam(scene)).some((unit) => unit.getBounds().contains(box.x, box.y));

	return !isOnUnit && box.width <= TAP && box.height <= TAP;
}

// The left button chooses units, by a drag or on one, and the right one sends them. A finger is only ever the left one,
// so where it taps the ground it sends them too.
// What's being built goes where the left one is let go.
export function followPointer(scene, pointer) {
	if (placing.has(scene)) {
		if (pointer.button === RIGHT) {
			placing.delete(scene);
		} else {
			buildUnderPointer(scene, pointer);
		}
	} else if (pointer.button === RIGHT || (pointer.wasTouch && isTapOnGround(scene, pointer))) {
		sendUnits(scene, pointer);
	} else if (pointer.button === LEFT) {
		chooseUnits(scene, pointer);
	}
}

export function darknessAt(scene, column: number, row: number) {
	const seen = seenAt(scene, column, row);

	return seen === "now"
		? 0
		: seen === "before"
			? DIM
			: UNSEEN;
}

export function lookAtUnits(scene) {
	const unit = scene.query(myTeam(scene)).find((each) => !isBuilding(each));

	scene.cameras.main.centerOn(unit.x, unit.y);
}

export function moveView(scene, delta) {
	const { down, left, right, up } = scene.input.keyboard.createCursorKeys();
	const { activePointer, isOver } = scene.input;
	const camera = scene.cameras.main;
	// (a finger isn't left resting at the edge, and a mouse that hasn't moved is said to be at 0, 0)
	const pushes = isOver && activePointer.moveTime > 0 && !activePointer.wasTouch;

	// What's being dragged around stays where it is.
	if (activePointer.isDown) {
		return;
	}

	if (left.isDown || (pushes && activePointer.x < EDGE)) {
		camera.scrollX -= VIEW_SPEED * delta / 1000;
	}

	if (right.isDown || (pushes && activePointer.x > camera.width - EDGE)) {
		camera.scrollX += VIEW_SPEED * delta / 1000;
	}

	if (up.isDown || (pushes && activePointer.y < EDGE)) {
		camera.scrollY -= VIEW_SPEED * delta / 1000;
	}

	if (down.isDown || (pushes && activePointer.y > camera.height - EDGE)) {
		camera.scrollY += VIEW_SPEED * delta / 1000;
	}
}
