import { BLOCKS, Tilemap } from "../../../util/phaser/Tilemap";

const _ = undefined;

export const field = new Tilemap(1024, 1024, 64, 64);

const GRASS = 1;
const FLOWERS = 4;
const PEBBLES = 5;
const TREES = 6;
const WATER = 7;
const ROCK = 8;

// The same for a place each time, for every player, and nothing like its neighbours': from 0 up to 1.
function chance(column: number, row: number, kind = 0) {
	const mixed = Math.imul(column ^ Math.imul(row ^ Math.imul(kind, 0xC2B2AE35), 0x9E3779B1), 0x85EBCA6B);

	return (Math.imul(mixed ^ mixed >>> 15, 0xC2B2AE35) >>> 0) / 2 ** 32;
}

// The same, but changing little from one place to the next, for what comes in stretches `size` tiles wide.
function stretch(column: number, row: number, size: number, kind: number) {
	const across = Math.floor(column / size);
	const down = Math.floor(row / size);
	const ease = (part: number) => part * part * (3 - 2 * part);
	const right = ease(column / size - across);
	const below = ease(row / size - down);
	const between = (each: number) => chance(across, each, kind) * (1 - right) + chance(across + 1, each, kind) * right;

	return between(down) * (1 - below) + between(down + 1) * below;
}

function groundAt(column: number, row: number) {
	const one = chance(column, row);

	// (open where the two teams start)
	if (Math.abs(column - 511.5) > 11 || Math.abs(row - 511) > 5) {
		if (stretch(column, row, 24, 1) > 0.78) {
			return WATER;
		}

		if (stretch(column, row, 9, 2) > 0.73) {
			return TREES;
		}

		if (one > 0.99) {
			return ROCK;
		}
	}

	return one < 0.04
		? PEBBLES
		: one < 0.12
			? FLOWERS
			: GRASS;
}

field.addTileset("grass", new URL("../assets/sprites/grass.svg", import.meta.url).toString());
field.addTileset("blue", new URL("../assets/sprites/blue.svg", import.meta.url).toString());
field.addTileset("red", new URL("../assets/sprites/red.svg", import.meta.url).toString());

field.addTileset("flowers", new URL("../assets/sprites/flowers.svg", import.meta.url).toString());
field.addTileset("pebbles", new URL("../assets/sprites/pebbles.svg", import.meta.url).toString());
field.addTileset("trees", new URL("../assets/sprites/trees.svg", import.meta.url).toString(), BLOCKS);
field.addTileset("water", new URL("../assets/sprites/water.svg", import.meta.url).toString(), BLOCKS);
field.addTileset("rock", new URL("../assets/sprites/rock.svg", import.meta.url).toString(), BLOCKS);

field.addPieces("ground", groundAt);

field.addObjectLayer("units")
	.bitblt(504, 509, [
		[
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3
		],
		[
			_,
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3,
			_
		],
		[
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_
		],
		[
			_,
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3,
			_
		],
		[
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3
		]
	]);
