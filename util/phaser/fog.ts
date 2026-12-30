import type Phaser from "phaser";
import type { Tilemap } from "./Tilemap";
import { isEntry } from "@brianjenkins94/util/env";

// Over the ground, which is below 0, and under everything on it.
const DEPTH = -0.5;
// (how many tiles past the view it goes on, as it's drawn from the middle of one tile to the middle of the next)
const PAST = 1;
// (Phaser's own name for it is only had by loading Phaser, which looks for a browser)
const LINEAR = 0;

let made = 0;

// Darkens each tile of the view, by from 0 to 1. It's a picture of a black pixel a tile, as big as the view and drawn over it,
// so its edges are soft and a map of any size takes no more.
export function showFog(scene: Phaser.Scene, { height, tileheight, tilewidth, width }: Pick<Tilemap, "height" | "tileheight" | "tilewidth" | "width">, darknessAt: (column: number, row: number) => number) {
	const camera = scene.cameras.main;
	const size = () => [
		Math.ceil(camera.width / tilewidth) + 1 + 2 * PAST,
		Math.ceil(camera.height / tileheight) + 1 + 2 * PAST
	];
	let [across, down] = size();
	const within = (at: number, size: number) => Math.min(Math.max(at, 0), size - 1);

	made += 1;

	const picture = scene.textures.createCanvas(`fog ${String(made)}`, across, down);
	const image = scene.add.image(0, 0, picture).setOrigin(0).setDisplaySize(across * tilewidth, down * tileheight).setDepth(DEPTH);

	// (a picture that's made bigger is a new one to draw on)
	function fit() {
		if (size().join(" ") !== [across, down].join(" ")) {
			[across, down] = size();
			picture.setSize(across, down);
			picture.imageData = picture.context.getImageData(0, 0, across, down);
			picture.data = picture.imageData.data;
			image.setDisplaySize(across * tilewidth, down * tileheight);
		}
	}

	scene.events.on("postupdate", function() {
		fit();

		const left = Math.floor(camera.scrollX / tilewidth) - PAST;
		const top = Math.floor(camera.scrollY / tileheight) - PAST;

		for (let row = 0; row < down; row += 1) {
			for (let column = 0; column < across; column += 1) {
				// (past the edge of the map it's as it is at the edge)
				picture.data[(row * across + column) * 4 + 3] = Math.round(255 * darknessAt(within(left + column, width), within(top + row, height)));
			}
		}

		picture.putData(picture.imageData, 0, 0);
		picture.refresh();
		// WORKAROUND: In a game of hard pixels (`pixelArt`) each refresh makes these hard too.
		picture.setFilter(LINEAR);
		image.setPosition(left * tilewidth, top * tileheight);
	});

	return image;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { play } = await import("./headless");

	const TILE = 64;
	const SIZE = 4096;
	const map = {
		"height": SIZE,
		"tileheight": TILE,
		"tilewidth": TILE,
		"width": SIZE
	};
	const darknessAt = (column: number, row: number) => ((column * 7 + row * 3) % 5) / 5;

	const { game, scene } = await play({ "name": "foggy" });
	const camera = scene.cameras.main;
	let asked = 0;
	const image = showFog(scene, map, function(column, row) {
		asked += 1;
		assert.ok(column >= 0 && row >= 0 && column < SIZE && row < SIZE, `${String(column)}, ${String(row)}`);

		return darknessAt(column, row);
	});

	// wherever the view is, every tile in it is as dark as it's said to be, and none outside it is asked about
	for (const [x, y] of [
		[0, 0],
		[900, 310],
		[SIZE * TILE - camera.width, SIZE * TILE - camera.height]
	]) {
		asked = 0;
		camera.setScroll(x, y);
		game.headlessStep(0, 16);

		const { data, height, width } = image.texture as Phaser.Textures.CanvasTexture;

		for (const [viewX, viewY] of [
			[x, y],
			[x + camera.width - 1, y],
			[x, y + camera.height - 1],
			[x + camera.width - 1, y + camera.height - 1]
		]) {
			const [column, row] = [Math.floor((viewX - image.x) / TILE), Math.floor((viewY - image.y) / TILE)];

			// (with another past it, to be drawn on the way to)
			assert.ok(column > 0 && row > 0 && column < width - 1 && row < height - 1);
			assert.equal(data[(row * width + column) * 4 + 3], Math.round(255 * darknessAt(Math.floor(viewX / TILE), Math.floor(viewY / TILE))));
		}

		assert.ok(asked <= (camera.width / TILE + 4) * (camera.height / TILE + 4), `${String(asked)} tiles`);
	}

	process.exit();
}
