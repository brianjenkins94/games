import type Phaser from "phaser";
import type { Tilemap } from "./Tilemap";
import { isEntry } from "@brianjenkins94/util/env";

// Over everything on the ground, whose edges it covers, and under what's drawn over it all, at 1.
const DEPTH = 0.5;
// (how many tiles past the view it goes on, as a tile's edges are by its neighbours')
const PAST = 1;

// The corners of a tile that each darker neighbour darkens: 1 is the top right, 2 the top left, 4 the bottom right and 8 the bottom left.
// SOURCE: https://github.com/Wargus/stratagus/blob/master/src/map/fow.cpp
const NEIGHBOURS = [
	[-1, -1, 2],
	[0, -1, 3],
	[1, -1, 1],
	[-1, 0, 10],
	[1, 0, 5],
	[-1, 1, 8],
	[0, 1, 12],
	[1, 1, 4]
];
// Which of the pictures Warcraft 2's tilesets start with is for which corners. (none is for all four)
const PICTURES = [0, 11, 10, 2, 13, 6, 14, 3, 12, 15, 4, 1, 8, 9, 7, 0];

let made = 0;

// Darkens each tile of the view, by from 0 to 1, and rounds off where it's darker beside it with `edges`, a sheet of those pictures.
// The dark is a picture of a black pixel a tile, as big as the view and drawn over it, so a map of any size takes no more.
export function showFog(scene: Phaser.Scene, { height, tileheight, tilewidth, width }: Pick<Tilemap, "height" | "tileheight" | "tilewidth" | "width">, darknessAt: (column: number, row: number) => number, edges: string) {
	const camera = scene.cameras.main;
	const size = () => [
		Math.ceil(camera.width / tilewidth) + 1 + 2 * PAST,
		Math.ceil(camera.height / tileheight) + 1 + 2 * PAST
	];
	let [across, down] = size();
	let dark: number[] = [];
	const within = (at: number, size: number) => Math.min(Math.max(at, 0), size - 1);

	made += 1;

	const picture = scene.textures.createCanvas(`fog ${String(made)}`, across, down);
	const image = scene.add.image(0, 0, picture).setOrigin(0).setDisplaySize(across * tilewidth, down * tileheight).setDepth(DEPTH);
	const rims = scene.add.blitter(0, 0, edges).setDepth(DEPTH);

	// (a picture that's made bigger is a new one to draw on)
	function fit() {
		if (size().join(" ") !== [across, down].join(" ")) {
			[across, down] = size();
			dark = [];
			picture.setSize(across, down);
			picture.imageData = picture.context.getImageData(0, 0, across, down);
			picture.data = picture.imageData.data;
			image.setDisplaySize(across * tilewidth, down * tileheight);
		}
	}

	function drawEdges(column: number, row: number) {
		const at = row * across + column;
		const around = NEIGHBOURS.map(([dx, dy]) => dark[at + dy * across + dx]);
		const drawn = new Set([0]);

		// (the darkest first, as another the same shape under it wouldn't show)
		for (const darkness of [...new Set(around)].filter((each) => each > dark[at]).sort((one, other) => other - one)) {
			const corners = NEIGHBOURS.reduce((sum, [, , each], index) => (around[index] >= darkness
				? sum | each
				: sum), 0);

			if (!drawn.has(PICTURES[corners])) {
				drawn.add(PICTURES[corners]);
				rims.create(column * tilewidth, row * tileheight, PICTURES[corners]).setAlpha(darkness);
			}
		}
	}

	scene.events.on("postupdate", function() {
		fit();

		const left = Math.floor(camera.scrollX / tilewidth) - PAST;
		const top = Math.floor(camera.scrollY / tileheight) - PAST;
		// (past the edge of the map it's as it is at the edge)
		const now = Array.from({ "length": across * down }, (_, at) => darknessAt(within(left + at % across, width), within(top + Math.floor(at / across), height)));

		// (on a whole pixel of the screen's, as a blitter's pictures are drawn with a line of the next one's where it's between two)
		image.setPosition(Math.round(left * tilewidth - camera.scrollX) + camera.scrollX, Math.round(top * tileheight - camera.scrollY) + camera.scrollY);
		rims.setPosition(image.x, image.y);

		if (now.length === dark.length && now.every((each, at) => each === dark[at])) {
			return;
		}

		dark = now;

		for (const [at, darkness] of dark.entries()) {
			picture.data[at * 4 + 3] = Math.round(255 * darkness);
		}

		picture.putData(picture.imageData, 0, 0);
		picture.refresh();
		rims.clear();

		for (let row = PAST; row < down - PAST; row += 1) {
			for (let column = PAST; column < across - PAST; column += 1) {
				drawEdges(column, row);
			}
		}
	});

	return { "image": image, "rims": rims };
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
	let darknessAt = (column: number, row: number) => ((column * 7 + row * 3) % 5) / 5;

	const { game, scene } = await play({ "name": "foggy" });
	const camera = scene.cameras.main;
	let asked = 0;
	const edges = scene.textures.createCanvas("edges", 16 * TILE, TILE);

	for (let index = 0; index < 16; index += 1) {
		edges.add(index, 0, index * TILE, 0, TILE, TILE);
	}

	const { image, rims } = showFog(scene, map, function(column, row) {
		asked += 1;
		assert.ok(column >= 0 && row >= 0 && column < SIZE && row < SIZE, `${String(column)}, ${String(row)}`);

		return darknessAt(column, row);
	}, "edges");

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

	// what's dark is rounded off in what's lighter around it, by the pictures that are dark on its side
	const edgesOf = (darknesses: number[][]) => {
		darknessAt = (column, row) => darknesses[row]?.[column] ?? 0;
		camera.setScroll(0, 0);
		game.headlessStep(0, 16);

		return (rims.children.list as unknown as { "alpha": number; "frame": Phaser.Textures.Frame; "x": number; "y": number }[]).map((bob) => [(rims.x + bob.x) / TILE, (rims.y + bob.y) / TILE, Number(bob.frame.name), bob.alpha]);
	};

	assert.deepEqual(edgesOf([
		[],
		[],
		[0, 0, 0, 1]
	]), [
		[2, 1, 13, 1],
		[3, 1, 8, 1],
		[4, 1, 12, 1],
		[2, 2, 6, 1],
		[4, 2, 4, 1],
		[2, 3, 11, 1],
		[3, 3, 2, 1],
		[4, 3, 10, 1]
	]);

	// (what's never been seen, past what's only out of sight)
	assert.deepEqual(edgesOf([
		[1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
		[0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]
	]).filter(([column]) => column === 5), [
		[5, 1, 2, 1],
		[5, 2, 2, 0.5]
	]);

	process.exit();
}
