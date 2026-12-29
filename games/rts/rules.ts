import Phaser from "phaser";
import { myTeam } from "../../util/match";
import { moveTo } from "../../util/phaser/things";

const SPEED = 120;
const APART = 56;
const TAP = 8;

// (a pixel at least: Phaser has a box of no size touch nothing)
function dragged(pointer) {
	return new Phaser.Geom.Rectangle(
		Math.min(pointer.downX, pointer.x),
		Math.min(pointer.downY, pointer.y),
		Math.max(1, Math.abs(pointer.x - pointer.downX)),
		Math.max(1, Math.abs(pointer.y - pointer.downY))
	);
}

function chooseUnits(scene, pointer) {
	const box = dragged(pointer);

	for (const unit of scene.query(myTeam(scene))) {
		unit.setData("chosen", Phaser.Geom.Intersects.RectangleToRectangle(unit.getBounds(), box));
	}
}

function sendUnits(scene, pointer) {
	const chosen = scene.query(myTeam(scene)).filter((unit) => unit.getData("chosen"));
	const across = Math.ceil(Math.sqrt(chosen.length));
	const down = Math.ceil(chosen.length / across);

	for (const [index, unit] of chosen.entries()) {
		const column = index % across - (across - 1) / 2;
		const row = Math.floor(index / across) - (down - 1) / 2;

		moveTo(unit, pointer.x + column * APART, pointer.y + row * APART, SPEED);
	}
}

// A drag chooses units, and so does a tap on one. A tap anywhere else sends those chosen there.
export function followPointer(scene, pointer) {
	const box = dragged(pointer);
	const tapped = scene.query(myTeam(scene)).some((unit) => unit.getBounds().contains(pointer.x, pointer.y));

	if (tapped || box.width > TAP || box.height > TAP) {
		chooseUnits(scene, pointer);
	} else {
		sendUnits(scene, pointer);
	}
}
