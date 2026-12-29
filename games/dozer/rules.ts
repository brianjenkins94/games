import Phaser from "phaser";
import { moveTo } from "../../util/phaser/things";

const { JustDown } = Phaser.Input.Keyboard;

function boulderAt(scene, x, y) {
	return scene.query("boulder").find((boulder) => boulder.x === x && boulder.y === y);
}

export function movePlayer(scene) {
	const { down, left, right, up } = scene.input.keyboard.createCursorKeys();
	const [player] = scene.query("player");
	const [floor] = scene.query("floor");
	let dx = 0;
	let dy = 0;

	if (JustDown(up)) {
		dy = -64;
	} else if (JustDown(right)) {
		dx = 64;
	} else if (JustDown(down)) {
		dy = 64;
	} else if (JustDown(left)) {
		dx = -64;
	} else {
		return;
	}

	const x = player.x + dx;
	const y = player.y + dy;

	if (!floor.hasTileAtWorldXY(x, y)) {
		return;
	}

	const boulder = boulderAt(scene, x, y);

	if (boulder !== undefined) {
		if (!floor.hasTileAtWorldXY(x + dx, y + dy)) {
			return;
		}

		if (boulderAt(scene, x + dx, y + dy) !== undefined) {
			return;
		}

		moveTo(boulder, x + dx, y + dy);
	}

	moveTo(player, x, y);
}

export function checkWin(scene) {
	for (const boulder of scene.query("boulder")) {
		if (!scene.physics.overlap(boulder, scene.query("target"))) {
			return;
		}
	}

	alert("You Win!");
	scene.scene.pause();
}
