import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { PIECE } from "../phaser/pieces";
import { distance, FP } from "./simulation";

// How far into what blocks one may be, in pixels, as every step is rounded: less for a way as it's found than for one
// that's checked.
const FOUND = 1;
const CHECKED = 2;

// How far apart two places are, across and down together.
export function apart(one: Place, other: Place): number {
	return Math.abs(one.x - other.x) + Math.abs(one.y - other.y);
}

// How near a straight line comes to a place, which is at one of its ends, or level with it.
export function nearest(from: Place, to: Place, place: Place): number {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const away = (part: number) => Math.abs(from.x + dx * part - place.x) + Math.abs(from.y + dy * part - place.y);
	const level = (each: number) => away(Math.min(Math.max(each, 0), 1));

	return Math.min(
		away(0),
		away(1),
		dx === 0
			? Infinity
			: level((place.x - from.x) / dx),
		dy === 0
			? Infinity
			: level((place.y - from.y) / dy)
	);
}

// What can be stood on, by the piece: each open tile has the number of the area it's in, which is what can be reached
// from it without leaving its piece, and one that's blocked has none. Everything is as wide as its tile with the corners
// cut off, so two touch when their middles are a tile apart, across and down together.
export class Ground {
	readonly across: number;
	readonly down: number;
	readonly tile: number;

	private readonly beside = new Map<number, number[]>();
	private readonly blocks: (column: number, row: number) => boolean;
	private readonly pieces = new Map<number, Uint8Array>();

	constructor({ height, tilewidth, width }: { "height": number; "tilewidth": number; "width": number }, blocks: (column: number, row: number) => boolean) {
		this.across = width;
		this.down = height;
		this.tile = tilewidth;
		this.blocks = blocks;
	}

	private get piecesAcross(): number {
		return Math.ceil(this.across / PIECE);
	}

	tileAt({ x, y }: Place): [number, number] {
		return [
			Math.floor(x / (this.tile * FP)),
			Math.floor(y / (this.tile * FP))
		];
	}

	middleOf(column: number, row: number): Place {
		return { "x": (column + 0.5) * this.tile * FP, "y": (row + 0.5) * this.tile * FP };
	}

	// 0 where it's blocked, or off the map.
	areaAt(column: number, row: number): number {
		if (column < 0 || row < 0 || column >= this.across || row >= this.down) {
			return 0;
		}

		const piece = Math.floor(row / PIECE) * this.piecesAcross + Math.floor(column / PIECE);
		const area = this.areasOf(piece)[row % PIECE * PIECE + column % PIECE];

		return area === 0
			? 0
			: piece * PIECE * PIECE + area;
	}

	// How far apart the pieces of two areas are, in tiles.
	between(area: number, other: number): number {
		const [from, to] = [area, other].map((each) => Math.floor(each / (PIECE * PIECE)));

		return PIECE * distance(from % this.piecesAcross - to % this.piecesAcross, Math.floor(from / this.piecesAcross) - Math.floor(to / this.piecesAcross));
	}

	areasBeside(area: number): number[] {
		if (!this.beside.has(area)) {
			const piece = Math.floor(area / (PIECE * PIECE));
			const left = piece % this.piecesAcross * PIECE;
			const top = Math.floor(piece / this.piecesAcross) * PIECE;
			const found = new Set<number>();

			for (let row = top - 1; row <= top + PIECE; row += 1) {
				for (let column = left - 1; column <= left + PIECE; column += 1) {
					const out = row < top || row === top + PIECE || column < left || column === left + PIECE;

					if (out && this.areaAt(column, row) !== 0 && this.tilesAround(column, row).some(([x, y]) => this.areaAt(x, y) === area)) {
						found.add(this.areaAt(column, row));
					}
				}
			}

			this.beside.set(area, [...found]);
		}

		return this.beside.get(area);
	}

	// (a corner of a tile that blocks can be stood on, as it's cut off)
	canStand(place: Place): boolean {
		const at = this.tileAt(place);

		return [at, ...this.tilesAround(...at)].every((tile) => this.areaAt(...tile) !== 0 || apart(place, this.middleOf(...tile)) >= (this.tile - CHECKED) * FP);
	}

	// The tile one's in, or the open one beside it for one at the corner of one that blocks.
	openTileAt(place: Place): [number, number] {
		const at = this.tileAt(place);

		return [at, ...this.tilesAround(...at)].filter((tile) => this.areaAt(...tile) !== 0).sort((one, other) => apart(place, this.middleOf(...one)) - apart(place, this.middleOf(...other)))[0] ?? at;
	}

	// In a straight line, all the way.
	canGo(from: Place, to: Place): boolean {
		const wide = this.tile * FP;
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const at = (part: number) => Math.min(Math.max(part, 0), 1);
		const [first] = this.tileAt({ "x": Math.min(from.x, to.x), "y": 0 });
		const [last] = this.tileAt({ "x": Math.max(from.x, to.x), "y": 0 });

		for (let column = first - 1; column <= last + 1; column += 1) {
			const { x } = this.middleOf(column, 0);
			const enters = dx === 0
				? 0
				: at((x - wide - from.x) / dx);
			const leaves = dx === 0
				? 1
				: at((x + wide - from.x) / dx);
			const rows = [enters, leaves].map((part) => Math.floor((from.y + dy * part) / wide));

			for (let row = Math.min(...rows) - 1; row <= Math.max(...rows) + 1; row += 1) {
				if (this.areaAt(column, row) === 0 && nearest(from, to, this.middleOf(column, row)) < (this.tile - FOUND) * FP) {
					return false;
				}
			}
		}

		return true;
	}

	tilesAround(column: number, row: number): [number, number][] {
		return [
			[column, row - 1],
			[column + 1, row - 1],
			[column + 1, row],
			[column + 1, row + 1],
			[column, row + 1],
			[column - 1, row + 1],
			[column - 1, row],
			[column - 1, row - 1]
		];
	}

	private areasOf(piece: number): Uint8Array {
		if (!this.pieces.has(piece)) {
			const left = piece % this.piecesAcross * PIECE;
			const top = Math.floor(piece / this.piecesAcross) * PIECE;
			const open = Array.from({ "length": PIECE * PIECE }, (_, index) => {
				const column = left + index % PIECE;
				const row = top + Math.floor(index / PIECE);

				return column < this.across && row < this.down && !this.blocks(column, row);
			});
			const areas = new Uint8Array(PIECE * PIECE);
			let area = 0;

			for (const [index, isOpen] of open.entries()) {
				if (isOpen && areas[index] === 0) {
					const reached = [index];

					area += 1;
					areas[index] = area;

					for (const each of reached) {
						for (const [column, row] of this.tilesAround(each % PIECE, Math.floor(each / PIECE))) {
							const next = row * PIECE + column;

							if (column >= 0 && row >= 0 && column < PIECE && row < PIECE && open[next] && areas[next] === 0) {
								areas[next] = area;
								reached.push(next);
							}
						}
					}
				}
			}

			this.pieces.set(piece, areas);
		}

		return this.pieces.get(piece);
	}
}

// From rows of text, where # blocks.
export function groundOf(rows: string[], tile = 64): Ground {
	return new Ground({ "height": rows.length, "tilewidth": tile, "width": rows[0].length }, (column, row) => rows[row][column] === "#");
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const ground = groundOf([
		".....",
		"..#..",
		".#...",
		"....."
	]);
	const from = (column: number, row: number) => ground.middleOf(column, row);

	// past a corner, and between two that touch at theirs, but not through one
	assert.equal(ground.canGo(from(1, 1), from(2, 2)), true);
	assert.equal(ground.canGo(from(2, 0), from(3, 1)), true);
	assert.equal(ground.canGo(from(0, 0), from(4, 1)), false);
	assert.equal(ground.canGo(from(2, 0), from(2, 3)), false);

	// along the side of one, over the corner of its tile
	assert.equal(ground.canStand({ "x": from(1, 2).x + 31.9 * FP, "y": from(1, 2).y - 31.9 * FP }), true);

	// beside one, and at the edge of the map, only as near as they're wide
	assert.equal(ground.canStand(from(1, 1)), true);
	assert.equal(ground.canStand({ "x": from(1, 1).x + 8 * FP, "y": from(1, 1).y }), false);
	assert.equal(ground.canStand({ "x": 20 * FP, "y": from(0, 3).y }), false);
}
