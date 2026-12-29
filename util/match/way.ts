import type { Ground } from "./ground";
import type { Body, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { apart, nearest } from "./ground";
import { distance, FP } from "./simulation";

// How far from where it's sent one goes instead, in tiles, when it can't stand there or get there.
const NEAR = 16;
// Within this many tiles of its own place one leaves the flow field for a search of its own, so a group shares a field.
const UP_CLOSE = 6;
// How far from its end that search looks, as the way round may lead away from it.
const LOOKED_OVER = 8;
// How much nearer than a tile two may come, in pixels, or the gap between two that stand corner to corner is a line
// nothing lands on.
export const SLACK = 4;
// How many fields are kept, the last ones used.
const KEPT = 16;
// (and how many ways between two areas)
const MOST_FOUND = 1024;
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

// Whether one can go straight there past those standing. One that's on another already may go, if it's away from it.
export function keepsOff(from: Place, to: Place, standing: Place[], room: number): boolean {
	return standing.every(function(each) {
		const near = nearest(from, to, each);

		return near >= room || (near >= apart(from, each) && apart(to, each) > near);
	});
}

function straighten(from: Place, places: Place[], canGo: (here: Place, there: Place) => boolean): Place[] {
	const way: Place[] = [];
	let here = from;
	let next = 0;

	while (next < places.length) {
		if (canGo(here, places.at(-1))) {
			next = places.length - 1;
		}

		// (in strides twice as long while they're clear, and half as long when they aren't)
		for (let stride = 1; stride >= 1;) {
			if (next + stride < places.length && canGo(here, places[next + stride])) {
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

// One side's ways: a flow field for distance and a search up close.
export class Ways {
	private readonly fields: FlowField[] = [];
	private readonly found = new Map<string, number[] | undefined>();
	private readonly ground: Ground;

	constructor(ground: Ground) {
		this.ground = ground;
	}

	// The nearest to where it's sent that it can get to and stand on, with nobody there. Everyone rests on a grid of
	// quarter tiles, a tile apart, so a group stands in rows.
	findPlace(from: Place, to: Place, taken: Place[]): Place | undefined {
		const { ground } = this;
		const wide = ground.tile * FP;
		const [x, y] = [to.x, to.y].map((each) => Math.round(each / (wide / 4)) * (wide / 4));
		const area = ground.areaAt(...ground.openTileAt(from));
		const canHave = (place: Place) => ground.canStand(place)
			&& taken.every((each) => apart(each, place) >= wide - SLACK * FP)
			&& this.areasBetween(area, ground.areaAt(...ground.openTileAt(place))) !== undefined;

		for (let ring = 0; ring <= NEAR; ring += 1) {
			const places: Place[] = [];

			for (let row = -ring; row <= ring; row += 1) {
				for (let column = -ring; column <= ring; column += Math.abs(row) === ring
					? 1
					: 2 * ring) {
					const place = { "x": x + column * wide, "y": y + row * wide };

					places.push(place, ground.middleOf(...ground.tileAt(place)));
				}
			}

			const place = places.sort((one, other) => distance(one.x - to.x, one.y - to.y) - distance(other.x - to.x, other.y - to.y)).find(canHave);

			if (place !== undefined) {
				return place;
			}
		}

		return undefined;
	}

	// The places to go straight to, one after another, to one that findPlace found.
	find(from: Place, to: Place, standing: Place[] = []): Place[] {
		return this.canGo(from, to, standing)
			? [to].filter((place) => apart(place, from) > 0)
			: this.straighten(from, this.findPlaces(from, to, standing), standing);
	}

	straighten(from: Place, places: Place[], standing: Place[]): Place[] {
		return straighten(from, places, (here, there) => this.canGo(here, there, standing)).filter((place, index, way) => apart(place, way[index - 1] ?? from) > 0);
	}

	// In step with one that leads: as far from it all along as at the start, half as far where there isn't the room, and
	// where there's no room for that, where it goes itself.
	findBeside(lead: { "from": Place; "way": Place[] }, from: Place, to: Place, standing: Place[]): Place[] {
		const { ground } = this;
		const way: Place[] = [];
		let here = from;
		let last = lead.from;

		for (const place of lead.way.slice(0, -1)) {
			let next = this.placeBeside(here, place, { "x": from.x - lead.from.x, "y": from.y - lead.from.y });

			if (next === undefined && ground.canGo(here, last)) {
				way.push(last);
				next = place;
			}

			if (next === undefined) {
				break;
			}

			way.push(next);
			here = next;
			last = place;
		}

		return [...way, ...this.find(here, to, standing)];
	}

	private placeBeside(here: Place, place: Place, off: Place): Place | undefined {
		return [1, 0.5, 0].map((share) => ({ "x": place.x + Math.trunc(off.x * share), "y": place.y + Math.trunc(off.y * share) })).find((each) => this.ground.canStand(each) && this.ground.canGo(here, each));
	}

	// On a grid of quarter tiles, which all that's stood on is on, so what's clear at each of two side by side is clear
	// between them.
	findUpClose(from: Place, to: Place, standing: Place[]): Place[] | undefined {
		const { ground } = this;
		const quarter = ground.tile * FP / 4;
		const across = ground.across * 4 + 1;
		const room = (ground.tile - SLACK) * FP;
		const reach = LOOKED_OVER * ground.tile * FP;
		const near = standing.filter((each) => apart(each, to) < 2 * reach + room);
		// (whether it can be stood on, and whether someone's too near it, once for each)
		const known = new Map<number, { "open": boolean; "tight": boolean }>();
		const [start, end] = [-1, -2];
		const placeOf = (at: number): Place => (at === start
			? from
			: at === end
				? to
				: { "x": at % across * quarter, "y": Math.floor(at / across) * quarter });
		const between = (one: Place, other: Place) => {
			const [low, high] = [Math.abs(one.x - other.x), Math.abs(one.y - other.y)].sort((left, right) => left - right);

			return high * STRAIGHT + low * (DIAGONAL - STRAIGHT);
		};

		function beside(at: number): number[] {
			const place = placeOf(at);
			const next: number[] = [];

			for (let row = Math.ceil(place.y / quarter) - 1; row <= Math.floor(place.y / quarter) + 1; row += 1) {
				for (let column = Math.ceil(place.x / quarter) - 1; column <= Math.floor(place.x / quarter) + 1; column += 1) {
					const each = row * across + column;
					const there = { "x": column * quarter, "y": row * quarter };

					if (Math.max(Math.abs(there.x - to.x), Math.abs(there.y - to.y)) <= reach) {
						if (!known.has(each)) {
							known.set(each, { "open": ground.canStand(there), "tight": near.some((other) => apart(other, there) < room) });
						}

						const { open, tight } = known.get(each);

						if (open && ((!tight && at !== start) || keepsOff(place, there, near, room)) && (at !== start || ground.canGo(from, there))) {
							next.push(each);
						}
					}
				}
			}

			if (Math.max(Math.abs(place.x - to.x), Math.abs(place.y - to.y)) <= quarter && ground.canGo(place, to) && keepsOff(place, to, near, room)) {
				next.push(end);
			}

			return next;
		}

		return search(start, end, beside, (at, next) => between(placeOf(at), placeOf(next)), (at) => between(placeOf(at), to))?.slice(1).map(placeOf);
	}

	private findPlaces(from: Place, to: Place, standing: Place[]): Place[] {
		const { ground } = this;
		const [start, goal] = [from, to].map((place) => ground.openTileAt(place));
		const area = ground.areaAt(...start);
		const middle = (tile: Tile) => ground.middleOf(...tile);
		// (past those standing, or as if they weren't, for when they've moved on)
		const upClose = (here: Place) => this.findUpClose(here, to, standing) ?? this.findUpClose(here, to, []);
		const shared = this.fields.find((field) => isNear(field.goal, goal));
		const near = isNear(start, goal)
			? upClose(from)
			: undefined;

		if (near !== undefined) {
			return near;
		}

		if (shared !== undefined) {
			shared.reach(area, () => this.areasBetween(area, ground.areaAt(...shared.goal)));

			const places = shared.follow(start, (tile) => isNear(tile, goal)).map(middle);
			const rest = upClose(places.at(-1));

			if (rest !== undefined) {
				this.keep(shared);

				return [...places, ...rest];
			}
		}

		const field = new FlowField(ground, goal);

		field.reach(area, () => this.areasBetween(area, ground.areaAt(...goal)));
		this.keep(field);

		return [...field.follow(start, () => false).map(middle), to];
	}

	private canGo(from: Place, to: Place, standing: Place[]): boolean {
		return this.ground.canGo(from, to) && keepsOff(from, to, standing, (this.ground.tile - SLACK) * FP);
	}

	private areasBetween(from: number, to: number): number[] | undefined {
		const key = `${String(from)} ${String(to)}`;

		if (!this.found.has(key)) {
			if (this.found.size >= MOST_FOUND) {
				this.found.clear();
			}

			this.found.set(key, from === 0 || to === 0
				? undefined
				: findAreas(this.ground, from, to));
		}

		return this.found.get(key);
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

		const ways = new Ways(ground);

		for (const { x, y } of ways.find(from, ways.findPlace(from, to, []))) {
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

	// not to a tile's middle, but to the quarter of one nearest where it's sent
	const aside = { "x": walls.middleOf(16, 1).x + 9 * FP, "y": walls.middleOf(16, 1).y - 13 * FP };
	const { x, y } = walk(walls, { "x": walls.middleOf(2, 4).x - 7 * FP, "y": walls.middleOf(2, 4).y }, aside);

	assert.deepEqual({ "x": x, "y": y }, { "x": walls.middleOf(16, 1).x + 16 * FP, "y": walls.middleOf(16, 1).y - 16 * FP });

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
