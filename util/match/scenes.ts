import type { Fault } from "./stuck";
import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { groundOf } from "./ground";
import { OwnSide } from "./sides";
import { distance, FP, TICK } from "./simulation";
import { Watcher } from "./stuck";

type Tile = [column: number, row: number];

export interface Order { "at": number; "side"?: number; "units": number[]; "to": Tile }

// Where # blocks, whose units start where, and what they're told when, in ticks.
export interface Scene { "name": string; "map": string[]; "sides": Tile[][]; "orders": Order[]; "ticks": number }

const SPEED = 120;
const SIGHT = 4;

const rows = (across: number, down: number, blocks = (column: number, row: number) => false) => Array.from({ "length": down }, (_, row) => Array.from({ "length": across }, (__, column) => (blocks(column, row)
	? "#"
	: ".")).join(""));
const block = ([left, top]: Tile, count: number, across: number) => Array.from({ "length": count }, (_, index): Tile => [left + index % across, top + Math.floor(index / across)]);
const every = (count: number, from = 0) => Array.from({ "length": count }, (_, index) => from + index);

const wall = rows(20, 12, (column, row) => column === 10 && row !== 6);

// From 0 up to 1, and nothing like its neighbours'.
function scattered(column: number, row: number, seed: number) {
	const mixed = Math.imul(column ^ Math.imul(row ^ Math.imul(seed, 0xC2B2AE35), 0x9E3779B1), 0x85EBCA6B);

	return (Math.imul(mixed ^ mixed >>> 15, 0xC2B2AE35) >>> 0) / 2 ** 32;
}

// The same each time for a seed: units near two corners of a wood, sent around where they are, and at each other.
function anywhere(seed: number): Scene {
	const PER_SIDE = 6;
	const ticks = 3000;
	const map = rows(48, 48, (column, row) => scattered(column, row, seed) > 0.85);
	const corners: Tile[] = [[9, 9], [38, 38]];
	const orders: Order[] = [];
	let last = seed;
	const pick = (count: number) => {
		last = Math.imul(last, 48271) >>> 0;

		return (last >>> 8) % count;
	};
	const openNear = ([column, row]: Tile, by: number, but: Tile[] = []): Tile => {
		for (;;) {
			const to: Tile = [column - by + pick(2 * by + 1), row - by + pick(2 * by + 1)];

			if (map[to[1]]?.[to[0]] === "." && !but.some((each) => each.join(" ") === to.join(" "))) {
				return to;
			}
		}
	};
	const sides = corners.map(function(corner) {
		const starts: Tile[] = [];

		while (starts.length < PER_SIDE) {
			starts.push(openNear(corner, 3, starts));
		}

		return starts;
	});

	for (let at = 5; at < ticks - 900; at += 20 + pick(50)) {
		const side = pick(2);
		const units = every(PER_SIDE).filter(() => pick(5) < 3);

		orders.push({
			"at": at,
			"side": side,
			"units": units.length > 0
				? units
				: [0],
			"to": openNear(corners[pick(4) === 0
				? 1 - side
				: side], 9)
		});
	}

	return {
		"name": `anywhere, ${String(seed)}`,
		"map": map,
		"sides": sides,
		"orders": orders,
		"ticks": ticks
	};
}

export const scenes: Scene[] = [
	...([
		["south", [2, 0], [2, 4]],
		["north", [2, 4], [2, 0]],
		["east", [0, 2], [4, 2]],
		["west", [4, 2], [0, 2]],
		["southeast", [0, 0], [4, 4]],
		["northwest", [4, 4], [0, 0]],
		["southwest", [4, 0], [0, 4]],
		["northeast", [0, 4], [4, 0]]
	] as [string, Tile, Tile][]).map(([name, from, to]): Scene => ({
		"name": name,
		"map": rows(5, 5),
		"sides": [[from]],
		"orders": [{ "at": 1, "units": [0], "to": to }],
		"ticks": 100
	})),
	// between two that stand corner to corner
	...([
		["northeast", [0, 4], [4, 0], [[3, 2], [2, 1]]],
		["southeast", [0, 0], [4, 4], [[3, 2], [2, 3]]],
		["southwest", [4, 0], [0, 4], [[1, 2], [2, 3]]],
		["northwest", [4, 4], [0, 0], [[1, 2], [2, 1]]]
	] as [string, Tile, Tile, Tile[]][]).map(([name, from, to, flank]): Scene => ({
		"name": `a gap ${name}`,
		"map": rows(5, 5),
		"sides": [[from, ...flank]],
		"orders": [{ "at": 1, "units": [0], "to": to }],
		"ticks": 200
	})),
	{
		"name": "across the open",
		"map": rows(24, 16),
		"sides": [block([1, 6], 9, 3)],
		"orders": [{ "at": 1, "units": every(9), "to": [20, 8] }],
		"ticks": 400
	},
	{
		"name": "sent again and again",
		"map": rows(24, 16),
		"sides": [block([1, 6], 9, 3)],
		"orders": [
			{ "at": 1, "units": every(9), "to": [20, 8] },
			{ "at": 200, "units": every(9), "to": [20, 8] },
			{ "at": 260, "units": every(5), "to": [4, 2] },
			{ "at": 262, "units": every(4, 5), "to": [12, 8] },
			{ "at": 420, "units": every(9), "to": [2, 2] }
		],
		"ticks": 1200
	},
	{
		"name": "closing up",
		"map": rows(24, 24),
		"sides": [[[1, 1], [22, 2], [3, 21], [20, 20]]],
		"orders": [{ "at": 1, "units": every(4), "to": [12, 12] }],
		"ticks": 600
	},
	{
		"name": "a gap of one tile",
		"map": wall,
		"sides": [block([2, 4], 6, 3)],
		"orders": [{ "at": 1, "units": every(6), "to": [16, 6] }],
		"ticks": 600
	},
	{
		"name": "a gap of one tile, and back",
		"map": wall,
		"sides": [block([2, 4], 6, 3)],
		"orders": [
			{ "at": 1, "units": every(6), "to": [16, 6] },
			{ "at": 350, "units": every(6), "to": [3, 2] },
			{ "at": 500, "units": every(3), "to": [17, 10] }
		],
		"ticks": 1200
	},
	{
		"name": "two groups head on",
		"map": wall,
		"sides": [[...block([2, 4], 6, 3), ...block([15, 5], 6, 3)]],
		"orders": [{ "at": 1, "units": every(6), "to": [16, 6] }, { "at": 1, "units": every(6, 6), "to": [3, 6] }],
		"ticks": 1500
	},
	{
		"name": "two sides head on",
		"map": wall,
		"sides": [block([2, 4], 6, 3), block([15, 5], 6, 3)],
		"orders": [{ "at": 1, "units": every(6), "to": [16, 6] }, { "at": 1, "side": 1, "units": every(6), "to": [3, 6] }],
		"ticks": 1500
	},
	{
		"name": "a gap that's plugged",
		"map": wall,
		"sides": [[[3, 6], [10, 6]]],
		"orders": [{ "at": 1, "units": [0], "to": [16, 6] }],
		"ticks": 1200
	},
	// (three by three, as a barracks is)
	{
		"name": "around a building",
		"map": rows(16, 12, (column, row) => column >= 6 && column < 9 && row >= 4 && row < 7),
		"sides": [block([1, 4], 6, 2)],
		"orders": [{ "at": 1, "units": every(6), "to": [13, 5] }, { "at": 300, "units": every(6), "to": [1, 10] }],
		"ticks": 700
	},
	{
		"name": "the long way round",
		"map": rows(12, 30, (column, row) => column === 6 && row < 29),
		"sides": [[[5, 2]]],
		"orders": [{ "at": 1, "units": [0], "to": [7, 2] }],
		"ticks": 1000
	},
	{
		"name": "around a row",
		"map": rows(20, 12),
		"sides": [[[3, 5], ...block([10, 1], 9, 1)]],
		"orders": [{ "at": 1, "units": [0], "to": [16, 5] }],
		"ticks": 400
	},
	{
		"name": "a place that's taken",
		"map": rows(20, 12),
		"sides": [[[3, 5], [16, 5]]],
		"orders": [{ "at": 1, "units": [0], "to": [16, 5] }],
		"ticks": 400
	},
	{
		"name": "one place for eight",
		"map": rows(20, 12),
		"sides": [block([2, 2], 8, 4)],
		"orders": every(8).map((each) => ({ "at": 1 + each, "units": [each], "to": [14, 6] })),
		"ticks": 600
	},
	{
		"name": "one place for two sides",
		"map": rows(20, 12),
		"sides": [[[3, 5]], [[14, 9]]],
		"orders": [{ "at": 1, "units": [0], "to": [16, 5] }, { "at": 1, "side": 1, "units": [0], "to": [16, 5] }],
		"ticks": 400
	},
	anywhere(1),
	anywhere(2),
	anywhere(3)
];

// Every side of a scene at once, which no page of a match has. Each sees the others' as a match would show them.
export class Playing {
	readonly faults = new Map<string, Fault>();
	readonly ground;
	readonly scene: Scene;
	tick = 0;

	private readonly limits;
	private readonly watchers: Watcher[];
	private sides: OwnSide[];

	constructor(scene: Scene) {
		this.scene = scene;
		this.ground = groundOf(scene.map);
		this.limits = {
			"ground": this.ground,
			"sight": SIGHT,
			"speed": SPEED
		};
		this.sides = scene.sides.map((starts) => new OwnSide(starts.map((start) => this.ground.middleOf(...start)), this.limits));
		this.watchers = scene.sides.map(() => new Watcher(this.ground.tile));
	}

	get units() {
		return this.sides.map((side) => side.state.units);
	}

	get over(): boolean {
		return this.tick >= this.scene.ticks;
	}

	step() {
		this.tick += 1;

		for (const { at, side = 0, to, units } of this.scene.orders) {
			if (at === this.tick) {
				this.sides[side].send(units, this.ground.middleOf(...to), SPEED, this.inSightOf(side));
			}
		}

		for (const [index, side] of this.sides.entries()) {
			side.advance(TICK, this.inSightOf(index));

			for (const [unit, fault] of this.watchers[index].look(side.state.units, this.inSightOf(index))) {
				this.faults.set(`${String(index)} ${String(unit)}`, fault);
			}
		}
	}

	// As a page that reloads does.
	reload() {
		this.sides = this.sides.map((side) => new OwnSide([], this.limits, JSON.parse(JSON.stringify(side.state))));
	}

	// The others' that are standing.
	private inSightOf(index: number) {
		const eyes = this.sides[index].places().map((place) => this.ground.tileAt(place));

		return this.units.filter((_, side) => side !== index).flat().filter(({ way }) => way.length === 0).map(({ body }) => body).filter((body) => {
			const [column, row] = this.ground.tileAt(body);

			return eyes.some((eye) => distance(eye[0] - column, eye[1] - row) <= SIGHT);
		});
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { apart } = await import("./ground");
	const { SLACK } = await import("./way");
	const { CHECK } = await import("./history");
	const { OtherSide } = await import("./sides");
	const { run } = await import("./simulation");

	// Holds each unit all along to what its side is for, and says where they end.
	function play(scene: Scene, reloadEvery = Infinity) {
		const { name, ticks } = scene;
		const playing = new Playing(scene);
		const { ground } = playing;
		const quarter = ground.tile * FP / 4;
		// (a pixel to spare, as march.ts plans with)
		const room = (ground.tile - SLACK - 1) * FP;
		const starts = playing.units.flat().map(({ body }) => body);
		const been: string[][] = [];
		let nearest = Infinity;
		let arrived = 0;

		while (!playing.over) {
			playing.step();

			const units = playing.units.flat();

			for (const [index, { body, way }] of units.entries()) {
				assert.ok(ground.canStand(body), `${name}: ${String(index)} stood in something at ${String(playing.tick)}`);

				for (const other of units.slice(0, index)) {
					const between = apart(body, other.body);

					nearest = Math.min(nearest, between);
					assert.ok(way.length > 0 || other.way.length > 0 || between >= room, `${name}: ${String(index)} stands on another at ${String(playing.tick)}`);
				}
			}

			if (units.some(({ way }) => way.length > 0)) {
				arrived = playing.tick;
			}

			been.push(units.map(({ body }) => `${String(body.x)} ${String(body.y)}`));

			if (playing.tick % reloadEvery === 0) {
				playing.reload();
			}
		}

		for (const [index, { body, moves, way }] of playing.units.flat().entries()) {
			assert.equal(way.length, 0, `${name}: ${String(index)} never got anywhere`);
			assert.ok(body.x % quarter === 0 && body.y % quarter === 0, `${name}: ${String(index)} is off the grid`);

			// what it did is its moves and nothing else, as whoever checks it has only them
			run(starts[index], moves, 0, ticks, function(tick, { x, y }) {
				assert.equal(`${String(x)} ${String(y)}`, been[tick - 1][index], `${name}: ${String(index)} moved some other way at ${String(tick)}`);
			});
		}

		return {
			"arrived": arrived,
			"faults": [...new Set(playing.faults.values())].sort(),
			"nearest": nearest / FP,
			"tiles": playing.units.flat().map(({ body }) => ground.tileAt(body).join(" "))
		};
	}

	// What each comes to besides, and what's known to go wrong in it: two groups of one side that meet in a gap are held
	// up for a while, one stops short where the others stand in the only way, and one goes around them one way, and back,
	// and then the other.
	const expected: Record<string, (played: ReturnType<typeof play>) => void> = {
		"across the open": function({ nearest, tiles }) {
			assert.deepEqual(tiles, block([19, 7], 9, 3).map((tile) => tile.join(" ")));
			assert.ok(nearest >= 63, String(nearest));
		},
		"closing up": ({ tiles }) => { assert.deepEqual(new Set(tiles), new Set(["12 12", "12 13", "13 12", "13 13"])); },
		"a gap of one tile": ({ tiles }) => { assert.ok(tiles.every((tile) => Number(tile.split(" ")[0]) > 10), tiles.join()); },
		// (13 tiles at 120 pixels a second, and no waiting about beside it)
		"a place that's taken": ({ arrived }) => { assert.ok(arrived < 13 * 64 / 6 + 10, String(arrived)); },
		"a gap that's plugged": ({ tiles }) => { assert.match(tiles[0], /^9 /); }
	};
	const known: Record<string, Fault[]> = {
		"a gap that's plugged": ["stopped short"],
		"anywhere, 1": ["stopped short"],
		"anywhere, 3": ["no nearer"],
		"two groups head on": ["no nearer", "piled up"]
	};
	const goesAround = new Set(["a gap that's plugged", "a place that's taken", "around a row", "one place for two sides"]);
	// Two pages of a match, each with its own side and what it's shown of the other's, held to where the units really are.
	// `lost` of the messages never come, as many come twice, and any may come up to 3 ticks late, until `healsAt`.
	async function meet({ name, map, orders, sides, ticks }: Scene, lost = 0, healsAt = 0) {
		const ground = groundOf(map);
		const limits = { "ground": ground, "sight": SIGHT, "speed": SPEED };
		const starts = sides.map((side) => side.map((start) => ground.middleOf(...start)));
		const own = starts.map((each) => new OwnSide(each, limits));
		let time = 0;
		const seen = [1, 0].map((other, page) => new OtherSide(starts[other], limits, own[page], {
			"now": () => time,
			"real": () => time,
			"speed": () => 1
		}));
		const truth: Place[][][] = [[], []];
		const posts: { "at": number; "to": number; "topic": string; "message": any }[] = [];
		const count = { "looks": 0, "looksSinceHealed": 0, "shown": 0, "lost": 0 };
		let last = 1;
		const chance = () => {
			last = Math.imul(last, 48271) >>> 0;

			return (last >>> 8) / 2 ** 24;
		};
		const post = (to: number, topic: string, message: unknown) => {
			const faulty = time / TICK < healsAt;

			if (message === undefined) {
				return;
			}

			for (let copy = faulty && chance() < lost ? 2 : 1; copy > 0; copy -= 1) {
				if (faulty && chance() < lost) {
					count.lost += 1;
				} else {
					posts.push({
						"at": time / TICK + (faulty
							? Math.floor(chance() * 4)
							: 0),
						"to": to,
						"topic": topic,
						"message": JSON.stringify(message)
					});
				}
			}
		};
		const inSight = (page: number, place: Place) => own[page].places().some(function(eye) {
			const [from, to] = [ground.tileAt(eye), ground.tileAt(place)];

			return distance(from[0] - to[0], from[1] - to[1]) <= SIGHT;
		});
		const hear = {
			"look": async (page, look) => { post(1 - page, "sealed", await own[page].answerLook("other", look)); },
			"sealed": async (page, sealed) => { post(1 - page, "seen", await seen[page].hearSealed(sealed)); },
			"seen": async (page, each) => { post(1 - page, "shown", await own[page].answerSeen("other", each, sides[1 - page].length)); },
			"shown": async function(page, shown) {
				if (await seen[page].hearShown(shown) === undefined) {
					return;
				}

				assert.equal(seen[page].fault, undefined, `${name}: an honest side is called a cheat at ${String(time / TICK)}`);

				const really = truth[1 - page][shown.check];

				count.looks += 1;
				count.shown += shown.units.length;

				for (const { unit } of shown.units) {
					const { x, y } = seen[page].state.units[unit].body;

					assert.deepEqual({ "x": x, "y": y }, really[unit], `${name}: ${String(unit)} is seen elsewhere than it is at ${String(time / TICK)}`);
				}

				// all that's in sight and nothing else, where nothing came late
				if (time / TICK >= healsAt + 60) {
					count.looksSinceHealed += 1;
					assert.deepEqual(shown.units.map(({ unit }) => unit), really.flatMap((place, unit) => (inSight(page, place)
						? [unit]
						: [])), `${name}: what's in sight at ${String(time / TICK)}`);
				}
			}
		};

		for (let tick = 1; tick <= ticks; tick += 1) {
			time = tick * TICK;

			for (const { at, side = 0, to, units } of orders) {
				if (at === tick) {
					own[side].send(units, ground.middleOf(...to), SPEED, seen[side].standing());
				}
			}

			for (const [page, side] of own.entries()) {
				side.advance(TICK, seen[page].standing());

				if (tick % CHECK === 0) {
					truth[page][tick / CHECK] = side.places().map(({ x, y }) => ({ "x": x, "y": y }));
				}
			}

			for (const [page, each] of seen.entries()) {
				post(1 - page, "look", each.look());
			}

			for (let index = 0; index < posts.length;) {
				if (posts[index].at <= tick) {
					const [{ message, to, topic }] = posts.splice(index, 1);

					await hear[topic](to, JSON.parse(message));
					index = 0;
				} else {
					index += 1;
				}
			}

			for (const [page, each] of seen.entries()) {

				// between looks, one that has turned is still about where it's thought to be
				if (tick >= healsAt + 60) {
					for (const [unit, place] of each.places().entries()) {
						const { x, y } = own[1 - page].places()[unit];

						assert.ok(place === undefined || apart(place, { "x": x, "y": y }) < ground.tile * FP * 1.5, `${name}: ${String(unit)} is thought to be elsewhere at ${String(tick)}`);
					}
				}
			}
		}

		return count;
	}

	const met = performance.now();
	let shown = 0;

	// (not the whole of the long ones: what's in sight is asked in secret, which takes 12 ms a look)
	for (const scene of scenes.filter(({ sides }) => sides.length === 2).map((each) => ({ ...each, "ticks": Math.min(each.ticks, 700) }))) {
		const clean = await meet(scene);
		const faulty = await meet(scene, 0.2, scene.ticks / 2);

		if (process.env["SHOW"] !== undefined) {
			console.log(scene.name, JSON.stringify(clean), JSON.stringify(faulty), Math.round(performance.now() - met), "ms");
		}

		assert.ok(faulty.lost > 0 && faulty.looksSinceHealed > 0, scene.name);
		shown += clean.shown;
	}

	assert.ok(shown > 0);

	const began = performance.now();
	let ticks = 0;

	for (const scene of scenes) {
		// (a page that reloads may choose other ways than one that doesn't, and gets there too)
		for (const reloadEvery of [Infinity, 7]) {
			const played = play(scene, reloadEvery);

			ticks += scene.ticks;
			assert.deepEqual(played.faults.filter((fault) => !known[scene.name]?.includes(fault)), [], scene.name);
			assert.ok(!goesAround.has(scene.name) || played.nearest >= 59, `${scene.name}: ${String(played.nearest)}`);

			if (scene.orders.length === 1 && scene.sides.flat().length <= 3 && !goesAround.has(scene.name)) {
				assert.equal(played.tiles[0], scene.orders[0].to.join(" "), scene.name);
			}

			expected[scene.name]?.(played);
		}
	}

	console.log(`${String(ticks)} ticks, at ${String(Math.round(ticks * TICK / (performance.now() - began)))} times the speed they're played at`);
}
