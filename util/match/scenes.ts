import type { Near } from "./border";
import type { Ground } from "./ground";
import type { Limits } from "./history";
import type { Standing } from "./shape";
import type { Start } from "./sides";
import type { Place } from "./simulation";
import type { Fault } from "./stuck";
import { isEntry } from "@brianjenkins94/util/env";
import { groundOf } from "./ground";
import { CHECK } from "./history";
import { gap, octagon } from "./shape";
import { OwnSide } from "./sides";
import { distance, FP, isStill, TICK } from "./simulation";
import { Watcher } from "./stuck";

type Tile = [column: number, row: number, kind?: string];

// (to stop, if it isn't said where to)
export interface Order { "at": number; "side"?: number; "units": number[]; "to"?: Tile; "isNext"?: boolean }

// Where # blocks, whose units start where, and what they're told when, in ticks.
export interface Scene { "name": string; "map": string[]; "sides": Tile[][]; "orders": Order[]; "ticks": number }

export const kinds: Limits["kinds"] = {
	"walker": {
		"speed": 120,
		"sight": 4,
		"shape": octagon(64)
	},
	"rider": {
		"speed": 160,
		"sight": 5,
		"shape": octagon(64)
	},
	// (two tiles wide, with half of one off its corners)
	"wagon": {
		"speed": 80,
		"sight": 4,
		"shape": octagon(128, 128, 32)
	}
};

function rows(across: number, down: number, blocks = (column: number, row: number) => false) {
	return Array.from({ "length": down }, (_, row) => Array.from({ "length": across }, (__, column) => (blocks(column, row)
		? "#"
		: ".")).join(""));
}

const block = ([left, top]:Tile, count: number, across: number) => Array.from({ "length": count }, (_, index): Tile => [left + index % across, top + Math.floor(index / across)]);
const every = (count: number, from = 0) => Array.from({ "length": count }, (_, index) => from + index);

const wall = rows(20, 12, (column, row) => column === 10 && row !== 6);

// From 0 up to 1, and nothing like its neighbours'.
function scattered(column: number, row: number, seed: number) {
	const mixed = Math.imul(column ^ Math.imul(row ^ Math.imul(seed, 0xC2B2AE35), 0x9E3779B1), 0x85EBCA6B);

	return (Math.imul(mixed ^ mixed >>> 15, 0xC2B2AE35) >>> 0) / 2 ** 32;
}

// (a wide one stands where tiles meet, at the top left of the one it's put in)
function standingAt([column, row, kind = "walker"]:Tile, ground: Ground): Standing {
	const { shape } = kinds[kind];

	return {
		...ground.fitting(shape).middleOf(column, row),
		"shape": shape
	};
}

// The same each time for a seed: units near two corners of a wood, sent around where they are, and at each other.
function anywhere(seed: number, mixed: string[] = [], trees = 0.15): Scene {
	const PER_SIDE = 6;
	const ticks = 3000;
	const map = rows(48, 48, (column, row) => scattered(column, row, seed) > 1 - trees);
	const ground = groundOf(map);
	const corners: Tile[] = [
		[9, 9],
		[38, 38]
	];
	const orders: Order[] = [];
	let last = seed;
	const pick = (count: number) => {
		last = Math.imul(last, 48271) >>> 0;

		return (last >>> 8) % count;
	};

	const openNear = ([column, row]:Tile, by: number, canHave = (_: Tile) => true): Tile => {
		for (;;) {
			const to: Tile = [column - by + pick(2 * by + 1), row - by + pick(2 * by + 1)];

			if (map[to[1]]?.[to[0]] === "." && canHave(to)) {
				return to;
			}
		}
	};

	const sides = corners.map(function(corner) {
		const starts: Tile[] = [];

		while (starts.length < PER_SIDE) {
			const kind = mixed[starts.length] ?? "walker";
			const [column, row] = openNear(corner, 3, function([across, down]) {
				const start = standingAt([across, down, kind], ground);

				return ground.fitting(start.shape).canStand(start) && starts.every((each) => gap(standingAt(each, ground), start) >= 0);
			});

			starts.push([column, row, kind]);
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
		"name": `anywhere, ${String(seed)}${mixed.length > 0
			? ", mixed"
			: ""}`,
		"map": map,
		"sides": sides,
		"orders": orders,
		"ticks": ticks
	};
}

export const scenes: Scene[] = [
	...([
		[
			"south",
			[2, 0],
			[2, 4]
		],
		[
			"north",
			[2, 4],
			[2, 0]
		],
		[
			"east",
			[0, 2],
			[4, 2]
		],
		[
			"west",
			[4, 2],
			[0, 2]
		],
		[
			"southeast",
			[0, 0],
			[4, 4]
		],
		[
			"northwest",
			[4, 4],
			[0, 0]
		],
		[
			"southwest",
			[4, 0],
			[0, 4]
		],
		[
			"northeast",
			[0, 4],
			[4, 0]
		]
	] as [string, Tile, Tile][]).map(([name, from, to]): Scene => ({
		"name": name,
		"map": rows(5, 5),
		"sides": [
			[from]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": to
			}
		],
		"ticks": 100
	})),
	// between two that stand corner to corner
	...([
		[
			"northeast",
			[0, 4],
			[4, 0],
			[
				[3, 2],
				[2, 1]
			]
		],
		[
			"southeast",
			[0, 0],
			[4, 4],
			[
				[3, 2],
				[2, 3]
			]
		],
		[
			"southwest",
			[4, 0],
			[0, 4],
			[
				[1, 2],
				[2, 3]
			]
		],
		[
			"northwest",
			[4, 4],
			[0, 0],
			[
				[1, 2],
				[2, 1]
			]
		]
	] as [string, Tile, Tile, Tile[]][]).map(([name, from, to, flank]): Scene => ({
		"name": `a gap ${name}`,
		"map": rows(5, 5),
		"sides": [
			[from, ...flank]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": to
			}
		],
		"ticks": 200
	})),
	{
		"name": "across the open",
		"map": rows(24, 16),
		"sides": [
			block([1, 6], 9, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(9),
				"to": [20, 8]
			}
		],
		"ticks": 400
	},
	// one that's shut in, and three who can't all have their own places where they're sent
	{
		"name": "one that's shut in",
		"map": rows(20, 12, (column, row) => (column >= 3 && column <= 5 && row >= 3 && row <= 5 && !(column === 4 && row === 4)) || (column >= 14 && row >= 7)),
		"sides": [
			[
				[4, 4],
				[2, 2],
				[2, 4],
				[2, 6]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(4),
				"to": [14, 6]
			}
		],
		"ticks": 500
	},
	// (a little right of the middle of a tile, and further below it)
	{
		"name": "between tiles",
		"map": rows(20, 12),
		"sides": [
			block([2, 4], 6, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [14.25, 6.4]
			}
		],
		"ticks": 400
	},
	{
		"name": "sent again and again",
		"map": rows(24, 16),
		"sides": [
			block([1, 6], 9, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(9),
				"to": [20, 8]
			},
			{
				"at": 200,
				"units": every(9),
				"to": [20, 8]
			},
			{
				"at": 260,
				"units": every(5),
				"to": [4, 2]
			},
			{
				"at": 262,
				"units": every(4, 5),
				"to": [12, 8]
			},
			{
				"at": 420,
				"units": every(9),
				"to": [2, 2]
			}
		],
		"ticks": 1200
	},
	{
		"name": "there, and then there",
		"map": rows(24, 16),
		"sides": [
			block([1, 6], 9, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(9),
				"to": [18, 8]
			},
			...([
				[18, 13],
				[2, 13]
			] as Tile[]).map((to) => ({
				"at": 2,
				"units": every(9),
				"to": to,
				"isNext": true
			}))
		],
		"ticks": 600
	},
	{
		"name": "stopped on the way",
		"map": rows(24, 16),
		"sides": [
			block([1, 6], 9, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(9),
				"to": [20, 8]
			},
			{
				"at": 2,
				"units": every(9),
				"to": [4, 2],
				"isNext": true
			},
			{
				"at": 100,
				"units": every(9)
			}
		],
		"ticks": 300
	},
	{
		"name": "through a gap and back, and stopped in it",
		"map": wall,
		"sides": [
			block([2, 4], 6, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [16, 6]
			},
			{
				"at": 2,
				"units": every(6),
				"to": [3, 2],
				"isNext": true
			},
			{
				"at": 130,
				"units": every(6)
			},
			{
				"at": 200,
				"units": every(3),
				"to": [17, 10]
			},
			{
				"at": 201,
				"units": every(3),
				"to": [3, 9],
				"isNext": true
			}
		],
		"ticks": 1200
	},
	{
		"name": "closing up",
		"map": rows(24, 24),
		"sides": [
			[
				[1, 1],
				[22, 2],
				[3, 21],
				[20, 20]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(4),
				"to": [12, 12]
			}
		],
		"ticks": 600
	},
	// (none of it seen until they're near: in they go, and out again)
	{
		"name": "a bay nobody has seen",
		"map": rows(40, 24, (column, row) => (column === 24 && row >= 4 && row <= 19) || ((row === 4 || row === 19) && column >= 14 && column <= 24)),
		"sides": [
			block([2, 10], 6, 2)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [35, 11]
			},
			{
				"at": 800,
				"units": every(6),
				"to": [3, 11]
			}
		],
		"ticks": 1400
	},
	{
		"name": "into a lake nobody has seen",
		"map": rows(40, 40, (column, row) => distance(column - 20, row - 20) < 9),
		"sides": [
			block([2, 20], 6, 2)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [20, 20]
			}
		],
		"ticks": 900
	},
	{
		"name": "a gap of one tile",
		"map": wall,
		"sides": [
			block([2, 4], 6, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [16, 6]
			}
		],
		"ticks": 600
	},
	{
		"name": "a gap of one tile, and back",
		"map": wall,
		"sides": [
			block([2, 4], 6, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [16, 6]
			},
			{
				"at": 350,
				"units": every(6),
				"to": [3, 2]
			},
			{
				"at": 500,
				"units": every(3),
				"to": [17, 10]
			}
		],
		"ticks": 1200
	},
	{
		"name": "two groups head on",
		"map": wall,
		"sides": [
			[
				...block([2, 4], 6, 3),
				...block([15, 5], 6, 3)
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [16, 6]
			},
			{
				"at": 1,
				"units": every(6, 6),
				"to": [3, 6]
			}
		],
		"ticks": 1500
	},
	// (the first to get there stand where the rest come out)
	{
		"name": "a narrow way out to where they're sent",
		"map": rows(40, 20, (column, row) => column >= 14 && column <= 24 && row !== 9),
		"sides": [
			block([5, 7], 24, 6)
		],
		"orders": [
			{
				"at": 1,
				"units": every(24),
				"to": [27, 9]
			}
		],
		"ticks": 1200
	},
	// (as many as fill the ground before the gap on both sides)
	{
		"name": "two crowds head on",
		"map": rows(60, 24, (column, row) => column === 30 && row !== 8),
		"sides": [
			[
				...block([20, 6], 20, 5),
				...block([36, 6], 20, 5)
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(20),
				"to": [42, 9]
			},
			{
				"at": 1,
				"units": every(20, 20),
				"to": [18, 9]
			}
		],
		"ticks": 2500
	},
	{
		"name": "two sides head on",
		"map": wall,
		"sides": [
			block([2, 4], 6, 3),
			block([15, 5], 6, 3)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [16, 6]
			},
			{
				"at": 1,
				"side": 1,
				"units": every(6),
				"to": [3, 6]
			}
		],
		"ticks": 700
	},
	{
		"name": "two sides head on in the open",
		"map": rows(40, 24),
		"sides": [
			block([3, 9], 12, 4),
			block([31, 9], 12, 4)
		],
		"orders": [
			{
				"at": 1,
				"units": every(12),
				"to": [33, 10]
			},
			{
				"at": 1,
				"side": 1,
				"units": every(12),
				"to": [5, 10]
			}
		],
		"ticks": 1000
	},
	{
		"name": "two sides past each other, and back",
		"map": rows(30, 16),
		"sides": [
			block([3, 5], 6, 2),
			block([20, 6], 6, 2)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [22, 7]
			},
			{
				"at": 2,
				"units": every(6),
				"to": [6, 12],
				"isNext": true
			},
			{
				"at": 1,
				"side": 1,
				"units": every(6),
				"to": [6, 7]
			},
			{
				"at": 2,
				"side": 1,
				"units": every(6),
				"to": [24, 3],
				"isNext": true
			},
			{
				"at": 90,
				"side": 1,
				"units": every(2)
			}
		],
		"ticks": 1000
	},
	{
		"name": "a gap that's plugged",
		"map": wall,
		"sides": [
			[
				[3, 6],
				[10, 6]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [16, 6]
			}
		],
		"ticks": 1200
	},
	// (three by three, as a barracks is)
	{
		"name": "around a building",
		"map": rows(16, 12, (column, row) => column >= 6 && column < 9 && row >= 4 && row < 7),
		"sides": [
			block([1, 4], 6, 2)
		],
		"orders": [
			{
				"at": 1,
				"units": every(6),
				"to": [13, 5]
			},
			{
				"at": 300,
				"units": every(6),
				"to": [1, 10]
			}
		],
		"ticks": 700
	},
	{
		"name": "the long way round",
		"map": rows(12, 30, (column, row) => column === 6 && row < 29),
		"sides": [
			[
				[5, 2]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [7, 2]
			}
		],
		"ticks": 1000
	},
	{
		"name": "around a row",
		"map": rows(20, 12),
		"sides": [
			[
				[3, 5],
				...block([10, 1], 9, 1)
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [16, 5]
			}
		],
		"ticks": 400
	},
	{
		"name": "a place that's taken",
		"map": rows(20, 12),
		"sides": [
			[
				[3, 5],
				[16, 5]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [16, 5]
			}
		],
		"ticks": 400
	},
	{
		"name": "one place for eight",
		"map": rows(20, 12),
		"sides": [
			block([2, 2], 8, 4)
		],
		"orders": every(8).map((each) => ({
			"at": 1 + each,
			"units": [each],
			"to": [14, 6]
		})),
		"ticks": 600
	},
	{
		"name": "one place for two sides",
		"map": rows(20, 12),
		"sides": [
			[
				[3, 5]
			],
			[
				[14, 9]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [16, 5]
			},
			{
				"at": 1,
				"side": 1,
				"units": [0],
				"to": [16, 5]
			}
		],
		"ticks": 400
	},
	{
		"name": "a wide one, and a gap too narrow for it",
		"map": rows(20, 16, (column, row) => column === 10 && row !== 3 && row !== 11 && row !== 12),
		"sides": [
			[
				[3, 4, "wagon"],
				[3, 2]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [16, 3]
			},
			{
				"at": 1,
				"units": [1],
				"to": [17, 6]
			}
		],
		"ticks": 700
	},
	{
		"name": "a wide one around a row",
		"map": rows(24, 14),
		"sides": [
			[
				[3, 6, "wagon"],
				...block([11, 3], 6, 1)
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [20, 6]
			}
		],
		"ticks": 700
	},
	{
		"name": "three kinds together",
		"map": rows(30, 16),
		"sides": [
			[
				[2, 4, "rider"],
				[2, 6],
				[5, 5, "wagon"],
				[2, 8, "rider"],
				[5, 8]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(5),
				"to": [24, 8]
			}
		],
		"ticks": 500
	},
	{
		"name": "three kinds closing up",
		"map": rows(30, 16),
		"sides": [
			[
				[2, 4, "rider"],
				[2, 6],
				[5, 5, "wagon"],
				[2, 8, "rider"],
				[5, 8]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": every(5),
				"to": [16, 8]
			},
			{
				"at": 260,
				"units": every(5),
				"to": [16, 8]
			}
		],
		"ticks": 700
	},
	{
		"name": "a quick one behind a slow one",
		"map": rows(30, 9),
		"sides": [
			[
				[4, 4],
				[1, 4, "rider"]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0],
				"to": [25, 4]
			},
			{
				"at": 2,
				"units": [1],
				"to": [27, 4]
			}
		],
		"ticks": 500
	},
	anywhere(1),
	anywhere(2),
	anywhere(3),
	anywhere(4, [
		"rider",
		"walker",
		"wagon",
		"walker",
		"rider",
		"wagon"
	], 0.05)
];

function startsOf({ sides }: Scene, ground: Ground): Start[][] {
	return sides.map((side) => side.map(function(start) {
		const [, , kind = "walker"] = start;
		const { x, y } = standingAt(start, ground);

		return { "x": x, "y": y, "kind": kind };
	}));
}

function tell(side: OwnSide, { isNext, to, units }: Order, ground: Ground) {
	if (to === undefined) {
		side.stop(units);
	} else {
		side.send(units, ground.middleOf(to[0], to[1]), { "isNext": isNext });
	}
}

// Every side of a scene at once, which no page of a match has. Each sees the others' as a match would show them.
export class Playing {
	readonly faults = new Map<string, Fault>();
	readonly ground: Ground;
	readonly scene: Scene;
	tick = 0;

	private readonly limits: Limits;
	private readonly watchers: Watcher[];
	private places: Place[][];
	private sides: OwnSide[];

	constructor(scene: Scene) {
		this.scene = scene;
		this.ground = groundOf(scene.map);
		this.limits = { "ground": this.ground, "kinds": kinds };
		this.sides = startsOf(scene, this.ground).map((starts) => new OwnSide(starts, this.limits));
		this.places = this.sides.map((side) => side.places());
		this.watchers = scene.sides.map(() => new Watcher(this.limits));
	}

	get units() {
		return this.sides.map((side) => side.state.units);
	}

	// Where each was a tick ago.
	get before(): Place[][] {
		return this.places;
	}

	get over(): boolean {
		return this.tick >= this.scene.ticks;
	}

	step() {
		// (what each goes by is how they all were as the last turn ended)
		if (this.tick % CHECK === 0) {
			const seen = this.sides.map((_, index) => this.inSightOf(index));

			for (const [index, side] of this.sides.entries()) {
				side.startTurn(seen[index]);
			}
		}

		this.places = this.sides.map((side) => side.places());
		this.tick += 1;

		for (const order of this.scene.orders) {
			if (order.at === this.tick) {
				tell(this.sides[order.side ?? 0], order, this.ground);
			}
		}

		for (const [index, side] of this.sides.entries()) {
			side.step();

			for (const [unit, fault] of this.watchers[index].look(side.state.units, this.inSightOf(index).filter(isStill))) {
				this.faults.set(`${String(index)} ${String(unit)}`, fault);
			}
		}
	}

	// As a page that reloads does, which has only ever played whole turns.
	reload() {
		const starts = startsOf(this.scene, this.ground);

		this.sides = this.sides.map((side, index) => new OwnSide(starts[index], this.limits, JSON.parse(JSON.stringify(side.state))));
	}

	private inSightOf(index: number): Near[] {
		return this.sides.filter((_, side) => side !== index).flatMap((side) => side.near()).filter((unit) => sees(this.sides[index], unit, this.ground));
	}
}

function sees(side: OwnSide, place: Place, ground: Ground): boolean {
	const [column, row] = ground.tileAt(place);

	return side.eyes().some(function(eye) {
		const [across, down] = ground.tileAt(eye);

		return distance(across - column, down - row) <= eye.sight;
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { apart } = await import("./ground");
	const { TOUCHING } = await import("./border");
	const { OtherSide } = await import("./sides");
	const { run } = await import("./simulation");

	// Holds each unit all along to what its side is for, and says where they end.
	function play(scene: Scene, reloadEvery = Infinity) {
		const { name, ticks } = scene;
		const playing = new Playing(scene);
		const { ground } = playing;
		const quarter = ground.tile * FP / 4;
		const starts = playing.units.flat().map(({ body }) => body);
		const been: string[][] = [];
		let nearest = Infinity;
		let arrived = 0;

		while (!playing.over) {
			playing.step();

			const units = playing.units.flat();

			for (const [index, { body, kind, way }] of units.entries()) {
				const { shape } = kinds[kind];

				assert.ok(ground.fitting(shape).canStand(body), `${name}: ${String(index)} stood in something at ${String(playing.tick)}`);

				for (const other of units.slice(0, index)) {
					const between = gap({ ...body, "shape": shape }, { ...other.body, "shape": kinds[other.kind].shape });

					nearest = Math.min(nearest, between);
					assert.ok(between >= -TOUCHING, `${name}: ${String(index)} is on top of another at ${String(playing.tick)}`);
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
			assert.ok(way.length === 0 || standoffs.has(name), `${name}: ${String(index)} never got anywhere`);
			assert.ok(way.length > 0 || (body.x % quarter === 0 && body.y % quarter === 0), `${name}: ${String(index)} is off the grid`);

			// what it did is its moves and nothing else, as whoever checks it has only them
			run(starts[index], moves, 0, ticks, function(tick, { x, y }) {
				assert.equal(`${String(x)} ${String(y)}`, been[tick - 1][index], `${name}: ${String(index)} moved some other way at ${String(tick)}`);
			});
		}

		return {
			"arrived": arrived,
			"offTiles": playing.units.flat().filter(({ way }) => way.length === 0).map(({ body, kind }) => {
				const fits = ground.fitting(kinds[kind].shape);
				const middle = fits.middleOf(...fits.tileAt(body));

				return [body.x - middle.x, body.y - middle.y].map((off) => off / quarter).join(" ");
			}),
			"faults": [
				...new Set(playing.faults.values())
			].sort(),
			"nearest": nearest / FP,
			"tiles": playing.units.flat().map(({ body }) => ground.tileAt(body).join(" "))
		};
	}

	// What each comes to besides, and what's known to go wrong in it: two groups of one side that meet in a gap are held
	// up for a while, those of one crowd wait for each other, and a wide one waits in a wood.
	const expected: Record<string, (played: ReturnType<typeof play>) => void> = {
		"across the open": function({ nearest, tiles }) {
			assert.deepEqual(tiles, block([19, 7], 9, 3).map((tile) => tile.join(" ")));
			assert.ok(nearest >= -1, String(nearest));
		},
		// (it takes over 600 ticks there, and less back, as they know their way around it by then)
		"a bay nobody has seen": function({ arrived, tiles }) {
			assert.ok(tiles.every((tile) => Number(tile.split(" ")[0]) < 6), tiles.join());
			assert.ok(arrived < 800 + 500, String(arrived));
		},
		// (on its shore)
		"into a lake nobody has seen": ({ tiles }) => {
			for (const tile of tiles) {
				const [column, row] = tile.split(" ").map(Number);

				assert.ok(distance(column - 20, row - 20) < 14, tiles.join());
			}
		},
		// (37 tiles by way of both, at 6 pixels a tick)
		"there, and then there": function({ arrived, tiles }) {
			assert.deepEqual(tiles, block([1, 12], 9, 3).map((tile) => tile.join(" ")));
			assert.ok(arrived > 37 * 64 / 6 - 10 && arrived < 37 * 64 / 6 + 40, String(arrived));
		},
		// (past the middle of the tenth tile on by then, so they go on to the next, and not back)
		"stopped on the way": function({ arrived, tiles }) {
			assert.deepEqual(tiles, block([11, 7], 9, 3).map((tile) => tile.join(" ")));
			assert.ok(arrived <= 100 + 64 / 6 + 5, String(arrived));
		},
		"closing up": ({ tiles }) => { assert.deepEqual(new Set(tiles), new Set(["12 12", "12 13", "13 12", "13 13"])); },
		"a gap of one tile": ({ tiles }) => { assert.ok(tiles.every((tile) => Number(tile.split(" ")[0]) > 10), tiles.join()); },
		// (13 tiles at 120 pixels a second, and no waiting about beside it)
		"a place that's taken": ({ arrived }) => { assert.ok(arrived < 13 * 64 / 6 + 10, String(arrived)); },
		// (each past all of the other's)
		"two sides head on in the open": ({ tiles }) => {
			for (const [index, tile] of tiles.entries()) {
				const [column] = tile.split(" ").map(Number);

				assert.ok(index < 12
					? column > 28
					: column < 10, tiles.join());
			}
		},
		// (the one that stood in it is back there)
		"a gap that's plugged": ({ tiles }) => { assert.deepEqual(tiles, ["16 6", "10 6"]); },
		"a narrow way out to where they're sent": ({ tiles }) => { assert.ok(tiles.every((tile) => Number(tile.split(" ")[0]) > 24), tiles.join()); },
		// (each as far from the rest as it was)
		"three kinds together": ({ tiles }) => {
			assert.deepEqual(tiles.map((tile) => tile.split(" ").map(Number)).map(([column, row], _, [[left, top]]) => [column - left, row - top]), [
				[0, 0],
				[0, 2],
				[3, 1],
				[0, 4],
				[3, 4]
			]);
		}
	};
	// (neither side makes way for the other, so in a gap too narrow to pass in they may hold each other up for good)
	const standoffs = new Set(["two sides head on"]);
	const known: Record<string, Fault[]> = {
		"a narrow way out to where they're sent": ["no nearer", "to and fro"],
		// (another side's stood in its place as it came, and has gone since)
		"anywhere, 4, mixed": ["no nearer", "stopped short"],
		"two crowds head on": ["no nearer", "to and fro"],
		"two groups head on": ["no nearer"],
		"two sides head on": ["no nearer", "stopped short", "to and fro"],
		"two sides head on in the open": ["no nearer", "to and fro"],
		// (another side's stood in the place of one that had made way, as it came back)
		"two sides past each other, and back": ["stopped short"]
	};
	const goesAround = new Set([
		"a gap that's plugged",
		"a place that's taken",
		"a wide one around a row",
		"around a row",
		"one place for two sides"
	]);

	// Two pages of a match, each with its own side and what it's shown of the other's, held to where the units really are.
	// `lost` of the messages never come, as many come twice, and any may come up to 3 ticks late, until `healsAt`.
	async function meet(scene: Scene, lost = 0, healsAt = 0) {
		const { map, name, orders, ticks } = scene;
		const ground = groundOf(map);
		const limits = { "ground": ground, "kinds": kinds };
		const starts = startsOf(scene, ground);
		const own = starts.map((each) => new OwnSide(each, limits));
		let time = 0;
		const seen = [1, 0].map((other, page) => new OtherSide(starts[other], limits, own[page], () => time));
		const truth: Place[][][] = own.map((side) => [
			side.places()
		]);
		const posts: { "at": number; "to": number; "topic": string; "message": any }[] = [];
		const count = {
			"looks": 0,
			"shown": 0,
			"lost": 0
		};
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

			for (let copy = faulty && chance() < lost
				? 2
				: 1; copy > 0; copy -= 1) {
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

		const hear = {
			"look": async (page, look) => { post(1 - page, "sealed", await own[page].answerLook("other", look)); },
			"sealed": async (page, sealed) => { post(1 - page, "seen", await seen[page].hearSealed(sealed)); },
			"seen": async (page, each) => { post(1 - page, "shown", await own[page].answerSeen("other", each, starts[1 - page].map(({ kind }) => kind))); },
			"shown": async function(page, shown) {
				if (await seen[page].hearShown(shown) === undefined) {
					return;
				}

				assert.equal(seen[page].fault, undefined, `${name}: an honest side is called a cheat at ${String(time / TICK)}`);

				const really = truth[1 - page][shown.check].map(({ x, y }) => ({ "x": x, "y": y }));

				count.looks += 1;
				count.shown += shown.units.length;

				for (const { unit } of shown.units) {
					const { x, y } = seen[page].state.units[unit].body;

					assert.deepEqual({ "x": x, "y": y }, really[unit], `${name}: ${String(unit)} is seen elsewhere than it is at ${String(time / TICK)}`);
				}

				// all that's in sight and nothing else, late or not
				assert.deepEqual(shown.units.map(({ unit }) => unit), really.flatMap((place, unit) => (sees(own[page], place, ground)
					? [unit]
					: [])), `${name}: what's in sight at ${String(time / TICK)}`);
				playTurns(page);
			}
		};

		function playTurns(page: number) {
			const side = own[page];

			while (side.isDue && seen[page].isShown) {
				for (const order of orders) {
					if ((order.side ?? 0) === page && Math.ceil(order.at / CHECK) === side.latest + 1) {
						tell(side, order, ground);
					}
				}

				side.playTurn(seen[page].near());
				truth[page][side.latest] = side.places();
				assert.ok(Math.abs(side.latest - own[1 - page].latest) <= 1, `${name}: one is more than a turn ahead at ${String(time / TICK)}`);
			}

			for (const [who, look] of side.early) {
				if (look.check <= side.latest) {
					side.early.delete(who);
					void hear.look(page, look);
				}
			}

			post(1 - page, "look", seen[page].look());
		}

		for (let tick = 1; tick <= ticks; tick += 1) {
			time = tick * TICK;

			for (const [page, side] of own.entries()) {
				side.pass(TICK);
				playTurns(page);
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
				// until it's shown a turn, it's taken to go on as it was
				for (const [unit, place] of each.places().entries()) {
					const { x, y } = own[1 - page].places()[unit];

					assert.ok(place === undefined || apart(place, { "x": x, "y": y }) < ground.tile * FP * 1.5, `${name}: ${String(unit)} is thought to be elsewhere at ${String(tick)}`);
				}
			}
		}

		// each page only had what it was shown, and no two were ever in one place
		const played = Math.min(...own.map(({ latest }) => latest)) * CHECK;
		const paths = own.map(({ state }, page) => state.units.map(({ kind, moves }, unit) => {
			const path: Standing[] = [];

			run(starts[page][unit], moves, 0, played, (_, { x, y }) => { path.push({ "x": x, "y": y, "shape": kinds[kind].shape }); });

			return path;
		}));

		for (const [index, path] of paths.flat().entries()) {
			for (const [before, other] of paths.flat().slice(0, index).entries()) {
				for (const [tick, place] of path.entries()) {
					assert.ok(gap(place, other[tick]) >= -TOUCHING, `${name}: ${String(before)} and ${String(index)} are in one place at ${String(tick + 1)}`);
				}
			}
		}

		return { ...count, "ticks": played };
	}

	const met = performance.now();
	const meetSoon = new Set(["one place for two sides", "two sides past each other, and back", "two sides head on", "two sides head on in the open"]);

	// (not the whole of the long ones: what's in sight is asked in secret, which takes 12 ms a look)
	// all at once, as they mostly wait for that
	await Promise.all(scenes.filter(({ name }) => meetSoon.has(name)).map((each) => ({
		...each,
		"ticks": Math.min(each.ticks, 350)
	})).map(async function(scene) {
		const [clean, faulty] = await Promise.all([
			meet(scene),
			meet(scene, 0.2, scene.ticks / 2)
		]);

		if (process.env["SHOW"] !== undefined) {
			console.log(scene.name, JSON.stringify(clean), JSON.stringify(faulty), Math.round(performance.now() - met), "ms");
		}

		// (nobody waits where nothing's late)
		assert.ok(clean.ticks >= scene.ticks, `${scene.name}: ${String(clean.ticks)}`);
		assert.ok(faulty.lost > 0 && faulty.ticks > scene.ticks / 4, `${scene.name}: ${String(faulty.ticks)}`);
		assert.ok(clean.shown > 0, scene.name);
	}));

	const began = performance.now();
	let ticks = 0;

	for (const scene of scenes) {
		// (a page that reloads may choose other ways than one that doesn't, and gets there too)
		for (const reloadEvery of [Infinity, 3 * CHECK]) {
			const played = play(scene, reloadEvery);

			ticks += scene.ticks;
			assert.deepEqual(played.faults.filter((fault) => !known[scene.name]?.includes(fault)), [], scene.name);
			assert.ok(!goesAround.has(scene.name) || played.nearest >= -5, `${scene.name}: ${String(played.nearest)}`);

			if (scene.orders.length === 1 && scene.sides.flat().length <= 3 && !goesAround.has(scene.name)) {
				assert.equal(played.tiles[0], scene.orders[0].to.join(" "), scene.name);
			}

			assert.ok(played.offTiles.every((off) => off === (scene.name === "between tiles"
				? "1 1"
				: "0 0")), `${scene.name}: they're out of line, ${played.offTiles.join()}`);
			expected[scene.name]?.(played);
		}
	}

	console.log(`${String(ticks)} ticks, at ${String(Math.round(ticks * TICK / (performance.now() - began)))} times the speed they're played at`);
}
