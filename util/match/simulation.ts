import { isEntry } from "@brianjenkins94/util/env";

// Whole numbers only, so every browser comes to the same place by the same orders, and a unit's can be run again to
// check them. Places are in thousandths of a pixel.
export const FP = 1000;
export const TICK = 50;
// How many times as fast as it's made to go a match can be played.
export const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

export interface Place { "x": number; "y": number }

// Sent on `at`, a tick, to a place, at a speed in pixels a second. At none, it's waiting to go there.
export interface Move extends Place { "at": number; "speed": number }

export interface Body extends Place { "move"?: Move }

export const isStill = ({ move }: Body) => move === undefined || move.speed === 0;

// Which way that is, one of eight, from up the map and turning right. (a tenth of a turn or so off straight is straight, in
// whole numbers)
export function facing(dx: number, dy: number): number {
	const [across, down] = [
		Math.abs(dx),
		Math.abs(dy)
	];
	const isAcross = 12 * down < 5 * across;
	const isDown = 12 * across < 5 * down;

	if (isAcross || isDown) {
		return isAcross
			? dx > 0
				? 2
				: 6
			: dy > 0
				? 4
				: 0;
	}

	return dx > 0
		? dy > 0
			? 3
			: 1
		: dy > 0
			? 5
			: 7;
}

// StarCraft's approximate distance, which moving and seeing both go by.
export function distance(dx: number, dy: number): number {
	const low = Math.min(Math.abs(dx), Math.abs(dy));
	const high = Math.max(Math.abs(dx), Math.abs(dy));

	if (low <= high >> 2) {
		return high;
	}

	const part = 3 * low >> 3;

	return (part >> 5) + part + high - (high >> 4) - (high >> 6);
}

function step({ x, y, move }: Body): Body {
	if (move === undefined) {
		return { "x": x, "y": y };
	}

	const dx = move.x - x;
	const dy = move.y - y;
	const left = distance(dx, dy);
	const gone = Math.trunc(move.speed * TICK * FP / 1000);

	return gone >= left
		? { "x": move.x, "y": move.y }
		: {
				"x": x + Math.trunc(dx * gone / left),
				"y": y + Math.trunc(dy * gone / left),
				"move": move
			};
}

// From where it was after tick `from`, with the moves it was sent on since.
export function run(body: Body, moves: Move[], from: number, to: number, onTick?: (tick: number, body: Body) => void): Body {
	let now = body;
	let next = 0;

	for (let tick = from + 1; tick <= to; tick += 1) {
		while (next < moves.length && moves[next].at <= tick) {
			now = { ...now, "move": moves[next] };
			next += 1;
		}

		now = step(now);
		onTick?.(tick, now);
	}

	return now;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const start = { "x": 0, "y": 0 };
	const moves = [
		{
			"at": 1,
			"x": 60 * FP,
			"y": 0,
			"speed": 120
		},
		{
			"at": 6,
			"x": 30 * FP,
			"y": 45 * FP,
			"speed": 120
		}
	];

	// 120 a second is 6 a tick, and a move ends where the next begins
	assert.deepEqual(run(start, moves, 0, 5), {
		"x": 30 * FP,
		"y": 0,
		"move": moves[0]
	});
	assert.deepEqual(run(start, moves, 0, 100), { "x": 30 * FP, "y": 45 * FP });

	// in two goes as in one, at any tick between
	for (let tick = 1; tick < 20; tick += 1) {
		assert.deepEqual(run(run(start, moves, 0, tick), moves.filter(({ at }) => at > tick), tick, 20), run(start, moves, 0, 20));
	}
}
