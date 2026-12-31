import { putAt } from "../../util/phaser/Tilemap";
import { everySeconds } from "../../util/phaser/time";
import { steer } from "../../util/phaser/steer";

export function steerPlayer(scene) {
	const [player] = scene.query("player");

	steer(player, 160);
	scene.physics.collide(player, scene.query("wall"));
}

export function haunt(scene) {
	const [player] = scene.query("player");

	for (const ghost of scene.query("ghost")) {
		scene.physics.moveToObject(ghost, player, 40);
	}
}

export function redIsFaster(scene) {
	const [player] = scene.query("player");

	for (const redGhost of scene.query("red ghost")) {
		scene.physics.moveToObject(redGhost, player, 70);
	}
}

export function hatch(scene) {
	const [nest] = scene.query("nest");

	if (everySeconds(scene, 8)) {
		putAt(nest, "ghost");
	}
}

export function getCaught(scene) {
	const [player] = scene.query("player");

	if (scene.physics.overlap(player, scene.query("ghost"))) {
		alert("Caught!");
		scene.scene.restart();
	}
}

export function collect(scene) {
	const [player] = scene.query("player");

	for (const coin of scene.query("coin")) {
		if (scene.physics.overlap(coin, scene.query("player"))) {
			coin.destroy();
			player.incData("score", 1);
		}
	}
}

export function showScore(scene) {
	const [sign] = scene.query("sign");
	const [player] = scene.query("player");

	sign.setText(player.getData("score"));
}

export function checkWin(scene) {
	if (scene.query("coin").length === 0) {
		alert("You got them all!");
		scene.scene.pause();
	}
}
