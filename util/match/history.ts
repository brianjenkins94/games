import type { Ground } from "./ground";
import type { Shape } from "./shape";
import type { Body, Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { digest } from "./sight";
import { FP, run } from "./simulation";

// A turn, in ticks. After each, a side seals its moves and is asked what the other sees, and neither plays the next until
// it's been shown.
export const CHECK = 5;

// From which check on a key seals a unit's moves.
export interface Key { "from": number; "key": string }

export interface Told { "moves": Move[]; "keys": Key[] }

// How fast it goes, in pixels a second, how far it sees, in tiles, and how big it is.
export interface Kind { "speed": number; "sight": number; "shape": Shape }

// What everyone's units are held to.
export interface Limits { "ground": Ground; "kinds": Record<string, Kind> }

// What another has of a unit: how it was when last shown, and every seal since, as one.
export interface Known { "check": number; "body": Body; "seals": string }

export function makeKey(): string {
	return crypto.randomUUID() + crypto.randomUUID();
}

function checkOf(at: number): number {
	return Math.ceil(at / CHECK);
}

export function keyFor(keys: Key[], check: number): string | undefined {
	return keys.findLast(({ from }) => from <= check)?.key;
}

export async function seal(key: string | undefined, check: number, moves: Move[]): Promise<string> {
	return digest(JSON.stringify([
		key,
		check,
		moves.filter(({ at }) => checkOf(at) === check).map(({ at, x, y, speed }) => [
			at,
			x,
			y,
			speed
		])
	]));
}

export async function addSeal(seals: string, next: string): Promise<string> {
	return digest(seals + next);
}

// What's wrong with what's told of a unit from when it was known up to `check`, or how it is by then.
export async function follow({ body, seals, "check": known }: Known, told: Told, check: number, { "ground": tiles, kinds }: Limits, kind: string, onCheck?: (check: number, place: Place) => string | undefined): Promise<{ "body"?: Body; "fault"?: string }> {
	const { shape, "speed": fastest } = kinds[kind];
	const ground = tiles.fitting(shape);
	let last = known * CHECK;
	let expected = "";

	for (const { at, x, y, speed } of told.moves) {
		if (!Number.isSafeInteger(at) || at <= last || at > check * CHECK) {
			return { "fault": "its moves are out of order" };
		}

		if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x > ground.across * ground.tile * FP || y > ground.down * ground.tile * FP) {
			return { "fault": "it was sent off the field" };
		}

		if (!(speed >= 0 && speed <= fastest)) {
			return { "fault": `it went at ${String(speed)}, and ${String(fastest)} is as fast as a ${kind} goes` };
		}

		last = at;
	}

	for (let each = known + 1; each <= check; each += 1) {
		expected = await addSeal(expected, await seal(keyFor(told.keys, each), each, told.moves));
	}

	if (expected !== seals) {
		return { "fault": "its moves aren't the ones it sealed as it made them" };
	}

	let fault: string | undefined;
	const now = run(body, told.moves, known * CHECK, check * CHECK, function(tick, place) {
		if (!ground.canStand(place)) {
			fault ??= "it went where nothing can stand";
		}

		if (tick % CHECK === 0) {
			fault ??= onCheck?.(tick / CHECK, place);
		}
	});

	return fault === undefined
		? { "body": now }
		: { "fault": fault };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { groundOf } = await import("./ground");
	const { octagon } = await import("./shape");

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

	async function sealed(told: Told, check: number): Promise<Known> {
		let seals = "";

		for (let each = 1; each <= check; each += 1) {
			seals = await addSeal(seals, await seal(keyFor(told.keys, each), each, told.moves));
		}

		return {
			"check": 0,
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
		"moves": [
			move(2, 60, 0),
			move(12, 60, 60)
		],
		"keys": keys
	};
	const known = await sealed(honest, 4);

	assert.deepEqual(await follow(known, honest, 4, limits, "walker"), {
		"body": run(start, honest.moves, 0, 20)
	});

	// another way to the same place, a move left out, and one it says it made earlier
	for (const moves of [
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
		assert.match((await follow(known, { "moves": moves, "keys": keys }, 4, limits, "walker")).fault, /sealed/);
	}

	// sealed honestly, but not a move a unit has
	const fast = {
		"moves": [
			move(2, 60, 0, 900)
		],
		"keys": keys
	};

	assert.match((await follow(await sealed(fast, 4), fast, 4, limits, "rider")).fault, /600 is as fast as a rider goes/);

	// what one kind can do another can't: go so fast, or so near what blocks
	const quick = {
		"moves": [
			move(2, 60, 0, 600)
		],
		"keys": keys
	};

	assert.equal((await follow(await sealed(quick, 4), quick, 4, limits, "rider")).fault, undefined);
	assert.match((await follow(await sealed(quick, 4), quick, 4, limits, "walker")).fault, /120 is as fast as a walker goes/);
	assert.match((await follow(known, honest, 4, limits, "wagon")).fault, /nothing can stand/);

	// nor through what blocks, where it would have gone around
	const through = {
		"moves": [
			move(1, 0, 64),
			move(12, 320, 64)
		],
		"keys": keys
	};

	assert.equal((await follow(await sealed(through, 6), through, 6, limits, "walker")).fault, undefined);
	assert.match((await follow(await sealed(through, 12), through, 12, limits, "walker")).fault, /nothing can stand/);
}
