import type Phaser from "phaser";
import type { Tilemap } from "./Tilemap";
import { isEntry } from "@brianjenkins94/util/env";

// Tiles to a side, as Tiled has them in a map with no edges.
export const PIECE = 16;
// How many pieces past the view are ready before it gets there.
const PAST = 1;

// A layer of ground for a map of any size. Each piece is made when it's first asked for, so ground nobody has reached
// takes nothing.
export class Pieces {
	name: string;
	type = "pieces";
	// (Phaser copies a map deeply, and never sees a private field)
	readonly #gidAt: (column: number, row: number) => number;
	readonly #made = new Map<string, Uint16Array>();
	readonly #tilemap: Pick<Tilemap, "height" | "width">;

	constructor(name: string, tilemap: Pick<Tilemap, "height" | "width">, gidAt: (column: number, row: number) => number) {
		this.name = name;
		this.#gidAt = gidAt;
		this.#tilemap = tilemap;
	}

	gidAt(column: number, row: number): number {
		return this.piece(Math.floor(column / PIECE), Math.floor(row / PIECE))[row % PIECE * PIECE + column % PIECE];
	}

	piece(across: number, down: number): Uint16Array {
		const key = `${String(across)} ${String(down)}`;

		if (!this.#made.has(key)) {
			const { height, width } = this.#tilemap;

			this.#made.set(key, Uint16Array.from({ "length": PIECE * PIECE }, (_, index) => {
				const column = across * PIECE + index % PIECE;
				const row = down * PIECE + Math.floor(index / PIECE);

				return column < width && row < height
					? this.#gidAt(column, row)
					: 0;
			}));
		}

		return this.#made.get(key);
	}
}

function piecesNear({ height, scrollX, scrollY, width, zoom }: Phaser.Cameras.Scene2D.Camera, map: Phaser.Tilemaps.Tilemap) {
	// (zoomed about its middle)
	const [wide, high] = [width / zoom, height / zoom];
	const near = new Map<string, [number, number]>();
	const span = (from: number, size: number, tile: number, tiles: number) => [
		Math.max(0, Math.floor(from / (tile * PIECE)) - PAST),
		Math.min(Math.ceil(tiles / PIECE) - 1, Math.floor((from + size) / (tile * PIECE)) + PAST)
	];
	const [left, right] = span(scrollX + (width - wide) / 2, wide, map.tileWidth, map.width);
	const [top, bottom] = span(scrollY + (height - high) / 2, high, map.tileHeight, map.height);

	for (let down = top; down <= bottom; down += 1) {
		for (let across = left; across <= right; across += 1) {
			near.set(`${String(across)} ${String(down)}`, [across, down]);
		}
	}

	return near;
}

// Each piece near the view is a small layer of Phaser's own, and is let go as the view leaves it.
export function showPieces(scene: Phaser.Scene, map: Phaser.Tilemaps.Tilemap, pieces: Pieces) {
	const shown = new Map<string, Phaser.Tilemaps.TilemapLayer>();

	scene.events.on("postupdate", function() {
		const near = piecesNear(scene.cameras.main, map);

		for (const [key, layer] of shown) {
			if (!near.has(key)) {
				layer.destroy();
				shown.delete(key);
			}
		}

		for (const [key, [across, down]] of near) {
			if (!shown.has(key)) {
				const gids = Array.from(pieces.piece(across, down), (gid) => (gid === 0
					? -1
					: gid));
				const layer = map.createBlankLayer(
					`${pieces.name} ${key}`,
					map.tilesets,
					across * PIECE * map.tileWidth,
					down * PIECE * map.tileHeight,
					PIECE,
					PIECE
				);

				layer.putTilesAt(Array.from({ "length": PIECE }, (_, row) => gids.slice(row * PIECE, (row + 1) * PIECE)), 0, 0, false);
				shown.set(key, layer.setName(pieces.name).setDepth(-1));
			}
		}
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { play } = await import("./headless");

	const TILE = 64;
	const SIZE = 4096;
	let asked = 0;
	const gidAt = (column: number, row: number) => (Math.floor(column / 5) + Math.floor(row / 3)) % 2 + 1;

	const { game, scene } = await play({
		"name": "big",
		"preload": (scene) => { scene.load.image("grass", "grass.svg").image("flowers", "flowers.svg"); }
	});
	const map: Phaser.Tilemaps.Tilemap = scene.make.tilemap({
		"height": SIZE,
		"tileHeight": TILE,
		"tileWidth": TILE,
		"width": SIZE
	});

	map.addTilesetImage("grass", "grass", TILE, TILE, 0, 0, 1);
	map.addTilesetImage("flowers", "flowers", TILE, TILE, 0, 0, 2);
	showPieces(scene, map, new Pieces("ground", map, function(column, row) {
		asked += 1;

		return gidAt(column, row);
	}));

	const shown = (): Phaser.Tilemaps.TilemapLayer[] => scene.children.getAll("name", "ground");
	const camera = scene.cameras.main;
	// what's drawn at a place, by the one piece that has it
	const drawnAt = (x: number, y: number) => shown().flatMap((piece) => piece.getTileAtWorldXY(x, y) ?? []).map(({ index }) => index);
	let most = 0;

	// the view goes across the map: all of it has its ground, and the pieces left behind are let go
	for (const [x, y] of [
		[0, 0],
		[900, 300],
		[SIZE * TILE / 2, SIZE * TILE / 2],
		[SIZE * TILE - camera.width, SIZE * TILE - camera.height],
		[0, 0]
	]) {
		camera.setScroll(x, y);
		game.headlessStep(0, 16);
		most = Math.max(most, shown().length);

		for (const [cornerX, cornerY] of [
			[x, y],
			[x + camera.width - 1, y],
			[x, y + camera.height - 1],
			[x + camera.width - 1, y + camera.height - 1]
		]) {
			assert.deepEqual(drawnAt(cornerX, cornerY), [
				gidAt(Math.floor(cornerX / TILE), Math.floor(cornerY / TILE))
			]);
		}
	}

	assert.ok(most <= 20, `${String(most)} pieces at once`);
	assert.ok(asked <= 80 * PIECE * PIECE, `${String(asked)} tiles made of ${String(SIZE * SIZE)}`);

	process.exit();
}
