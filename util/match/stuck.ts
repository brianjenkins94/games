import type { Ground } from "./ground";
import type { Limits } from "./history";
import type { Standing } from "./shape";
import type { Place } from "./simulation";
import type { Unit } from "./units";
import { isEntry } from "@brianjenkins94/util/env";
import { TOUCHING } from "./border";
import { apart } from "./ground";
import { isThere } from "./history";
import { leftOf } from "./march";
import { gap } from "./shape";
import { FP } from "./simulation";
import { SLACK, Ways } from "./way";

export type Fault = "no nearer" | "piled up" | "stopped short" | "to and fro";

// How long one may go without getting a quarter of a tile nearer, in ticks.
const NO_NEARER = 100;
// How many tiles it was last in are looked over, for one that goes to and fro between two.
const LAST_TILES = 6;

interface Track { "best": number; "bestAt": number; "going": boolean; "sent": string; "tiles": string[] }

// Finds the units a way has failed. It only looks, once a tick, at one side's own, each by its number.
export class Watcher {
	private readonly ground: Ground;
	private readonly kinds: Limits["kinds"];
	private readonly tracks: Track[] = [];
	private readonly wide: number;
	private tick = 0;

	constructor({ ground, kinds }: Limits) {
		this.ground = ground;
		this.kinds = kinds;
		this.wide = ground.tile * FP;
	}

	look(units: Unit[], others: Standing[] = []): Map<number, Fault> {
		const found = new Map<number, Fault>();

		this.tick += 1;

		const there = units.filter(({ life }) => isThere(life));
		const going = [
			...units.entries()
		].filter(([, { life }]) => isThere(life) && this.kinds[life.kind].size === undefined);

		for (const [index, unit] of going) {
			const fault = this.follow(index, unit, [
				...others,
				...there.filter((each) => each !== unit).map((each) => this.standing(each))
			]);

			if (fault !== undefined) {
				found.set(index, fault);
			}
		}

		for (const [index, unit] of going) {
			for (const [before, other] of going) {
				if (before < index && gap(this.standing(unit), this.standing(other)) < -TOUCHING) {
					found.set(before, "piled up").set(index, "piled up");
				}
			}
		}

		return found;
	}

	private standing({ body, life }: Unit, { x, y }: Place = body): Standing {
		return { "x": x, "y": y, "shape": this.kinds[life.kind].shape };
	}

	private follow(index: number, unit: Unit, others: Standing[]): Fault | undefined {
		const { body, cutOff, life, sent, way } = unit;
		const going = way.length > 0;
		const left = leftOf(unit);
		// (a way that's cut off by what it sees is another, and there's only so much to see)
		const to = [
			...[
				sent,
				way.at(-1)
			].map((place) => `${String(place?.x)} ${String(place?.y)}`),
			cutOff ?? 0
		].join(" to ");
		const before = this.tracks[index];
		const track = going && (before?.going !== true || before.sent !== to)
			? {
					"best": left,
					"bestAt": this.tick,
					"going": true,
					"sent": to,
					"tiles": []
				}
			: before;

		if (track === undefined) {
			return undefined;
		}

		this.tracks[index] = track;

		if (!going) {
			const stopped = track.going;

			track.going = false;

			// (one whose place was taken by another stops beside it, and so does one that finds it can't get there)
			return stopped && apart(body, sent) > this.wide && others.every((each) => gap(this.standing(unit, sent), each) >= -SLACK * FP) && new Ways(this.ground.fitting(this.kinds[life.kind].shape)).canReach(body, sent)
				? "stopped short"
				: undefined;
		}

		const tile = [body.x, body.y].map((each) => Math.floor(each / this.wide)).join(" ");

		if (track.tiles.at(-1) !== tile) {
			track.tiles = [...track.tiles, tile].slice(-LAST_TILES);
		}

		if (left <= track.best - this.wide / 4) {
			track.best = left;
			track.bestAt = this.tick;
		}

		if (track.tiles.length === LAST_TILES && new Set(track.tiles).size === 2) {
			return "to and fro";
		}

		return this.tick - track.bestAt >= NO_NEARER
			? "no nearer"
			: undefined;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { groundOf } = await import("./ground");
	const { octagon } = await import("./shape");

	const at = (column: number, row = 0): Place => ({ "x": (column + 0.5) * 64 * FP, "y": (row + 0.5) * 64 * FP });
	const walker = (body: Place, to?: Place): Unit => ({
		"life": {
			"at": 0,
			"kind": "walker",
			"x": body.x,
			"y": body.y
		},
		"body": body,
		"deeds": [],
		"keys": [],
		"sent": to,
		"speed": 120,
		"way": to === undefined
			? []
			: [to]
	});

	// What's found first in units that are where they're put, each tick.
	function watch(ticks: number, unitsAt: (tick: number) => Unit[]) {
		const watcher = new Watcher({
			"ground": groundOf(["..........", ".........."]),
			"kinds": {
				"walker": {
					"speed": 120,
					"sight": 4,
					"shape": octagon(64)
				}
			}
		});

		for (let tick = 1; tick <= ticks; tick += 1) {
			const found = watcher.look(unitsAt(tick));

			if (found.size > 0) {
				return {
					"tick": tick,
					"found": [...found]
				};
			}
		}

		return undefined;
	}

	// one that's held where it is, and one that has somewhere to be and gets there
	assert.deepEqual(watch(300, () => [
		walker(at(0), at(9))
	]), {
		"tick": 101,
		"found": [
			[0, "no nearer"]
		]
	});
	assert.equal(watch(300, (tick) => [
		walker(at(Math.min(tick / 10, 9)), tick < 90
			? at(9)
			: undefined)
	].map((unit) => ({
		...unit,
		"sent": at(9)
	}))), undefined);

	// one that steps to and fro over the side of a tile
	assert.deepEqual(watch(300, (tick) => [
		walker(at(tick % 2), at(9))
	])?.found, [
		[0, "to and fro"]
	]);

	// two that go into each other, not two that go by
	assert.deepEqual(watch(90, (tick) => [
		walker(at(tick / 10), at(20)),
		walker(at(9 - tick / 10), at(-20))
	]), {
		"tick": 41,
		"found": [
			[0, "piled up"],
			[1, "piled up"]
		]
	});
	assert.equal(watch(90, (tick) => [
		walker(at(tick / 10), at(20)),
		walker(at(9 - tick / 10, 1), at(-20, 1))
	]), undefined);

	// one that stops well short of its place, but not if another has it
	const short = (tick: number) => ({
		...walker(at(Math.min(tick / 10, 4)), tick < 50
			? at(9)
			: undefined),
		"sent": at(9)
	});

	assert.deepEqual(watch(300, (tick) => [
		short(tick)
	]), {
		"tick": 50,
		"found": [
			[0, "stopped short"]
		]
	});
	assert.equal(watch(300, (tick) => [
		short(tick),
		walker(at(9))
	]), undefined);
}
