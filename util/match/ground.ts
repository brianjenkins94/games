import type { Shape, Standing } from "./shape";
import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { PIECE } from "../phaser/pieces";
import { Nearby } from "./nearby";
import { keepsOff, nearest, octagon, outside, sum } from "./shape";
import { distance, FP } from "./simulation";

// How far into what blocks one may be, in pixels, as every step is rounded: less for a way as it's found than for one
// that's checked.
export const FOUND = 1;
const CHECKED = 2;

// How far apart two places are, across and down together.
export function apart(one: Place, other: Place): number {
	return Math.abs(one.x - other.x) + Math.abs(one.y - other.y);
}

// A quarter of a tile in from its ground on every side, with its corners cut as much, so units go close around it.
export const shapeOfBuilding = (size: number, tile = 64): Shape => octagon((size - 0.5) * tile, (size - 0.5) * tile, tile / 4);

// The ground of a building with its middle there.
export function tilesUnder({ tile }: Pick<Ground, "tile">, { x, y }: Place, size: number): [number, number][] {
	const [left, top] = [x, y].map((each) => Math.round(each / (tile * FP) - size / 2));

	return Array.from({ "length": size * size }, (_, index) => [left + index % size, top + Math.floor(index / size)]);
}

// Where a building that's wanted there would have its middle, as its ground is whole tiles.
export function siteNear({ across, down, tile }: Pick<Ground, "across" | "down" | "tile">, { x, y }: Place, size: number): Place {
	const [left, top] = ([
		[x, across],
		[y, down]
	]).map(([each, most]) => Math.min(Math.max(Math.round(each / (tile * FP) - size / 2), 0), most - size));

	return { "x": (left + size / 2) * tile * FP, "y": (top + size / 2) * tile * FP };
}

// All there is to a ground, to be sent to a worker.
export interface PlainGround { "height": number; "tilewidth": number; "width": number; "blocked": Uint8Array }

export const groundFrom = ({ blocked, height, tilewidth, width }: PlainGround) => new Ground({ "height": height, "tilewidth": tilewidth, "width": width }, (column, row) => blocked[row * width + column] === 1);

export const areOpen = (ground: Ground, tiles: [number, number][]) => tiles.every(([column, row]) => ground.areaAt(column, row) !== 0);

// What can be stood on by one of a shape, by the piece: each open tile has the number of the area it's in, which is what
// can be reached from it without leaving its piece, and one that can't be stood on has none. What blocks is as wide as
// its tile with the corners cut off, a diamond. One an even number of tiles wide stands where tiles meet, not in the
// middle of one, or it couldn't go through a gap just as wide as it is.
export class Ground {
	readonly across: number;
	readonly down: number;
	readonly shape: Shape;
	readonly tile: number;

	private readonly beside = new Map<number, number[]>();
	private readonly buildings = new Map<string, Standing>();
	private readonly buildingsNearby = new Nearby<Standing>();
	// How far the widest of them has reached from its middle.
	private widest = 0;
	private readonly fitted = new Map<string, Ground>();
	private readonly isOpen: (column: number, row: number) => boolean;
	private readonly isWall: (column: number, row: number) => boolean;
	private readonly pieces = new Map<number, Uint8Array>();
	private readonly walls = new Map<number, Uint8Array>();
	// What blocks, by the tile.
	private readonly tiles: Ground;
	// How near the middle of what blocks one can't be.
	private readonly room: Shape;
	private readonly off: number;

	constructor({ height, tilewidth, width }: { "height": number; "tilewidth": number; "width": number }, blocks: (column: number, row: number) => boolean, fits?: { "shape": Shape; "tiles": Ground }) {
		this.across = width;
		this.down = height;
		this.tile = tilewidth;
		this.shape = fits?.shape ?? octagon(tilewidth);
		this.tiles = fits?.tiles ?? this;
		this.room = sum(this.shape, octagon(tilewidth));
		this.off = Math.ceil(2 * this.shape.w / (tilewidth * FP)) % 2 === 1
			? 0.5
			: 0;
		this.isWall = blocks;
		this.isOpen = fits === undefined
			? (column, row) => !this.blocksAt(column, row) && !this.isBuiltOn(column, row)
			: (column, row) => this.canStand(this.middleOf(column, row));
	}

	get plain(): PlainGround {
		return {
			"height": this.down,
			"tilewidth": this.tile,
			"width": this.across,
			"blocked": Uint8Array.from({ "length": this.across * this.down }, (_, index) => Number(this.isWall(index % this.across, Math.floor(index / this.across))))
		};
	}

	private get piecesAcross(): number {
		return Math.ceil(this.across / PIECE);
	}

	// The same ground, for one of another shape, as wide as it's high.
	fitting(shape: Shape): Ground {
		if (this.tiles !== this) {
			return this.tiles.fitting(shape);
		}

		const { d, h, w } = shape;
		const key = [w, h, d].join(" ");
		const quarter = this.tile * FP / 4;

		if (!this.fitted.has(key)) {
			// (all that stands is on a grid of quarter tiles, and so are the sides of what's around it, or there'd be gaps that
			// are clear at two places side by side and not between them)
			if (w !== h || [w, d].some((each) => each <= 0 || each % quarter !== 0) || w + h - d < quarter) {
				throw new Error("Unable to fit a shape that isn't square, in half tiles, with a quarter or more off its corners.");
			}

			this.fitted.set(key, key === [this.shape.w, this.shape.h, this.shape.d].join(" ")
				? this
				: new Ground({ "height": this.down, "tilewidth": this.tile, "width": this.across }, undefined, { "shape": shape, "tiles": this }));
		}

		return this.fitted.get(key);
	}

	tileAt({ x, y }: Place): [number, number] {
		return [
			Math.floor(x / (this.tile * FP) - this.off + 0.5),
			Math.floor(y / (this.tile * FP) - this.off + 0.5)
		];
	}

	middleOf(column: number, row: number): Place {
		return { "x": (column + this.off) * this.tile * FP, "y": (row + this.off) * this.tile * FP };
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

	// Whether there's something there that isn't a building, or it's off the map.
	private blocksAt(column: number, row: number): boolean {
		if (column < 0 || row < 0 || column >= this.across || row >= this.down) {
			return true;
		}

		const [piece, index] = this.pieceAt(column, row);

		if (!this.walls.has(piece)) {
			const left = piece % this.piecesAcross * PIECE;
			const top = Math.floor(piece / this.piecesAcross) * PIECE;

			this.walls.set(piece, Uint8Array.from({ "length": PIECE * PIECE }, function(this: Ground, _, each) {
				const [x, y] = [left + each % PIECE, top + Math.floor(each / PIECE)];

				return Number(x >= this.across || y >= this.down || this.isWall(x, y));
			}, this));
		}

		return this.walls.get(piece)[index] === 1;
	}

	private isBuiltOn(column: number, row: number): boolean {
		const middle = this.middleOf(column, row);

		return this.buildingsBy([middle], 0).some(({ shape, x, y }) => outside(shape, middle.x - x, middle.y - y) < 0);
	}

	private buildingsBy(places: Place[], reach: number): Standing[] {
		return this.buildings.size === 0
			? []
			: this.buildingsNearby.around(places, reach + this.widest);
	}

	// Which piece a tile is in, and where in it.
	pieceAt(column: number, row: number): [piece: number, index: number] {
		return [
			Math.floor(row / PIECE) * this.piecesAcross + Math.floor(column / PIECE),
			row % PIECE * PIECE + column % PIECE
		];
	}

	// The one beside it, or none past the edge of the map.
	pieceBeside(piece: number, across: number, down: number): number | undefined {
		const [column, row] = [piece % this.piecesAcross + across, Math.floor(piece / this.piecesAcross) + down];

		return column < 0 || row < 0 || column >= this.piecesAcross || row * PIECE >= this.down
			? undefined
			: row * this.piecesAcross + column;
	}

	// Which of a piece's tiles are in any of these areas.
	tilesOf(piece: number, areas: Set<number>): Uint8Array {
		return this.areasOf(piece).map((area) => Number(area !== 0 && areas.has(piece * PIECE * PIECE + area)));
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
	canStand({ x, y }: Place): boolean {
		const { room, tiles } = this;

		for (let column = this.first(x - room.w); column <= this.last(x + room.w); column += 1) {
			for (let row = this.first(y - room.h); row <= this.last(y + room.h); row += 1) {
				const middle = tiles.middleOf(column, row);

				if (outside(room, x - middle.x, y - middle.y) < -CHECKED * FP && tiles.blocksAt(column, row)) {
					return false;
				}
			}
		}

		return tiles.buildingsBy([
			{ "x": x, "y": y }
		], Math.max(this.shape.w, this.shape.h)).every((each) => outside(sum(this.shape, each.shape), x - each.x, y - each.y) >= -CHECKED * FP);
	}

	// The nearest open one it can go straight to the middle of: its own, or one beside it for one at the corner of one that
	// blocks.
	openTileAt(place: Place): [number, number] | undefined {
		const at = this.tileAt(place);

		return [
			at,
			...this.tilesAround(...at)
		].filter((tile) => this.areaAt(...tile) !== 0).sort((one, other) => apart(place, this.middleOf(...one)) - apart(place, this.middleOf(...other))).find((tile) => this.canGo(place, this.middleOf(...tile)));
	}

	// The area one's in, or 0.
	areaOf(place: Place): number {
		const tile = this.openTileAt(place);

		return tile === undefined
			? 0
			: this.areaAt(...tile);
	}

	// Whether any of these tiles, which block, is in the way.
	isCut(from: Place, to: Place, tiles: [number, number][]): boolean {
		return tiles.some((tile) => nearest(from, to, this.tiles.middleOf(...tile), this.room) < -FOUND * FP);
	}

	// Whether a building there is.
	isCutBy(from: Place, to: Place, building: Standing): boolean {
		return !keepsOff(from, to, this.shape, [building], FOUND * FP);
	}

	// (once for each place, as each page that's told of one there may say so again)
	put(building: Standing) {
		const { shape, x, y } = building;

		this.widest = Math.max(this.widest, shape.w, shape.h);
		this.buildings.set(`${String(x)} ${String(y)}`, building);
		this.buildingsNearby.put(building, building);
		this.change(this.tilesBy(building));
	}

	take({ x, y }: Place) {
		const key = `${String(x)} ${String(y)}`;
		const building = this.buildings.get(key);

		if (building !== undefined) {
			this.buildings.delete(key);
			this.buildingsNearby.remove(building);
			this.change(this.tilesBy(building));
		}
	}

	private tilesBy(building: Standing): [number, number][] {
		return tilesUnder(this, building, Math.ceil(2 * building.shape.w / (this.tile * FP)));
	}

	// These tiles turn out to block.
	learn(tiles: [number, number][]) {
		for (const tile of tiles) {
			this.walls.delete(this.pieceAt(...tile)[0]);
		}

		this.change(tiles);
	}

	// (what's made of the pieces around them is made again when it's next asked for)
	private change(tiles: [number, number][]) {
		const reach = this.tiles === this
			? 0
			: Math.ceil(this.room.w / (this.tile * FP)) + 1;
		const changed = new Set<number>();

		for (const [column, row] of tiles) {
			for (let down = Math.floor((row - reach) / PIECE); down <= Math.floor((row + reach) / PIECE); down += 1) {
				for (let across = Math.floor((column - reach) / PIECE); across <= Math.floor((column + reach) / PIECE); across += 1) {
					changed.add(down * this.piecesAcross + across);
				}
			}
		}

		for (const piece of changed) {
			this.pieces.delete(piece);
		}

		for (const area of this.beside.keys()) {
			const piece = Math.floor(area / (PIECE * PIECE));

			if ([-1, 0, 1].some((down) => [-1, 0, 1].some((across) => changed.has(piece + down * this.piecesAcross + across)))) {
				this.beside.delete(area);
			}
		}

		for (const ground of this.fitted.values()) {
			if (ground !== this) {
				ground.change(tiles);
			}
		}
	}

	// In a straight line, all the way.
	canGo(from: Place, to: Place): boolean {
		const { room, tiles } = this;
		const dx = to.x - from.x;
		const dy = to.y - from.y;
		const at = (part: number) => Math.min(Math.max(part, 0), 1);

		for (let column = this.first(Math.min(from.x, to.x) - room.w); column <= this.last(Math.max(from.x, to.x) + room.w); column += 1) {
			const { x } = tiles.middleOf(column, 0);
			const enters = dx === 0
				? 0
				: at((x - room.w - from.x) / dx);
			const leaves = dx === 0
				? 1
				: at((x + room.w - from.x) / dx);
			const [one, other] = [from.y + dy * enters, from.y + dy * leaves];

			for (let row = this.first(Math.min(one, other) - room.h); row <= this.last(Math.max(one, other) + room.h); row += 1) {
				if (tiles.blocksAt(column, row) && nearest(from, to, tiles.middleOf(column, row), room) < -FOUND * FP) {
					return false;
				}
			}
		}

		return keepsOff(from, to, this.shape, tiles.buildingsBy([from, to], Math.max(this.shape.w, this.shape.h)), FOUND * FP);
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

	// The first tile, and the last, whose middle is past a place.
	private first(edge: number): number {
		return Math.ceil(edge / (this.tile * FP) - 0.5);
	}

	private last(edge: number): number {
		return Math.floor(edge / (this.tile * FP) - 0.5);
	}

	private areasOf(piece: number): Uint8Array {
		if (!this.pieces.has(piece)) {
			const left = piece % this.piecesAcross * PIECE;
			const top = Math.floor(piece / this.piecesAcross) * PIECE;
			const open = Array.from({ "length": PIECE * PIECE }, (_, index) => {
				const column = left + index % PIECE;
				const row = top + Math.floor(index / PIECE);

				return column < this.across && row < this.down && this.isOpen(column, row);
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

	// one two tiles wide goes through a gap of two, and not one of one
	const gaps = groundOf([
		"....#....",
		"....#....",
		".........",
		".........",
		"....#....",
		".........",
		"....#....",
		"....#...."
	]);
	const wide = gaps.fitting(octagon(128, 128, 32));

	assert.equal(wide.canGo(wide.middleOf(2, 3), wide.middleOf(7, 3)), true);
	assert.equal(wide.canStand({ "x": gaps.middleOf(4, 5).x, "y": gaps.middleOf(4, 5).y }), false);

	// whatever its shape, all that can be stood on side by side can be gone between, or a way would go through something
	for (const shape of [
		octagon(32),
		octagon(64),
		octagon(96, 96, 32),
		octagon(128),
		octagon(128, 128, 32),
		octagon(192, 192, 32)
	]) {
		const trees = groundOf(Array.from({ "length": 60 }, (_, row) => Array.from({ "length": 60 }, (__, column) => (Math.abs(Math.sin(column * 127.1 + row * 311.7) * 43758.5) % 1 > 0.85
			? "#"
			: ".")).join("")));
		const wood = trees.fitting(shape);
		let steps = 0;

		// (with buildings wherever there's room for one, beside each other too)
		for (let row = 1; row < 56; row += 1) {
			for (let column = 1; column < 56; column += 1) {
				const size = 2 + (row + column) % 3;
				const middle = siteNear(trees, trees.middleOf(column, row), size);

				if (areOpen(trees, tilesUnder(trees, middle, size))) {
					trees.put({
						...middle,
						"shape": shapeOfBuilding(size)
					});
				}
			}
		}

		for (let row = 0; row < 60; row += 1) {
			for (let column = 0; column < 60; column += 1) {
				for (const beside of wood.tilesAround(column, row)) {
					if (wood.areaAt(column, row) !== 0 && wood.areaAt(...beside) !== 0) {
						steps += 1;
						assert.equal(wood.canGo(wood.middleOf(column, row), wood.middleOf(...beside)), true, `${JSON.stringify(shape)}: ${String(column)}, ${String(row)} to ${beside.join(", ")}`);
					}
				}
			}
		}

		assert.ok(steps > 20, String(steps));

		// (and on the grid of quarter tiles, which a search up close goes by)
		const at = (column: number, row: number) => ({ "x": column * 16 * FP, "y": row * 16 * FP });

		for (let row = 1; row < 120; row += 1) {
			for (let column = 1; column < 120; column += 1) {
				for (const [x, y] of [
					[1, 0],
					[0, 1],
					[1, 1],
					[1, -1]
				]) {
					if (wood.canStand(at(column, row)) && wood.canStand(at(column + x, row + y))) {
						assert.equal(wood.canGo(at(column, row), at(column + x, row + y)), true, `${JSON.stringify(shape)}: a quarter, ${String(column)}, ${String(row)}`);
					}
				}
			}
		}
	}

	// a building closes its own tiles and no others, is gone around closer than its corners, and is gone once it's taken away
	const yard = groundOf(Array.from({ "length": 9 }, () => "........."));
	const barracks = {
		...siteNear(yard, yard.middleOf(4, 4), 3),
		"shape": shapeOfBuilding(3)
	};
	const closed = () => Array.from({ "length": 81 }, (_, index) => [
		index % 9,
		Math.floor(index / 9)
	] as [number, number]).filter(([column, row]) => yard.areaAt(column, row) === 0);

	assert.deepEqual(closed(), []);
	yard.put(barracks);
	assert.deepEqual(closed(), tilesUnder(yard, barracks, 3));
	assert.equal(yard.canGo(yard.middleOf(2, 4), yard.middleOf(4, 2)), false);
	assert.equal(yard.canGo(yard.middleOf(2, 3), yard.middleOf(3, 2)), true);
	assert.equal(yard.canGo(yard.middleOf(2, 0), yard.middleOf(2, 8)), true);
	yard.take(barracks);
	assert.deepEqual(closed(), []);
	assert.equal(yard.canGo(yard.middleOf(2, 4), yard.middleOf(4, 2)), true);
	// (never off the map)
	assert.deepEqual(tilesUnder(yard, siteNear(yard, yard.middleOf(8, 0), 2), 2), [
		[7, 0],
		[8, 0],
		[7, 1],
		[8, 1]
	]);
}
