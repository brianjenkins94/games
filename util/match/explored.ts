import type { Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { PIECE } from "../phaser/pieces";
import { Ground } from "./ground";
import { CHECK } from "./history";
import { distance, run } from "./simulation";

export type Tile = [column: number, row: number];

export function eachTileSeen([column, row]: Tile, sight: number, callback: (column: number, row: number) => void) {
	for (let dx = -sight; dx <= sight; dx += 1) {
		for (let dy = -sight; dy <= sight; dy += 1) {
			if (distance(dx, dy) <= sight) {
				callback(column + dx, row + dy);
			}
		}
	}
}

// What one side has seen of the ground, by the piece, so ground nobody has reached takes nothing.
export class Explored {
	// As far as this side knows: what it hasn't seen is taken as open.
	readonly ground: Ground;

	private readonly pieces = new Map<number, Uint8Array>();
	private readonly real: Ground;

	constructor(real: Ground) {
		this.real = real;
		this.ground = new Ground({ "height": real.down, "tilewidth": real.tile, "width": real.across }, (column, row) => this.has(column, row) && real.areaAt(column, row) === 0);
	}

	has(column: number, row: number): boolean {
		return this.pieces.get(this.pieceOf(column, row))?.[row % PIECE * PIECE + column % PIECE] === 1;
	}

	// All that one saw as each turn ended, from where and when it began.
	seeAlong(start: Place, moves: Move[], from: number, to: number, sight: number) {
		let last = this.real.tileAt(start);

		this.see(last, sight);
		run(start, moves, from, to, (tick, place) => {
			const tile = this.real.tileAt(place);

			if (tick % CHECK === 0 && (tile[0] !== last[0] || tile[1] !== last[1])) {
				last = tile;
				this.see(tile, sight);
			}
		});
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
