import { Tilemap } from "../../../util/phaser/Tilemap";

const _ = undefined;

export const field = new Tilemap(1024, 1024, 64, 64);

const GRASS = 1;
const FLOWERS = 4;
const PEBBLES = 5;

// Flowers and pebbles here and there, and the same ones in the same places for every player.
function groundAt(column: number, row: number) {
	const mixed = Math.imul(column ^ Math.imul(row, 0x9E3779B1), 0x85EBCA6B);
	const chance = ((mixed ^ mixed >>> 15) >>> 0) % 24;

	return chance === 0
		? PEBBLES
		: chance < 3
			? FLOWERS
			: GRASS;
}

field.addTileset("grass", new URL("../assets/sprites/grass.svg", import.meta.url).toString());
field.addTileset("blue", new URL("../assets/sprites/blue.svg", import.meta.url).toString());
field.addTileset("red", new URL("../assets/sprites/red.svg", import.meta.url).toString());

field.addTileset("flowers", new URL("../assets/sprites/flowers.svg", import.meta.url).toString());
field.addTileset("pebbles", new URL("../assets/sprites/pebbles.svg", import.meta.url).toString());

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
