import { isEntry } from "@brianjenkins94/util/env";
import { load } from "../../util/phaser/Tilemap";
import { level1 } from "./levels/level1";
import { checkWin, collect, getCaught, hatch, haunt, redIsFaster, showScore, steerPlayer } from "./rules";

export const name = "level1";

// What ends the game goes first, so what it's judged by is on the screen. What's so of one ghost goes after what's so of all.
const systems = [
	checkWin,
	getCaught,
	steerPlayer,
	haunt,
	redIsFaster,
	hatch,
	collect,
	showScore
];

const looks = {
	"player": { "depth": 2 },
	"ghost": { "depth": 3 },
	"red ghost": { "depth": 3 },
	"coin": { "depth": 1 },
	"sign": { "depth": 4 }
};

export function preload(scene) {
	load(scene, "level1", level1, looks);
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
	const { play } = await import("../../util/phaser/headless");
	const { being, having, Tilemap } = await import("../../util/phaser/Tilemap");

	const FRAME = 1000 / 60;
	const names = { "@": "player", "&": "ghost", "%": "red ghost", "o": "coin", "n": "nest" };
	const tiles = {
		"floor": [],
		"wall": [being("blocks")],
		"player": [having("score", 0)],
		"ghost": [],
		"red ghost": [being("ghost")],
		"coin": [],
		"nest": []
	};

	// a place to play in, and what's been said there: `run` holds these keys for as many seconds
	async function begun(...rows: string[]) {
		const level = new Tilemap(rows[0].length, rows.length, 32, 32);
		const said = [];
		const gidOf = (tile: string) => Object.keys(tiles).indexOf(tile) + 1;
		const cells = (gid: (character: string) => number | undefined) => rows.map((row) => row.split("").map(gid));

		for (const [tile, properties] of Object.entries(tiles)) {
			level.addTileset(tile, tile + ".svg", properties);
		}

		level.addLayer("floor").fill(1);
		level.addLayer("wall").bitblt(0, 0, cells((character) => (character === "#"
			? gidOf("wall")
			: undefined)));
		level.addObjectLayer("objects").bitblt(0, 0, cells((character) => (character in names
			? gidOf(names[character])
			: undefined))).addText("sign", 0, 0);

		globalThis.alert = (words) => said.push(words);

		const { game, scene } = await play({
			"name": "place",
			"preload": (scene) => { load(scene, "place", level, looks); },
			"update": update
		});

		return {
			"said": said,
			"scene": scene,
			"run": function(seconds: number, ...keys: string[]) {
				const cursors = () => scene.input.keyboard.createCursorKeys();

				for (let frame = 0; frame < seconds * 60; frame += 1) {
					for (const key of keys) {
						cursors()[key].isDown = true;
					}

					game.headlessStep(0, FRAME);
				}

				for (const key of keys) {
					cursors()[key].isDown = false;
				}
			}
		};
	}

	const far = (one, other) => Math.hypot(one.x - other.x, one.y - other.y);

	// the player goes where the keys say, along a wall but not into it, and stops when they're let go
	{
		const { run, scene } = await begun("#########", "#@     o#", "#      o#", "#       #", "#########");
		const [player] = scene.query("player");

		run(1, "right", "up");
		assert.ok(player.x > 48 + 80 && Math.abs(player.y - 48) < 1, `${String(player.x)}, ${String(player.y)}`);

		run(1, "down", "left");
		assert.ok(Math.abs(player.x - 48) < 33 && Math.abs(player.y - 112) < 1, `${String(player.x)}, ${String(player.y)}`);

		const { x } = player;

		run(0.5);
		assert.ok(Math.abs(player.x - x) < 3);
	}

	// every ghost comes, walls or no walls, and the red one, which is one of them, comes faster than the rest
	{
		const { run, scene } = await begun("&  #            ", "               @", "%  #           o");
		const [player] = scene.query("player");
		const [red] = scene.query("red ghost");
		const other = scene.query("ghost").find((ghost) => ghost !== red);
		const [from, otherFrom] = [far(red, player), far(other, player)];

		run(3);
		assert.ok(far(other, player) < otherFrom - 80);
		assert.ok(from - far(red, player) > (otherFrom - far(other, player)) * 1.5);
	}

	// each coin is counted and gone, and the last ends it
	{
		const { run, said, scene } = await begun("@ o o  ", "       ");
		const [player] = scene.query("player");
		const [sign] = scene.query("sign");

		run(0.1);
		assert.equal(sign.text, "0");
		run(0.4, "right");
		assert.equal(scene.query("coin").length, 1);
		assert.equal(sign.text, "1");
		assert.deepEqual(said, []);
		run(0.5, "right");
		assert.equal(player.getData("score"), 2);
		assert.deepEqual(said, ["You got them all!"]);
	}

	// the nest hatches a ghost like the others, and one that catches the player starts it all again
	{
		const { run, said, scene } = await begun("n                  @", "                   o");

		run(7.9);
		assert.equal(scene.query("ghost").length, 0);
		run(0.2);
		assert.equal(scene.query("ghost").length, 1);
		run(16);
		assert.deepEqual(said, ["Caught!"]);
		assert.deepEqual([
			scene.query("player").length,
			scene.query("ghost").length,
			scene.query("coin").length
		], [1, 0, 1]);
	}

	process.exit();
}
