import { arrowPressed, hasRoom, nextTo } from "../../util/phaser/grid";
import { moveTo } from "../../util/phaser/things";

export function movePlayer(scene) {
	const arrow = arrowPressed(scene);

	if (arrow !== undefined) {
		const [player] = scene.query("player");
		const pushed = nextTo(player, arrow, "pushable");

		if (pushed !== undefined) {
			if (hasRoom(pushed, arrow)) {
				moveTo(pushed, pushed.x + arrow.x, pushed.y + arrow.y);
			}
		}

		if (hasRoom(player, arrow)) {
			moveTo(player, player.x + arrow.x, player.y + arrow.y);
		}
	}
}

export function checkWin(scene) {
	if (scene.query("boulder").every((boulder) => scene.physics.overlap(boulder, scene.query("target")))) {
		alert("You Win!");
		scene.scene.pause();
	}
}
