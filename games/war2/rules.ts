import type { Kind } from "../../util/match/history";
import type { Level } from "./levels";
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
		"speed": 60,
		"sight": 4,
		"shape": octagon(32),
		"time": 3
	},
	"archer": {
		"speed": 60,
		"sight": 6,
		"shape": octagon(32),
		"time": 3.5
	},
	"knight": {
		"speed": 80,
		"sight": 5,
		"shape": octagon(32),
		"time": 4.5
	},
	"peasant": {
		"speed": 60,
		"sight": 4,
		"shape": octagon(32),
		"time": 2.25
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
	},
	"hall": {
		"speed": 0,
		"sight": 5,
		"size": 4,
		"shape": shapeOfBuilding(4),
		"time": 12.75,
		"trains": ["peasant"]
	}
} satisfies Record<string, Kind>;

// What each people calls its own, where that isn't its kind.
const NAMES = {
	"blue": { "hall": "town hall" },
	"red": {
		"footman": "grunt",
		"archer": "axethrower",
		"knight": "ogre",
		"peasant": "peon",
		"farm": "pig farm",
		"hall": "great hall"
	}
};

const nameOf = (scene, kind: string): string => NAMES[myTeam(scene)]?.[kind] ?? kind;
const keyOf = (scene, kind: string) => nameOf(scene, kind)[0].toUpperCase();

// The ground nobody on a player's side sees now, and what they never have, from 0 up to 1.
const DIM = 0x7F / 255;
const UNSEEN = 1;

const TILE = 32;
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

const HALL = kinds.hall.size;
const FIRST = [
	"footman",
	"footman",
	"archer",
	"knight",
	"peasant",
	"peasant"
];

// A match opens with a finished hall where a team starts, two workers, and a few to fight, each on the nearest open tile below
// it, with room to go between them.
export function thingsAtStart({ tilemap }: Pick<Level, "tilemap">, [column, row]: [number, number]): { "kind": string; "x": number; "y": number }[] {
	const { height, width } = tilemap;
	const [left, top] = [
		[column, width],
		[row, height]
	].map(([at, most]) => Math.min(Math.max(at - HALL / 2, 0), most - HALL));
	const [middle, below] = [left + HALL / 2, top + HALL + 1];
	const near = Array.from({ "length": 16 * 16 }, (_, index) => [middle - 8 + index % 16, below - 8 + Math.floor(index / 16)]).filter(([x, y]) => (x + y) % 2 === 0
		&& x >= 0 && y >= 0 && x < width && y < height
		&& (x < left || y < top || x >= left + HALL || y >= top + HALL)
		&& !tilemap.blocks(x, y)).sort((one, other) => Math.hypot(one[0] - middle, one[1] - below) - Math.hypot(other[0] - middle, other[1] - below));

	return [
		...FIRST.map((kind, index) => ({ "kind": kind, "x": (near[index][0] + 0.5) * TILE, "y": (near[index][1] + 0.5) * TILE })),
		{ "kind": "hall", "x": middle * TILE, "y": (top + HALL / 2) * TILE }
	];
}

export const isBuilding = (thing) => kinds[thing.getData("kind")].size !== undefined;

// The ground it takes up, however big its picture is.
export function roomOf(thing) {
	const wide = (kinds[thing.getData("kind")].size ?? 1) * TILE;

	return new Phaser.Geom.Rectangle(thing.x - wide / 2, thing.y - wide / 2, wide, wide);
}

// Units, all that are in the box, or one building where there are none.
function chooseUnits(scene, pointer) {
	const box = dragged(scene, pointer);
	const mine = scene.query(myTeam(scene));
	const inBox = mine.filter((unit) => Phaser.Geom.Intersects.RectangleToRectangle(roomOf(unit), box));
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
				"says": `Don't build ${named(nameOf(scene, kind))}`,
				"choose": () => { placing.delete(scene); }
			}
		];
	}

	const building = chosenBuilding(scene);

	if (building === undefined) {
		return Object.keys(kinds).filter((each) => kinds[each].size !== undefined).map((each) => ({
			"key": keyOf(scene, each),
			"says": `Build ${named(nameOf(scene, each))}`,
			"choose": () => { placing.set(scene, each); }
		}));
	}

	const { made, part, queue } = progressOf(building);

	if (part < 1) {
		return [
			{
				"key": "Escape",
				"says": `Call off the ${nameOf(scene, building.getData("kind"))}`,
				"part": percent(part),
				"choose": () => { cancel(building); }
			}
		];
	}

	return [
		...(kinds[building.getData("kind")].trains ?? []).map((each) => ({
			"key": keyOf(scene, each),
			"says": `Train ${named(nameOf(scene, each))}`,
			"choose": () => { train(building, each); }
		})),
		// (the last is by the key)
		...queue.map((each, index) => ({
			"key": index === queue.length - 1
				? "Escape"
				: undefined,
			"says": `Call off the ${nameOf(scene, each)}`,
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
	const isOnUnit = scene.query(myTeam(scene)).some((unit) => roomOf(unit).contains(box.x, box.y));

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
