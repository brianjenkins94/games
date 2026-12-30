import type { Standing } from "./shape";
import type { Move } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { CHECK } from "./history";
import { sum } from "./shape";
import { FP, run, TICK } from "./simulation";

// How far two may be into each other: 2 pixels planned for, and half of one as each step is rounded.
export const TOUCHING = 2.5 * FP;

// One as it is when a turn begins, and how fast its kind goes. A building was marked out at a tick, and is so many tiles
// across.
export interface Near extends Standing { "speed": number; "move"?: Move; "site"?: { "at": number; "up"?: number; "size": number } }

// How far it may go this turn, along a way that's across and down by one, or by none.
export interface Border { "across": number; "down": number; "most": number }

export const mostIn = ({ speed }: { "speed": number }) => Math.trunc(speed * TICK * FP / 1000) * CHECK;

// The same whichever of the two asks, as both pages have to come to it.
const isFirst = (one: Near, other: Near) => one.x < other.x || (one.x === other.x && one.y < other.y);

function split(first: Near, second: Near): [Border, Border] | undefined {
	const { d, h, w } = sum(first.shape, second.shape);
	const [dx, dy] = [second.x - first.x, second.y - first.y];
	const [right, below] = [dx, dy].map((by) => (by < 0
		? -1
		: 1));
	const most = mostIn(first) + mostIn(second);
	// (one that waits says where it would go)
	const [goes, comes] = [first, second].map(function({ move, speed, x, y }) {
		const to = run({
			"x": x,
			"y": y,
			"move": move === undefined || move.speed > 0
				? move
				: { ...move, "speed": speed }
		}, [], 0, CHECK);

		return { "x": to.x - x, "y": to.y - y };
	});
	const ways = [
		{
			"across": right,
			"down": 0,
			"gap": Math.abs(dx) - w,
			"most": most
		},
		{
			"across": 0,
			"down": below,
			"gap": Math.abs(dy) - h,
			"most": most
		},
		{
			"across": right,
			"down": below,
			"gap": Math.abs(dx) + Math.abs(dy) - d,
			"most": 2 * most
		},
		{
			"across": right,
			"down": -below,
			"gap": Math.abs(dx) - Math.abs(dy) - d,
			"most": 2 * most
		},
		{
			"across": -right,
			"down": below,
			"gap": Math.abs(dy) - Math.abs(dx) - d,
			"most": 2 * most
		}
	];

	if (ways.some((way) => way.gap >= way.most)) {
		return undefined;
	}

	// (of the ways they're apart, the one that's least in the way of where they're going)
	const [{ across, down, room, wants }] = ways.map(function({ across, down, gap }) {
		const room = Math.max(0, gap + TOUCHING);
		const wants = [
			Math.max(0, goes.x * across + goes.y * down),
			Math.max(0, -comes.x * across - comes.y * down)
		];

		return {
			"across": across,
			"down": down,
			"room": room,
			"wants": wants,
			"apart": gap >= -TOUCHING,
			"left": room - wants[0] - wants[1]
		};
	}).sort((one, other) => Number(other.apart) - Number(one.apart) || other.left - one.left);
	const both = wants[0] + wants[1];
	// (a building needs none)
	const share = first.speed === 0 || second.speed === 0
		? first.speed === 0
			? 0
			: room
		: both <= room
			? wants[0] + Math.floor((room - both) / 2)
			: Math.floor(room * wants[0] / both);

	return [
		{ "across": across, "down": down, "most": share },
		{ "across": -across, "down": -down, "most": room - share }
	];
}

// The ground between two sides' units is split as each turn begins, by where they are and where they're going, which both
// pages know then. Each keeps to its own part, so whatever they do in the turn they don't meet.
export function bordersOf(one: Near, others: Near[]): Border[] {
	return others.flatMap(function(other) {
		const [mine, theirs] = isFirst(one, other)
			? [
					0,
					split(one, other)
				]
			: [
					1,
					split(other, one)
				];

		return theirs === undefined
			? []
			: [theirs[mine]];
	});
}

export function isWithin(borders: Border[], dx: number, dy: number): boolean {
	return borders.every(({ across, down, most }) => dx * across + dy * down <= most);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { gap, octagon } = await import("./shape");
	let last = 1;

	const chance = () => {
		last = Math.imul(last, 48271) >>> 0;

		return (last >>> 8) / 2 ** 24;
	};

	const about = (far: number) => Math.round((chance() - 0.5) * 2 * far * FP);
	const shapes = [
		octagon(32),
		octagon(64, 64, 16),
		octagon(32, 32, 0)
	];
	const anyone = (): Near => {
		const [x, y] = [
			about(60),
			about(60)
		];
		const speed = [40, 60, 80][Math.floor(chance() * 3)];

		return {
			"x": x,
			"y": y,
			"speed": speed,
			"shape": shapes[Math.floor(chance() * 3)],
			"move": chance() < 0.3
				? undefined
				: {
						"at": 0,
						"x": x + about(50),
						"y": y + about(50),
						"speed": speed
					}
		};
	};

	let bound = 0;

	// wherever each goes in its part, whatever it said it would do, they don't meet
	for (let pair = 0; pair < 20000; pair += 1) {
		const [one, other] = [
			anyone(),
			anyone()
		];

		if (gap(one, other) < -TOUCHING) {
			continue;
		}

		const [mine, theirs] = [
			bordersOf(one, [other]),
			bordersOf(other, [one])
		];

		bound += mine.length;

		const goes = (unit: Near, borders: Border[]) => {
			const angle = chance() * 2 * Math.PI;
			let far = mostIn(unit);
			const by = () => [
				Math.trunc(Math.cos(angle) * far),
				Math.trunc(Math.sin(angle) * far)
			];

			while (!isWithin(borders, by()[0], by()[1])) {
				far = Math.trunc(far * 0.9);
			}

			return { ...unit, "x": unit.x + by()[0], "y": unit.y + by()[1] };
		};

		for (let way = 0; way < 8; way += 1) {
			const between = gap(goes(one, mine), goes(other, theirs));

			assert.ok(between >= -TOUCHING, `${JSON.stringify([one, other])} are ${String(between)} apart`);
		}
	}

	assert.ok(bound > 1000);
}
