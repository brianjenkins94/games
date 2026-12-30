import type { Near } from "./border";
import type { Ground } from "./ground";
import type { Limits } from "./history";
import type { Standing } from "./shape";
import type { Start } from "./sides";
import type { Place } from "./simulation";
import type { Fault } from "./stuck";
import type { Unit } from "./units";
import { isEntry } from "@brianjenkins94/util/env";
import { groundOf, shapeOfBuilding, siteNear } from "./ground";
import { CHECK, isThere } from "./history";
import { gap, octagon } from "./shape";
import { OwnSide } from "./sides";
import { distance, FP, isStill, TICK } from "./simulation";
import { Watcher } from "./stuck";

type Tile = [column: number, row: number, kind?: string];

// (to stop, if it isn't said where to, or what to build there, or what to train or call off)
export interface Order { "at": number; "side"?: number; "units"?: number[]; "to"?: Tile; "isNext"?: boolean; "build"?: string; "train"?: string; "cancel"?: number | "last" }

// Where # blocks, whose units start where, and what they're told when, in ticks.
export interface Scene { "name": string; "map": string[]; "sides": Tile[][]; "orders": Order[]; "ticks": number }

export const kinds: Limits["kinds"] = {
	"walker": {
		"speed": 120,
		"sight": 4,
		"shape": octagon(64),
		"time": 3
	},
	"rider": {
		"speed": 160,
		"sight": 5,
		"shape": octagon(64),
		"time": 4
	},
	// (two tiles wide, with half of one off its corners)
	"wagon": {
		"speed": 80,
		"sight": 4,
		"shape": octagon(128, 128, 32),
		"time": 5
	},
	"farm": {
		"speed": 0,
		"sight": 4,
		"size": 2,
		"shape": shapeOfBuilding(2),
		"time": 5
	},
	"barracks": {
		"speed": 0,
		"sight": 5,
		"size": 3,
		"shape": shapeOfBuilding(3),
		"time": 10,
		"trains": ["walker", "rider", "wagon"]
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
	const { shape, size } = kinds[kind];

	return {
		...size === undefined
			? ground.fitting(shape).middleOf(column, row)
			: siteNear(ground, ground.middleOf(column, row), size),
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
	// (the second's on the first's ground, so it isn't)
	{
		"name": "a farm goes up",
		"map": rows(16, 12),
		"sides": [
			block([1, 3], 8, 4)
		],
		"orders": [
			{
				"at": 1,
				"build": "farm",
				"to": [7, 5]
			},
			{
				"at": 2,
				"build": "farm",
				"to": [8, 5]
			},
			{
				"at": 10,
				"units": every(8),
				"to": [13, 6]
			}
		],
		"ticks": 400
	},
	{
		"name": "off a building's ground",
		"map": rows(16, 12),
		"sides": [
			block([5, 4], 9, 3)
		],
		"orders": [
			{
				"at": 1,
				"build": "barracks",
				"to": [6, 5]
			}
		],
		"ticks": 300
	},
	// one that was going up is called off, and there's another where it was, and one goes through where the next one was
	{
		"name": "farms called off",
		"map": rows(16, 9, (column, row) => column === 8 && row !== 4 && row !== 5),
		"sides": [
			[
				[5, 4],
				[5, 6]
			]
		],
		"orders": [
			{
				"at": 1,
				"build": "farm",
				"to": [7, 4]
			},
			{
				"at": 40,
				"units": [2],
				"cancel": "last"
			},
			{
				"at": 41,
				"build": "farm",
				"to": [7, 4]
			},
			{
				"at": 60,
				"units": [0],
				"to": [12, 4]
			},
			{
				"at": 100,
				"units": [2],
				"cancel": "last"
			},
			{
				"at": 101,
				"units": [0],
				"to": [12, 4]
			}
		],
		"ticks": 300
	},
	// (of blue's three the second's called off, and of red's three the first, with 30 of its ticks gone, and then the last)
	{
		"name": "trained, and sent to a rally point",
		"map": rows(24, 24),
		"sides": [
			[
				[3, 3, "barracks"]
			],
			[
				[16, 16, "barracks"]
			]
		],
		"orders": [
			...every(3).map((each): Order => ({
				"at": 1,
				"units": [0],
				"train": each === 1
					? "rider"
					: "walker"
			})),
			...every(3).map((): Order => ({
				"at": 1,
				"side": 1,
				"units": [0],
				"train": "walker"
			})),
			{
				"at": 2,
				"units": [0],
				"to": [12, 3]
			},
			{
				"at": 6,
				"units": [0],
				"cancel": 1
			},
			{
				"at": 31,
				"side": 1,
				"units": [0],
				"cancel": 0
			},
			{
				"at": 32,
				"side": 1,
				"units": [0],
				"cancel": "last"
			}
		],
		"ticks": 300
	},
	// (there's room for one beside it, in a wood, until that one goes)
	{
		"name": "no room to come out",
		"map": rows(20, 12, (column, row) => !(column >= 5 && column < 8 && row >= 4 && row < 7) && !(row === 5 && column >= 8)),
		"sides": [
			[
				[6, 5, "barracks"]
			]
		],
		"orders": [
			...every(5).map((): Order => ({
				"at": 1,
				"units": [0],
				"train": "walker"
			})),
			{
				"at": 400,
				"units": [1, 2, 3],
				"to": [16, 5]
			}
		],
		"ticks": 700
	},
	// (they begin on one place at once, so neither has it, and then red has it first)
	{
		"name": "two sides build on one place",
		"map": rows(20, 12),
		"sides": [
			[
				[7, 5]
			],
			[
				[13, 5]
			]
		],
		"orders": [
			{
				"at": 1,
				"build": "farm",
				"to": [10, 5]
			},
			{
				"at": 1,
				"side": 1,
				"build": "farm",
				"to": [10, 6]
			},
			{
				"at": 21,
				"side": 1,
				"build": "farm",
				"to": [10, 5]
			},
			{
				"at": 41,
				"build": "farm",
				"to": [9, 5]
			}
		],
		"ticks": 200
	},
	// one that's on its way through another's ground as it's marked out, and one that only finds out as it comes up to it
	{
		"name": "through where another's go up",
		"map": rows(30, 11, (column, row) => column === 20 && (row < 3 || row > 7)),
		"sides": [
			[
				[1, 5],
				[1, 4]
			],
			[
				[9, 2],
				[23, 5]
			]
		],
		"orders": [
			{
				"at": 1,
				"units": [0, 1],
				"to": [26, 5]
			},
			{
				"at": 46,
				"side": 1,
				"build": "farm",
				"to": [8, 5]
			},
			{
				"at": 1,
				"side": 1,
				"build": "barracks",
				"to": [21, 5]
			}
		],
		"ticks": 700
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

function tell(side: OwnSide, { build, cancel, isNext, to, train, units }: Order, ground: Ground) {
	if (build !== undefined) {
		side.build(build, ground.middleOf(to[0], to[1]));
	} else if (train !== undefined) {
		side.train(units, train);
	} else if (cancel !== undefined) {
		side.cancel(units, cancel === "last"
			? undefined
			: cancel);
	} else if (to === undefined) {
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
	private places: (Place | undefined)[][];
	private sides: OwnSide[];
	// Each side's buildings that another has seen, as it would remember them.
	private readonly remembered: Map<string, Near>[];

	constructor(scene: Scene) {
		this.scene = scene;
		this.ground = groundOf(scene.map);
		this.limits = { "ground": this.ground, "kinds": kinds };
		this.sides = startsOf(scene, this.ground).map((starts) => new OwnSide(starts, this.limits));
		this.places = this.sides.map((side) => side.places());
		this.watchers = scene.sides.map(() => new Watcher(this.limits));
		this.remembered = scene.sides.map(() => new Map());
	}

	// (each side's by their numbers, those that are gone too)
	get units() {
		return this.sides.map((side) => side.state.units);
	}

	progressOf(side: number, number: number) {
		return this.sides[side].progressOf(number);
	}

	// Where each was a tick ago.
	get before(): (Place | undefined)[][] {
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
				side.startTurn(seen[index], this.remember(index, seen[index]));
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

	private remember(index: number, seen: Near[]): Near[] {
		const known = this.remembered[index];

		for (const [key, building] of known) {
			if (sees(this.sides[index], building, this.ground)) {
				known.delete(key);
			}
		}

		for (const building of seen.filter(({ site }) => site?.up !== undefined)) {
			known.set(`${String(building.x)} ${String(building.y)}`, building);
		}

		return [
			...known.values()
		];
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
	const { livesOf } = await import("./history");
	const { TOUCHING } = await import("./border");
	const { OtherSide } = await import("./sides");
	const { run } = await import("./simulation");

	// Holds each unit all along to what its side is for, and says where they end.
	function play(scene: Scene, reloadEvery = Infinity) {
		const { name, ticks } = scene;
		const playing = new Playing(scene);
		const { ground } = playing;
		const quarter = ground.tile * FP / 4;
		const starts = playing.units.map((units) => units.map(({ life }) => life));
		const been: string[][][] = [];
		let nearest = Infinity;
		let arrived = 0;

		while (!playing.over) {
			playing.step();

			const units = playing.units.flat();
			const there = [
				...units.entries()
			].filter(([, { life }]) => isThere(life));

			for (const [index, { body, life }] of there) {
				const { shape, size } = kinds[life.kind];

				assert.ok(size !== undefined || ground.fitting(shape).canStand(body), `${name}: ${String(index)} stood in something at ${String(playing.tick)}`);

				for (const [before, { "body": place, "life": other }] of there) {
					// (one may stand on a building's ground until it goes up)
					if (before < index && [life, other].every((each) => kinds[each.kind].size === undefined || each.up !== undefined)) {
						const between = gap({ ...body, "shape": shape }, { ...place, "shape": kinds[other.kind].shape });

						nearest = Math.min(nearest, between);
						assert.ok(between >= -TOUCHING, `${name}: ${String(index)} is on top of ${String(before)} at ${String(playing.tick)}`);
					}
				}
			}

			if (units.some(({ way }) => way.length > 0)) {
				arrived = playing.tick;
			}

			been.push(playing.units.map((side) => side.map(({ body }) => `${String(body.x)} ${String(body.y)}`)));

			if (playing.tick % reloadEvery === 0) {
				playing.reload();
			}
		}

		for (const [side, units] of playing.units.entries()) {
			for (const [index, { body, deeds, way }] of units.entries()) {
				assert.ok(way.length === 0 || standoffs.has(name), `${name}: ${String(index)} never got anywhere`);
				assert.ok(way.length > 0 || (body.x % quarter === 0 && body.y % quarter === 0), `${name}: ${String(index)} is off the grid`);

				// what it did is its moves and nothing else, as whoever checks it has only them
				for (const { life, moves } of livesOf(deeds, starts[side][index])) {
					run(life, moves, life.at, (life.gone ?? ticks + 1) - 1, function(tick, { x, y }) {
						assert.equal(`${String(x)} ${String(y)}`, been[tick - 1][side][index], `${name}: ${String(index)} moved some other way at ${String(tick)}`);
					});
				}
			}
		}

		return {
			"arrived": arrived,
			"units": playing.units,
			"offTiles": playing.units.flat().filter(({ life, way }) => way.length === 0 && kinds[life.kind].size === undefined).map(({ body, life }) => {
				const fits = ground.fitting(kinds[life.kind].shape);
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
	const thereIn = (units: Unit[]) => units.filter(({ life }) => isThere(life)).map(({ life }) => life.kind);
	const isOff = ({ body, life }: Unit, site: Unit) => gap({ ...body, "shape": kinds[life.kind].shape }, { ...site.body, "shape": kinds[site.life.kind].shape }) >= 0;
	const expected: Record<string, (played: ReturnType<typeof play>) => void> = {
		"a farm goes up": function({ "units": [side] }) {
			assert.deepEqual(thereIn(side).filter((kind) => kind === "farm"), ["farm"]);
			assert.ok(side[8].life.up < 20, String(side[8].life.up));
			assert.ok(side.slice(0, 8).every(({ body }) => body.x > 9 * 64 * FP));
		},
		"off a building's ground": function({ "units": [side] }) {
			assert.ok(side[9].life.up < 60, String(side[9].life.up));
			assert.ok(side.slice(0, 9).every((unit) => isOff(unit, side[9])));
			// (none any further than it needs to)
			assert.ok(side.slice(0, 9).every(({ body }) => distance(body.x - side[9].body.x, body.y - side[9].body.y) < 3.5 * 64 * FP));
		},
		"farms called off": function({ arrived, "units": [side] }) {
			assert.deepEqual(thereIn(side), ["walker", "walker"]);
			assert.deepEqual(livesOf(side[2].deeds).map(({ life }) => life.gone), [40, 100]);
			// (it couldn't get by until the second was gone)
			assert.ok(arrived > 100 + 5 * 64 / 6 && side[0].body.x > 12 * 64 * FP, String(arrived));
		},
		"trained, and sent to a rally point": function({ tiles, "units": [blue, red] }) {
			assert.deepEqual([blue, red].map((side) => side.slice(1).map(({ life }) => [life.kind, life.at])), [
				[
					["walker", 60],
					["walker", 120]
				],
				[
					["walker", 90]
				]
			]);
			assert.deepEqual(tiles.slice(1, 3).sort(), ["12 2", "12 3"]);
			// (with no rally point it stays where it came out)
			assert.equal(red[1].deeds.length, 1);
		},
		"no room to come out": function({ "units": [side] }) {
			assert.deepEqual(side.slice(1).map(({ life }) => life.at < 400), [true, true, true, false, false]);
			assert.deepEqual(side[0].training.queue, []);
		},
		"two sides build on one place": function({ "units": [blue, red] }) {
			assert.deepEqual([blue, red].map(thereIn), [
				["walker"],
				["walker", "farm"]
			]);
		},
		"through where another's go up": function({ "units": [blue, red] }) {
			assert.deepEqual(thereIn(red), ["walker", "walker", "barracks", "farm"]);
			assert.ok(red.slice(2).every(({ life }) => life.up !== undefined));
			assert.ok(blue.every(({ body }) => body.x > 23 * 64 * FP));
		},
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
		// (the farm was in its way)
		"farms called off": ["stopped short"],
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
		const truth: (Place | undefined)[][][] = own.map((side) => [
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
			"seen": async (page, each) => { post(1 - page, "shown", await own[page].answerSeen("other", each, seen[page].count)); },
			"shown": async function(page, shown) {
				if (await seen[page].hearShown(shown) === undefined) {
					return;
				}

				assert.equal(seen[page].fault, undefined, `${name}: an honest side is called a cheat at ${String(time / TICK)}`);

				const really = truth[1 - page][shown.check];
				const inSight = shown.units.filter(({ unit, isBehind }) => !isBehind && really[unit] !== undefined);

				count.looks += 1;
				count.shown += inSight.length;

				for (const { unit } of inSight) {
					const { x, y } = seen[page].state.units[unit].body;

					assert.deepEqual({ "x": x, "y": y }, { "x": really[unit].x, "y": really[unit].y }, `${name}: ${String(unit)} is seen elsewhere than it is at ${String(time / TICK)}`);
				}

				// all that's in sight and nothing else, late or not
				assert.deepEqual(inSight.map(({ unit }) => unit).sort((one, other) => one - other), really.flatMap((place, unit) => (place !== undefined && sees(own[page], place, ground)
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

				side.playTurn(seen[page].near(), seen[page].buildings);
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
					const really = own[1 - page].places()[unit];

					assert.ok(place === undefined || really === undefined || apart(place, really) < ground.tile * FP * 1.5, `${name}: ${String(unit)} is thought to be elsewhere at ${String(tick)}`);
				}
			}
		}

		// each page only had what it was shown, and no two were ever in one place
		const played = Math.min(...own.map(({ latest }) => latest)) * CHECK;
		const paths = own.flatMap(({ lives }) => lives.flat()).map(({ life, moves }) => {
			const path: Standing[] = [];
			const { shape, size } = kinds[life.kind];
			// (one may stand on a building's ground until it goes up)
			const from = size === undefined
				? life.at
				: Math.max(0, life.up ?? Infinity);

			if (from <= played) {
				path[from] = { "x": life.x, "y": life.y, "shape": shape };
				run(life, moves, from, Math.min(played, (life.gone ?? Infinity) - 1), (tick, { x, y }) => { path[tick] = { "x": x, "y": y, "shape": shape }; });
			}

			return path;
		});

		for (const [index, path] of paths.entries()) {
			for (const [before, other] of paths.slice(0, index).entries()) {
				path.forEach(function(place, tick) {
					assert.ok(other[tick] === undefined || gap(place, other[tick]) >= -TOUCHING, `${name}: ${String(before)} and ${String(index)} are in one place at ${String(tick)}`);
				});
			}
		}

		return {
			...count,
			"ticks": played,
			"own": own,
			"seen": seen
		};
	}

	const played = scenes.filter(({ name }) => name.includes(process.env["ONLY"] ?? ""));
	const met = performance.now();
	const meetSoon = new Set([
		"through where another's go up",
		"two sides build on one place",
		"one place for two sides",
		"two sides past each other, and back",
		"two sides head on",
		"two sides head on in the open"
	]);

	// (not the whole of the long ones: what's in sight is asked in secret, which takes 12 ms a look)
	// all at once, as they mostly wait for that
	await Promise.all(played.filter(({ name }) => meetSoon.has(name)).map((each) => ({
		...each,
		"ticks": Math.min(each.ticks, 350)
	})).map(async function(scene) {
		const [clean, faulty] = await Promise.all([
			meet(scene),
			meet(scene, 0.2, scene.ticks / 2)
		]);

		if (process.env["SHOW"] !== undefined) {
			console.log(scene.name, [clean, faulty].map(({ looks, lost, shown, "ticks": played }) => JSON.stringify([looks, shown, lost, played])).join(" "), Math.round(performance.now() - met), "ms");
		}

		// (nobody waits where nothing's late)
		assert.ok(clean.ticks >= scene.ticks, `${scene.name}: ${String(clean.ticks)}`);
		assert.ok(faulty.lost > 0 && faulty.ticks > scene.ticks / 4, `${scene.name}: ${String(faulty.ticks)}`);
		assert.ok(clean.shown > 0, scene.name);
	}));

	const began = performance.now();
	let ticks = 0;

	for (const scene of played) {
		// (a page that reloads may choose other ways than one that doesn't, and gets there too)
		for (const reloadEvery of [Infinity, 3 * CHECK]) {
			const ended = play(scene, reloadEvery);

			ticks += scene.ticks;
			assert.deepEqual(ended.faults.filter((fault) => !known[scene.name]?.includes(fault)), [], scene.name);
			assert.ok(!goesAround.has(scene.name) || ended.nearest >= -5, `${scene.name}: ${String(ended.nearest)}`);

			if (scene.orders.length === 1 && scene.sides.flat().length <= 3 && !goesAround.has(scene.name)) {
				assert.equal(ended.tiles[0], scene.orders[0].to.join(" "), scene.name);
			}

			assert.ok(ended.offTiles.every((off) => off === (scene.name === "between tiles"
				? "1 1"
				: "0 0")), `${scene.name}: they're out of line, ${ended.offTiles.join()}`);
			expected[scene.name]?.(ended);
		}
	}

	console.log(`${String(ticks)} ticks, at ${String(Math.round(ticks * TICK / (performance.now() - began)))} times the speed they're played at`);
}
