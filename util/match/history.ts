import type { Ground } from "./ground";
import type { Body, Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { digest } from "./sight";
import { FP, run } from "./simulation";

// Each side seals its moves this often, in ticks, and is asked what the other sees.
export const CHECK = 5;

// From which check on a key seals a unit's moves.
export interface Key { "from": number; "key": string }

export interface Told { "moves": Move[]; "keys": Key[] }

export interface Limits {
	"ground": Ground;
	// (in tiles)
	"sight": number;
	// (in pixels a second)
	"speed": number;
}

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
export async function follow({ body, seals, "check": known }: Known, told: Told, check: number, { ground, speed: fastest }: Limits, onCheck?: (check: number, place: Place) => string | undefined): Promise<{ "body"?: Body; "fault"?: string }> {
	let last = known * CHECK;
	let expected = "";

	for (const { at, x, y, speed } of told.moves) {
		if (!Number.isSafeInteger(at) || at <= last || at > check * CHECK) {
			return { "fault": "its moves are out of order" };
		}

		if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x > ground.across * ground.tile * FP || y > ground.down * ground.tile * FP) {
			return { "fault": "it was sent off the field" };
		}

		if (!(speed > 0 && speed <= fastest)) {
			return { "fault": `it went at ${String(speed)}, and ${String(fastest)} is as fast as one goes` };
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

	const limits = {
		"ground": groundOf([
			"......",
			"...#..",
			"......"
		]),
		"sight": 4,
		"speed": 120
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

	assert.deepEqual(await follow(known, honest, 4, limits), {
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
		assert.match((await follow(known, { "moves": moves, "keys": keys }, 4, limits)).fault, /sealed/);
	}

	// sealed honestly, but not a move a unit has
	const fast = {
		"moves": [
			move(2, 60, 0, 900)
		],
		"keys": keys
	};

	assert.match((await follow(await sealed(fast, 4), fast, 4, limits)).fault, /as fast as one goes/);

	// nor through what blocks, where it would have gone around
	const through = {
		"moves": [
			move(1, 0, 64),
			move(12, 320, 64)
		],
		"keys": keys
	};

	assert.equal((await follow(await sealed(through, 6), through, 6, limits)).fault, undefined);
	assert.match((await follow(await sealed(through, 12), through, 12, limits)).fault, /nothing can stand/);
}
