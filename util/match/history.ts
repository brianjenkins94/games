import type { Ground } from "./ground";
import type { Shape } from "./shape";
import type { Body, Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { areOpen, tilesUnder } from "./ground";
import { digest } from "./sight";
import { FP, run, TICK } from "./simulation";

// A turn, in ticks. After each, a side seals its moves and is asked what the other sees, and neither plays the next until
// it's been shown.
export const CHECK = 5;

// From which check on a key seals what's done in a number.
export interface Key { "from": number; "key": string }

// How fast it goes, in pixels a second, how far it sees, in tiles, and how big it is. A building has a size, in tiles, and
// stays where it is. What's made takes a time, in seconds.
export interface Kind { "speed": number; "sight": number; "shape": Shape; "size"?: number; "time"?: number; "trains"?: string[] }

// What everyone's units are held to.
export interface Limits { "ground": Ground; "kinds": Record<string, Kind> }

// One comes to be as a turn ends, so it's known of before anyone moves again. A unit is made by a building, which is known
// by its number, as it is.
export interface Made extends Place { "at": number; "kind": string; "by"?: number }

// A building goes up once its ground is clear, and is gone if it's called off before it's finished.
export interface Mark { "at": number; "what": "gone" | "up" }

export type Deed = Made | Mark | Move;

export interface Life extends Made { "up"?: number; "gone"?: number }

export interface Told { "deeds": Deed[]; "keys": Key[] }

// What another has of a number: who was there when it was last shown, how they were, and every seal since, as one. There may
// be nobody.
export interface Known { "check": number; "seals": string; "life"?: Life; "body"?: Body; "isSeen"?: boolean }

export function makeKey(): string {
	return crypto.randomUUID() + crypto.randomUUID();
}

// (as it's said: an archer)
export function named(kind: string) {
	return `${/^[aeiou]/u.test(kind)
		? "an"
		: "a"} ${kind}`;
}

export const checkOf = (at: number) => Math.ceil(at / CHECK);

export function keyFor(keys: Key[], check: number): string | undefined {
	return keys.findLast(({ from }) => from <= check)?.key;
}

export async function seal(key: string | undefined, check: number, deeds: Deed[]): Promise<string> {
	return digest(JSON.stringify([
		key,
		check,
		deeds.filter(({ at }) => checkOf(at) === check).map(({ at, by, kind, speed, what, x, y }: Partial<Made & Mark & Move>) => [
			at,
			x,
			y,
			speed,
			kind,
			by,
			what
		])
	]));
}

export async function addSeal(seals: string, next: string): Promise<string> {
	return digest(seals + next);
}

export const ticksToMake = ({ time = 0 }: Kind) => Math.round(time * 1000 / TICK);

export const isThere = (life: Life | undefined) => life !== undefined && life.gone === undefined;

// The last tick before a building can be used.
export function finishedAt({ up }: Life, kind: Kind) {
	return up === undefined
		? Infinity
		: up - 1 + ticksToMake(kind);
}

// What's there as the match begins is finished.
export function lifeAtStart({ kind, x, y }: Pick<Made, "kind" | "x" | "y">, kinds: Limits["kinds"]): Life {
	return {
		"at": 0,
		"kind": kind,
		"x": x,
		"y": y,
		"up": kinds[kind].size === undefined
			? undefined
			: 1 - ticksToMake(kinds[kind])
	};
}

// Everyone who has been in one number, one after another, and where each went.
export function livesOf(deeds: Deed[], first?: Life): { "life": Life; "moves": Move[] }[] {
	const lives = first === undefined
		? []
		: [
				{
					"life": { ...first },
					"moves": [] as Move[]
				}
			];

	for (const deed of deeds) {
		if ("kind" in deed) {
			lives.push({
				"life": { ...deed },
				"moves": []
			});
		} else if ("what" in deed) {
			lives.at(-1).life[deed.what] = deed.at;
		} else {
			lives.at(-1).moves.push(deed);
		}
	}

	return lives;
}

// What's wrong with what's told of a number from when it was known up to `check`, or who's there by then.
export async function follow({ body, "check": known, life, seals }: Known, { deeds, keys }: Told, check: number, { ground, kinds }: Limits, { onCheck, onMade }: {
	"onCheck"?: (check: number, place: Place) => string | undefined;
	"onMade"?: (made: Made) => string | undefined;
} = {}): Promise<{ "body"?: Body; "life"?: Life; "fault"?: string }> {
	let expected = "";
	let fault: string | undefined;
	let last = known * CHECK;

	for (const { at } of deeds) {
		if (!Number.isSafeInteger(at) || at < last || at === known * CHECK || at > check * CHECK) {
			return { "fault": "its moves are out of order" };
		}

		last = at;
	}

	for (let each = known + 1; each <= check; each += 1) {
		expected = await addSeal(expected, await seal(keyFor(keys, each), each, deeds));
	}

	if (expected !== seals) {
		return { "fault": "its moves aren't the ones it sealed as it made them" };
	}

	let now = body;
	let there = life;
	let since = known * CHECK;
	let moves: Move[] = [];

	const goOnTo = (tick: number) => {
		if (isThere(there)) {
			const { shape, size } = kinds[there.kind];
			const fits = size === undefined
				? ground.fitting(shape)
				: undefined;

			now = run(now, moves, since, tick, function(each, place) {
				if (fits?.canStand(place) === false) {
					fault ??= "it went where nothing can stand";
				}

				if (each % CHECK === 0) {
					fault ??= onCheck?.(each / CHECK, place);
				}
			});
		}

		since = tick;
		moves = [];
	};

	for (const deed of deeds) {
		fault ??= faultOf(deed, there, { "ground": ground, "kinds": kinds });

		if (fault !== undefined) {
			break;
		}

		if ("kind" in deed) {
			goOnTo(deed.at);
			fault ??= onMade?.(deed) ?? onCheck?.(deed.at / CHECK, deed);
			there = { ...deed };
			now = { "x": deed.x, "y": deed.y };
		} else if ("what" in deed) {
			goOnTo(deed.at - 1);
			there = { ...there, [deed.what]: deed.at };
		} else {
			moves.push(deed);
		}
	}

	if (fault === undefined) {
		goOnTo(check * CHECK);
	}

	return fault === undefined
		? { "body": now, "life": there }
		: { "fault": fault };
}

// What nobody can do, whoever else is about.
function faultOf(deed: Deed, there: Life | undefined, { ground, kinds }: Limits): string | undefined {
	if ("what" in deed) {
		const kind = kinds[there?.kind];

		return !isThere(there) || kind.size === undefined || (deed.what === "up" && there.up !== undefined)
			? "it can't have gone up, or gone"
			: deed.what === "gone" && deed.at > finishedAt(there, kind)
				? "it was called off once it was finished"
				: undefined;
	}

	const { x, y } = deed;

	if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x > ground.across * ground.tile * FP || y > ground.down * ground.tile * FP) {
		return "it was sent off the field";
	}

	if ("kind" in deed) {
		const kind = Object.hasOwn(kinds, deed.kind)
			? kinds[deed.kind]
			: undefined;

		return kind === undefined || isThere(there) || deed.at % CHECK !== 0
			? "it can't have been made"
			: (kind.size === undefined
					? ground.fitting(kind.shape).canStand(deed)
					: areOpen(ground, tilesUnder(ground, deed, kind.size)))
					? undefined
					: "it was made where nothing can stand";
	}

	if (!isThere(there)) {
		return "it moved when it wasn't there";
	}

	const { "speed": fastest } = kinds[there.kind];

	return deed.speed >= 0 && deed.speed <= fastest
		? undefined
		: `it went at ${String(deed.speed)}, and ${String(fastest)} is as fast as ${named(there.kind)} goes`;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { groundOf } = await import("./ground");
	const { octagon } = await import("./shape");
	const { shapeOfBuilding } = await import("./ground");

	const limits = {
		"ground": groundOf([
			"......",
			"...#..",
			"......"
		]),
		"kinds": {
			"walker": {
				"speed": 120,
				"sight": 4,
				"shape": octagon(64)
			},
			"rider": {
				"speed": 600,
				"sight": 4,
				"shape": octagon(64)
			},
			"wagon": {
				"speed": 120,
				"sight": 4,
				"shape": octagon(128)
			},
			"farm": {
				"speed": 0,
				"sight": 4,
				"size": 2,
				"shape": shapeOfBuilding(2),
				"time": 1
			}
		}
	};
	const start = { "x": 32 * FP, "y": 32 * FP };
	const move = (at: number, x: number, y: number, speed = 120): Move => ({
		"at": at,
		"x": start.x + x * FP,
		"y": start.y + y * FP,
		"speed": speed
	});

	async function sealed(told: Told, check: number, kind = "walker"): Promise<Known> {
		let seals = "";

		for (let each = 1; each <= check; each += 1) {
			seals = await addSeal(seals, await seal(keyFor(told.keys, each), each, told.deeds));
		}

		return {
			"check": 0,
			"life": lifeAtStart({ "kind": kind, ...start }, limits.kinds),
			"body": start,
			"seals": seals
		};
	}

	const keys = [
		{
			"from": 1,
			"key": makeKey()
		},
		{
			"from": 3,
			"key": makeKey()
		}
	];
	const honest = {
		"deeds": [
			move(2, 60, 0),
			move(12, 60, 60)
		],
		"keys": keys
	};
	const known = await sealed(honest, 4);

	assert.deepEqual((await follow(known, honest, 4, limits)).body, run(start, honest.deeds, 0, 20));

	// another way to the same place, a move left out, and one it says it made earlier
	for (const deeds of [
		[
			move(2, 60, 60)
		],
		[
			move(2, 60, 0)
		],
		[
			move(2, 60, 0),
			move(7, 60, 60)
		]
	]) {
		assert.match((await follow(known, { "deeds": deeds, "keys": keys }, 4, limits)).fault, /sealed/);
	}

	// sealed honestly, but not a move a unit has
	const fast = {
		"deeds": [
			move(2, 60, 0, 900)
		],
		"keys": keys
	};

	assert.match((await follow(await sealed(fast, 4, "rider"), fast, 4, limits)).fault, /600 is as fast as a rider goes/);

	// what one kind can do another can't: go so fast, or so near what blocks
	const quick = {
		"deeds": [
			move(2, 60, 0, 600)
		],
		"keys": keys
	};

	assert.equal((await follow(await sealed(quick, 4, "rider"), quick, 4, limits)).fault, undefined);
	assert.match((await follow(await sealed(quick, 4), quick, 4, limits)).fault, /120 is as fast as a walker goes/);
	assert.match((await follow(await sealed(honest, 4, "wagon"), honest, 4, limits)).fault, /nothing can stand/);

	// nor through what blocks, where it would have gone around
	const through = {
		"deeds": [
			move(1, 0, 64),
			move(12, 320, 64)
		],
		"keys": keys
	};

	assert.equal((await follow(await sealed(through, 6), through, 6, limits)).fault, undefined);
	assert.match((await follow(await sealed(through, 12), through, 12, limits)).fault, /nothing can stand/);

	// a building goes up, and is called off before it's finished, and another is made in its number
	const farm = (at: number, column: number, row: number): Made => ({
		"at": at,
		"kind": "farm",
		"x": column * 64 * FP,
		"y": row * 64 * FP
	});
	const nobody = async (deeds: Deed[], check: number) => follow({
		...await sealed({ "deeds": deeds, "keys": keys }, check),
		"life": undefined,
		"body": undefined
	}, { "deeds": deeds, "keys": keys }, check, limits);
	const up = (at: number): Mark => ({ "at": at, "what": "up" });
	const gone = (at: number): Mark => ({ "at": at, "what": "gone" });

	assert.deepEqual((await nobody([
		farm(5, 1, 1),
		up(6),
		gone(16),
		farm(20, 2, 2)
	], 5)).life, farm(20, 2, 2));

	// not in the middle of a turn, on what blocks, where one is already, or once it's finished
	for (const [deeds, fault] of [
		[
			[
				farm(7, 1, 1)
			],
			/can't have been made/
		],
		[
			[
				farm(5, 3, 1)
			],
			/made where nothing can stand/
		],
		[
			[
				farm(5, 1, 1),
				farm(10, 1, 1)
			],
			/can't have been made/
		],
		[
			[
				farm(5, 1, 1),
				up(6),
				gone(26)
			],
			/once it was finished/
		],
		[
			[
				gone(6)
			],
			/can't have gone/
		],
		[
			[
				move(6, 60, 0)
			],
			/wasn't there/
		]
	] as [Deed[], RegExp][]) {
		assert.match((await nobody(deeds, 6)).fault, fault);
	}
}
