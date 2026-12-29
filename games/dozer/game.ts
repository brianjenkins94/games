import { isEntry } from "@brianjenkins94/util/env";
import { carryOutOrders } from "../../util/phaser/things";
import { load } from "../../util/phaser/Tilemap";
import { level1 } from "./levels/level1";
import { checkWin, movePlayer } from "./rules";

export const name = "level1";

// Physics knows where things are as a frame starts, so what asks it goes first.
const systems = [
	checkWin,
	movePlayer,
	carryOutOrders
];

export function preload(scene) {
	load(scene, "level1", level1, {
		"player": { "depth": 2 },
		"boulder": { "depth": 1 },
		"target": { "depth": 0 }
	});
}

export function create(scene) {
	const [floor] = scene.query("floor");

	scene.scale.setGameSize(floor.width, floor.height);
}

export function update(scene) {
	for (const system of systems) {
		system(scene);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { "default": Phaser } = await import("phaser");
	const { createScene } = await import("../../util/phaser/scene");
	const { Tilemap } = await import("../../util/phaser/Tilemap");

	const names = { "@": "player", "$": "boulder", ".": "target" };

	// a corridor: where its player and its boulders are once each key is pressed, and what was said
	async function played(corridor: string, keys: string[]) {
		const level = new Tilemap(corridor.length, 1, 64, 64);
		const said = [];

		for (const tile of ["ground", ...Object.values(names)]) {
			level.addTileset(tile, tile + ".svg");
		}

		level.addLayer("floor").bitblt(0, 0, [corridor.split("").map((character) => (character === "#" ? undefined : 1))]);
		level.addObjectLayer("objects").bitblt(0, 0, [corridor.split("").map(function(character) {
			const index = Object.keys(names).indexOf(character);

			return index === -1
				? undefined
				: index + 2;
		})]);

		globalThis.alert = (words) => said.push(words);

		const { game, scene } = await new Promise<any>(function(resolve) {
			const game = new Phaser.Game({
				"type": Phaser.HEADLESS,
				"audio": { "noAudio": true },
				"banner": false,
				"loader": { "imageLoadType": "HTMLImageElement" },
				"physics": { "default": "arcade" },
				"scene": createScene({
					"name": "corridor",
					"preload": (scene) => load(scene, "corridor", level),
					"create": (scene) => resolve({ "game": game, "scene": scene }),
					"update": update
				})
			});

			setTimeout(function step() {
				if (!game.scene.isActive("corridor")) {
					game.headlessStep(0, 16);
					setTimeout(step);
				}
			});
		});

		for (const key of keys) {
			scene.input.keyboard.createCursorKeys()[key].onDown({ "timeStamp": 0 });
			game.headlessStep(0, 16);
			scene.input.keyboard.createCursorKeys()[key].onUp({ "timeStamp": 0 });
			game.headlessStep(0, 16);
		}

		return {
			"places": [...scene.query("player"), ...scene.query("boulder")].map((thing) => (thing.x - 32) / 64),
			"said": said
		};
	}

	// a boulder is pushed, and never pulled back
	assert.deepEqual((await played("#@$  .#", ["right", "right", "left"])).places, [2, 4]);

	// a wall stops the player, and a boulder, and two boulders are too heavy
	assert.deepEqual((await played("#@$ .#", ["left"])).places, [1, 2]);
	assert.deepEqual((await played("#@$#.", ["right"])).places, [1, 2]);
	assert.deepEqual((await played("#@$$ .#", ["right"])).places, [1, 2, 3]);

	// won once every boulder is on a target, and not before, and then nothing moves
	assert.deepEqual((await played("#@$ .$.#", ["right"])).said, []);
	assert.deepEqual(await played("#@$ . #", ["right", "right", "right"]), { "places": [3, 4], "said": ["You Win!"] });

	process.exit();
}
