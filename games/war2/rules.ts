import Phaser from "phaser";
import { myTeam, seenAt } from "../../util/match";
import { octagon } from "../../util/match/shape";
import { moveTo } from "../../util/phaser/things";

// How fast each goes, in pixels a second, how far it sees, in tiles, and how much room it takes, in pixels.
export const kinds = {
	"footman": {
		"speed": 120,
		"sight": 4,
		"shape": octagon(64)
	},
	"archer": {
		"speed": 120,
		"sight": 6,
		"shape": octagon(64)
	},
	"knight": {
		"speed": 160,
		"sight": 5,
		"shape": octagon(64)
	}
};

// The ground nobody on a player's side sees now, and what they never have, from 0 up to 1.
const DIM = 0.5;
const UNSEEN = 1;

const TAP = 8;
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

function chooseUnits(scene, pointer) {
	const box = dragged(scene, pointer);

	for (const unit of scene.query(myTeam(scene))) {
		unit.setData("chosen", Phaser.Geom.Intersects.RectangleToRectangle(unit.getBounds(), box));
	}
}

function sendUnits(scene, pointer) {
	const chosen = scene.query(myTeam(scene)).filter((unit) => unit.getData("chosen"));
	const { x, y } = scene.cameras.main.getWorldPoint(pointer.x, pointer.y);

	moveTo(chosen, x, y);
}

// A drag chooses units, and so does a tap on one. A tap anywhere else sends those chosen there.
export function followPointer(scene, pointer) {
	const box = dragged(scene, pointer);
	const tapped = scene.query(myTeam(scene)).some((unit) => unit.getBounds().contains(box.x, box.y));

	if (tapped || box.width > TAP || box.height > TAP) {
		chooseUnits(scene, pointer);
	} else {
		sendUnits(scene, pointer);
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
	const [unit] = scene.query(myTeam(scene));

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
