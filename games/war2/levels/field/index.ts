import type { Level } from "../index";
import { BLOCKS, Tilemap } from "../../../../util/phaser/Tilemap";

const tilemap = new Tilemap(1024, 1024, 64, 64);

// Made and drawn here, so everyone has it.
export const field: Level = {
	"name": "field",
	"season": "summer",
	"starts": [
		[482, 511],
		[542, 511]
	],
	"tilemap": tilemap
};

const [GRASS, FLOWERS, PEBBLES, TREES, WATER, ROCK] = [1, 2, 3, 4, 5, 6];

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

	// (open where the teams start)
	if (field.starts.every(([x, y]) => Math.abs(column - x) > 12 || Math.abs(row - y) > 8)) {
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

tilemap.addTileset("grass", new URL("./grass.svg", import.meta.url).toString());
tilemap.addTileset("flowers", new URL("./flowers.svg", import.meta.url).toString());
tilemap.addTileset("pebbles", new URL("./pebbles.svg", import.meta.url).toString());
tilemap.addTileset("trees", new URL("./trees.svg", import.meta.url).toString(), BLOCKS);
tilemap.addTileset("water", new URL("./water.svg", import.meta.url).toString(), BLOCKS);
tilemap.addTileset("rock", new URL("./rock.svg", import.meta.url).toString(), BLOCKS);

tilemap.addPieces("ground", groundAt);
