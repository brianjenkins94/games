import type { Ground } from "./ground";
import type { Body, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { distance } from "./simulation";

// How far from where it's sent one goes instead, in tiles, when it can't stand there or get there.
const NEAR = 16;
// Within this many tiles of its own place one leaves the flow field for a search of its own, so a group shares a field.
const UP_CLOSE = 6;
// How many fields are kept, the last ones used.
const KEPT = 16;
// What a step costs, straight and from corner to corner.
const STRAIGHT = 10;
const DIAGONAL = 14;

type Tile = [number, number];

// The least comes out first.
class Heap {
	private readonly items: [number, number][] = [];

	push(key: number, value: number) {
		const { items } = this;
		let index = items.length;

		while (index > 0) {
			const above = (index - 1) >> 1;

			if (items[above][0] <= key) {
				break;
			}

			items[index] = items[above];
			index = above;
		}

		items[index] = [key, value];
	}

	pop(): number | undefined {
		const { items } = this;
		const [first] = items;
		const last = items.pop();

		if (items.length > 0) {
			let index = 0;

			for (;;) {
				let below = 2 * index + 1;

				if (below + 1 < items.length && items[below + 1][0] < items[below][0]) {
					below += 1;
				}

				if (below >= items.length || items[below][0] >= last[0]) {
					break;
				}

				items[index] = items[below];
				index = below;
			}

			items[index] = last;
		}

		return first?.[1];
	}
}

// The shortest, by A*: `left` is never more than what's left to go.
function search(from: number, to: number, beside: (at: number) => number[], cost: (at: number, next: number) => number, left: (at: number) => number): number[] | undefined {
	const costs = new Map([
		[from, 0]
	]);
	const cameFrom = new Map<number, number>();
	const done = new Set<number>();
	const heap = new Heap();
	let at = from;

	while (at !== undefined && at !== to) {
		if (!done.has(at)) {
			done.add(at);

			for (const next of beside(at)) {
				const total = costs.get(at) + cost(at, next);

				if (total < (costs.get(next) ?? Infinity)) {
					costs.set(next, total);
					cameFrom.set(next, at);
					// (of two as good, the nearer first, or open ground is searched all over)
					heap.push(total + left(next) * 1.001, next);
				}
			}
		}

		at = heap.pop();
	}

	if (at === undefined) {
		return undefined;
	}

	const way = [at];

	while (cameFrom.has(way.at(-1))) {
		way.push(cameFrom.get(way.at(-1)));
	}

	return way.reverse();
}

// (backwards, as a place nobody can get to is mostly a small one)
function findAreas(ground: Ground, from: number, to: number): number[] | undefined {
	const between = (area: number, other: number) => ground.between(area, other);

	return search(to, from, (area) => ground.areasBeside(area), between, (area) => between(area, from));
}

function findGoal(ground: Ground, from: number, to: Place): { "areas": number[]; "goal": Tile } | undefined {
	const [column, row] = ground.tileAt(to);
	const unreached = new Set([0]);
	const away = ([x, y]: Tile) => Math.hypot(ground.middleOf(x, y).x - to.x, ground.middleOf(x, y).y - to.y);

	for (let ring = 0; ring <= NEAR; ring += 1) {
		const tiles: Tile[] = [];

		for (let dy = -ring; dy <= ring; dy += 1) {
			for (let dx = -ring; dx <= ring; dx += Math.abs(dy) === ring
				? 1
				: 2 * ring) {
				tiles.push([column + dx, row + dy]);
			}
		}

		for (const goal of tiles.sort((left, right) => away(left) - away(right))) {
			const area = ground.areaAt(...goal);

			if (!unreached.has(area)) {
				const areas = findAreas(ground, from, area);

				if (areas !== undefined) {
					return { "areas": areas, "goal": goal };
				}

				unreached.add(area);
			}
		}
	}

	return undefined;
}

function straighten(ground: Ground, from: Place, places: Place[]): Place[] {
	const way: Place[] = [];
	let here = from;
	let next = 0;

	while (next < places.length) {
		if (ground.canGo(here, places.at(-1))) {
			next = places.length - 1;
		}

		// (in strides twice as long while they're clear, and half as long when they aren't)
		for (let stride = 1; stride >= 1;) {
			if (next + stride < places.length && ground.canGo(here, places[next + stride])) {
				next += stride;
				stride *= 2;
			} else {
				stride = Math.floor(stride / 2);
			}
		}

		here = places[next];
		way.push(here);
		next += 1;
	}

	return way;
}

// How far each tile is from a goal, worked out once back from it, over the areas a way goes through and those beside them
// and no more of the map. From any of them, the next is the one beside it that's least far.
class FlowField {
	readonly goal: Tile;

	private readonly areas = new Set<number>();
	private readonly ground: Ground;
	private costs = new Map<number, number>();

	constructor(ground: Ground, goal: Tile) {
		this.ground = ground;
		this.goal = goal;
	}

	// (worked out again when someone comes from where it doesn't reach)
	reach(from: number, areas: () => number[]) {
		if (!this.areas.has(from)) {
			for (const area of areas()) {
				this.areas.add(area);

				for (const beside of this.ground.areasBeside(area)) {
					this.areas.add(beside);
				}
			}

			this.flow();
		}
	}

	follow(from: Tile, until: (tile: Tile) => boolean): Tile[] {
		const tiles = [from];

		while (this.costOf(tiles.at(-1)) !== 0 && !until(tiles.at(-1))) {
			tiles.push(this.next(tiles.at(-1)));
		}

		return tiles;
	}

	private next(tile: Tile): Tile {
		const away = (each: Tile) => this.costOf(each) + stepTo(tile, each);

		return this.ground.tilesAround(...tile).reduce((best, each) => (away(each) < away(best)
			? each
			: best));
	}

	private costOf([column, row]: Tile): number {
		return this.ground.areaAt(column, row) === 0
			? Infinity
			: this.costs.get(row * this.ground.across + column) ?? Infinity;
	}

	private flow() {
		const { across } = this.ground;
		const heap = new Heap();
		const done = new Set<number>();
		let at = this.goal[1] * across + this.goal[0];

		this.costs = new Map([
			[at, 0]
		]);

		while (at !== undefined) {
			if (!done.has(at)) {
				const cost = this.costs.get(at);
				const column = at % across;
				const row = Math.floor(at / across);

				done.add(at);

				for (let y = row - 1; y <= row + 1; y += 1) {
					for (let x = column - 1; x <= column + 1; x += 1) {
						const next = y * across + x;
						const total = cost + (x === column || y === row
							? STRAIGHT
							: DIAGONAL);

						if (this.areas.has(this.ground.areaAt(x, y)) && total < (this.costs.get(next) ?? Infinity)) {
							this.costs.set(next, total);
							heap.push(total, next);
						}
					}
				}
			}

			at = heap.pop();
		}
	}
}

function stepTo([column, row]: Tile, [x, y]: Tile): number {
	return x === column || y === row
		? STRAIGHT
		: DIAGONAL;
}

const isNear = ([column, row]: Tile, [x, y]: Tile) => Math.max(Math.abs(column - x), Math.abs(row - y)) <= UP_CLOSE;

function findUpClose(ground: Ground, from: Tile, to: Tile): Tile[] | undefined {
	const numberOf = ([column, row]: Tile) => row * ground.across + column;
	const tileOf = (tile: number): Tile => [tile % ground.across, Math.floor(tile / ground.across)];
	const left = (tile: number) => {
		const [low, high] = tileOf(tile).map((each, axis) => Math.abs(each - to[axis])).sort((one, other) => one - other);

		return high * STRAIGHT + low * (DIAGONAL - STRAIGHT);
	};

	return search(
		numberOf(from),
		numberOf(to),
		(tile) => ground.tilesAround(...tileOf(tile)).filter((each) => isNear(each, to) && ground.areaAt(...each) !== 0).map(numberOf),
		(tile, next) => stepTo(tileOf(tile), tileOf(next)),
		left
	)?.map(tileOf);
}

// One side's ways: a flow field for distance and a search up close.
export class Ways {
	private readonly fields: FlowField[] = [];
	private readonly ground: Ground;

	constructor(ground: Ground) {
		this.ground = ground;
	}

	// The places to go straight to, one after another. The last is as near as one can get, which may be where it is.
	find(from: Place, to: Place): Place[] {
		const { ground } = this;

		if (ground.canGo(from, to)) {
			return [to];
		}

		const start = ground.tileAt(from);
		const area = ground.areaAt(...start);
		const found = findGoal(ground, area, to);

		if (found === undefined || area === 0) {
			return [from];
		}

		const middles = this.findTiles(start, area, found).map((tile) => ground.middleOf(...tile));

		return straighten(ground, from, ground.canGo(middles.at(-1), to)
			? [...middles, to]
			: middles);
	}

	private findTiles(start: Tile, area: number, { areas, goal }: { "areas": number[]; "goal": Tile }): Tile[] {
		const shared = this.fields.find((field) => isNear(field.goal, goal));

		if (isNear(start, goal)) {
			const tiles = findUpClose(this.ground, start, goal);

			if (tiles !== undefined) {
				return tiles;
			}
		}

		if (shared !== undefined) {
			shared.reach(area, () => findAreas(this.ground, area, this.ground.areaAt(...shared.goal)));

			const tiles = shared.follow(start, (tile) => isNear(tile, goal));
			const rest = findUpClose(this.ground, tiles.at(-1), goal);

			if (rest !== undefined) {
				this.keep(shared);

				return [...tiles, ...rest.slice(1)];
			}
		}

		const field = new FlowField(this.ground, goal);

		field.reach(area, () => areas);
		this.keep(field);

		return field.follow(start, () => false);
	}

	private keep(field: FlowField) {
		const at = this.fields.indexOf(field);

		if (at !== -1) {
			this.fields.splice(at, 1);
		}

		this.fields.unshift(field);
		this.fields.length = Math.min(this.fields.length, KEPT);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Ground, groundOf } = await import("./ground");
	const { FP, run } = await import("./simulation");

	// walks it a tick at a time, as whoever checks a unit does, and says where it ends and how far it went
	function walk(ground: Ground, from: Place, to: Place) {
		let body: Body = { ...from };
		let far = 0;

		for (const { x, y } of new Ways(ground).find(from, to)) {
			body.move = {
				"at": 0,
				"x": x,
				"y": y,
				"speed": 120
			};

			while (body.move !== undefined) {
				const before = body;

				body = run(before, [], 0, 1);
				far += distance(body.x - before.x, body.y - before.y) / (ground.tile * FP);
				assert.ok(ground.canStand(body), `stood in something at ${String(body.x)}, ${String(body.y)}`);
			}
		}

		return { "far": far, "tile": ground.tileAt(body), "x": body.x, "y": body.y };
	}

	// through a gap of one tile, out of a pocket, and between two that touch at their corners
	const walls = groundOf([
		"..........#.........",
		"..........#.........",
		".#####....#.........",
		".....#....#.........",
		".....#..............",
		".....#....#.........",
		".#####....#.........",
		"..........#........#",
		"..........#.......#.",
		"..........#......#.."
	]);

	for (const [from, to] of [
		[[2, 4], [16, 4]],
		[[2, 4], [7, 4]],
		[[16, 9], [2, 0]],
		[[18, 7], [19, 8]],
		[[17, 7], [19, 9]]
	]) {
		assert.deepEqual(walk(walls, walls.middleOf(from[0], from[1]), walls.middleOf(to[0], to[1])).tile, to);
	}

	// not to a tile's middle, but to where it's sent
	const aside = { "x": walls.middleOf(16, 1).x + 9 * FP, "y": walls.middleOf(16, 1).y - 13 * FP };
	const { x, y } = walk(walls, { "x": walls.middleOf(2, 4).x - 7 * FP, "y": walls.middleOf(2, 4).y }, aside);

	assert.deepEqual({ "x": x, "y": y }, aside);

	// sent into something, or where there's no way in, it goes as near as it can
	const shut = groundOf([
		"........",
		"....####",
		"....#..#",
		"....####",
		"........"
	]);

	assert.deepEqual(walk(shut, shut.middleOf(0, 2), shut.middleOf(4, 2)).tile, [3, 2]);
	assert.deepEqual(walk(shut, shut.middleOf(0, 2), shut.middleOf(5, 2)).tile.toString(), "5,0");
	assert.deepEqual(walk(shut, shut.middleOf(5, 2), shut.middleOf(0, 2)).tile, [5, 2]);

	// across a map too big to look all over, round a wall 900 tiles long, by about the shortest way
	let looked = 0;
	const big = new Ground({ "height": 4096, "tilewidth": 64, "width": 4096 }, function(column, row) {
		looked += 1;

		return column === 2048 && row > 1500 && row < 2400;
	});
	const { far, tile } = walk(big, big.middleOf(1900, 2000), big.middleOf(2200, 2000));

	assert.deepEqual(tile, [2200, 2000]);
	assert.ok(far < 2 * Math.hypot(400, 152) * 1.1, `${String(Math.round(far))} tiles`);
	assert.ok(looked < 4096 * 4096 / 10, `${String(looked)} tiles looked at`);

	// the rest of a group goes by what the first worked out, each to a place of its own
	const group = new Ways(big);
	const asks = Array.from({ "length": 9 }, function(_, unit) {
		const [across, down] = [unit % 3, Math.floor(unit / 3)];
		const { areaAt } = big;
		let asked = 0;

		big.areaAt = function(column, row) {
			asked += 1;

			return areaAt.call(big, column, row);
		};

		const way = group.find(big.middleOf(1900 + across, 2000 + down), big.middleOf(2200 + across, 2000 + down));

		big.areaAt = areaAt;
		assert.deepEqual(way.at(-1), big.middleOf(2200 + across, 2000 + down));

		return asked;
	});

	assert.ok(Math.max(...asks.slice(1)) < asks[0] / 4, asks.join(", "));
}
