import type { Near } from "./border";
import type { Limits } from "./history";
import type { Eye } from "./works";
import { isEntry } from "@brianjenkins94/util/env";
import { PIECE } from "../phaser/pieces";
import { Ground, tilesUnder } from "./ground";
import { distance } from "./simulation";

export type Tile = [column: number, row: number];

function eachTileSeen([column, row]: Tile, sight: number, callback: (column: number, row: number) => void) {
	for (let dx = -sight; dx <= sight; dx += 1) {
		for (let dy = -sight; dy <= sight; dy += 1) {
			if (distance(dx, dy) <= sight) {
				callback(column + dx, row + dy);
			}
		}
	}
}

// Each tile by one number.
export function tilesSeen(eyes: Eye[], { ground }: Pick<Limits, "ground">): Set<number> {
	const seen = new Set<number>();

	for (const eye of eyes) {
		eachTileSeen(ground.tileAt(eye), eye.sight, function(column, row) {
			if (column >= 0 && row >= 0 && column < ground.across && row < ground.down) {
				seen.add(row * ground.across + column);
			}
		});
	}

	return seen;
}

// A unit is seen where its middle is, and a building where any of its ground is, or another could be built over it.
export function isSeen(seen: Set<number>, { site, x, y }: Pick<Near, "site" | "x" | "y">, { ground }: Pick<Limits, "ground">): boolean {
	return (site === undefined
		? [
				ground.tileAt({ "x": x, "y": y })
			]
		: tilesUnder(ground, { "x": x, "y": y }, site.size)).some(([column, row]) => seen.has(row * ground.across + column));
}

// What one side has seen of the ground, by the piece, so ground nobody has reached takes nothing.
export class Explored {
	// As far as this side knows: what it hasn't seen is taken as open.
	readonly ground: Ground;

	private readonly pieces = new Map<number, Uint8Array>();
	private readonly real: Ground;
	private readonly texts = new Map<number, string>();

	constructor(real: Ground, state: Record<number, string> = {}) {
		this.real = real;

		for (const [piece, text] of Object.entries(state)) {
			this.texts.set(Number(piece), text);
			this.pieces.set(Number(piece), Uint8Array.from({ "length": 4 * text.length }, (_, index) => Number.parseInt(text[Math.floor(index / 4)], 16) >> (3 - index % 4) & 1));
		}

		this.ground = new Ground({ "height": real.down, "tilewidth": real.tile, "width": real.across }, (column, row) => this.has(column, row) && real.areaAt(column, row) === 0);
	}

	has(column: number, row: number): boolean {
		return this.pieces.get(this.pieceOf(column, row))?.[row % PIECE * PIECE + column % PIECE] === 1;
	}

	// (a tile is a bit, and a piece all of its own in hex)
	get state(): Record<number, string> {
		for (const [piece, tiles] of this.pieces) {
			if (!this.texts.has(piece)) {
				this.texts.set(piece, Array.from({ "length": tiles.length / 4 }, (_, index) => tiles.subarray(4 * index, 4 * index + 4).reduce((digit, tile) => 2 * digit + tile, 0).toString(16)).join(""));
			}
		}

		return Object.fromEntries(this.texts);
	}

	// Which of what it hadn't seen blocks the way.
	see(from: Tile, sight: number): Tile[] {
		const found: Tile[] = [];

		eachTileSeen(from, sight, (column, row) => {
			if (column >= 0 && row >= 0 && column < this.real.across && row < this.real.down && !this.has(column, row)) {
				const piece = this.pieceOf(column, row);

				if (!this.pieces.has(piece)) {
					this.pieces.set(piece, new Uint8Array(PIECE * PIECE));
				}

				this.pieces.get(piece)[row % PIECE * PIECE + column % PIECE] = 1;
				this.texts.delete(piece);

				if (this.real.areaAt(column, row) === 0) {
					found.push([column, row]);
				}
			}
		});

		return found;
	}

	private pieceOf(column: number, row: number): number {
		return Math.floor(row / PIECE) * Math.ceil(this.real.across / PIECE) + Math.floor(column / PIECE);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { groundOf } = await import("./ground");

	const real = groundOf(Array.from({ "length": 40 }, (_, row) => Array.from({ "length": 40 }, (__, column) => (column === 20 && row !== 39
		? "#"
		: ".")).join("")));
	const explored = new Explored(real);
	const { ground } = explored;
	const [from, to] = [
		ground.middleOf(10, 10),
		ground.middleOf(30, 10)
	];

	// a wall nobody has seen isn't there, and what's seen of it is
	assert.equal(real.canGo(from, to), false);
	assert.equal(ground.canGo(from, to), true);
	assert.deepEqual(explored.see([10, 10], 4), []);

	const found = explored.see([17, 10], 4);

	assert.ok(found.length > 0 && found.every(([column]) => column === 20), found.join(" "));
	ground.learn(found);
	assert.equal(ground.canGo(from, to), false);
	assert.equal(ground.canGo(ground.middleOf(10, 30), ground.middleOf(30, 30)), true);

	// and it's found once
	assert.deepEqual(explored.see([17, 10], 4), []);
}
