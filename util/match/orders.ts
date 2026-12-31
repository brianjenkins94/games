import type { Target } from "./fight";
import type { Limits } from "./history";
import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { FP } from "./simulation";

// What a player has their side do, which is all their page says of it. Units and buildings go by their numbers.
export type Order =
	| { "send": number[]; "to": Place; "isNext"?: boolean; "isFighting"?: boolean; "speed"?: number }
	| { "attack": number[]; "who": Target }
	| { "stop": number[] }
	| { "build": string; "to": Place }
	| { "train": number[]; "kind": string }
	| { "cancel": number[]; "index"?: number };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && value as number >= 0;

// As it came from another's page, which may say anything: only what makes sense is one. (whose units they are needn't be
// asked, as a side is only ever given its own player's)
export function readOrder(raw: unknown, { ground, kinds }: Limits): Order | undefined {
	const { attack, build, cancel, index, isFighting, isNext, kind, send, speed, stop, to, train, who } = (raw ?? {}) as Partial<Record<string, any>>;
	const { x, y } = (to ?? {}) as Partial<Place>;
	const isListed = (value: unknown): value is number[] => Array.isArray(value) && value.every(isCount);
	const isKind = (value: unknown, isBuilding: boolean): value is string => typeof value === "string" && Object.hasOwn(kinds, value) && (kinds[value].size !== undefined) === isBuilding;
	const place = isCount(x) && isCount(y) && x <= ground.across * ground.tile * FP && y <= ground.down * ground.tile * FP
		? { "x": x, "y": y }
		: undefined;

	if (isListed(send) && place !== undefined) {
		return {
			"send": send,
			"to": place,
			"isNext": isNext === true,
			"isFighting": isFighting === true,
			"speed": isCount(speed) && speed > 0
				? speed
				: undefined
		};
	} else if (isListed(attack) && typeof who?.team === "string" && isCount(who.unit)) {
		return {
			"attack": attack,
			"who": { "team": who.team, "unit": who.unit }
		};
	} else if (isListed(stop)) {
		return { "stop": stop };
	} else if (isKind(build, true) && place !== undefined) {
		return { "build": build, "to": place };
	} else if (isListed(train) && isKind(kind, false)) {
		return { "train": train, "kind": kind };
	} else if (isListed(cancel)) {
		return {
			"cancel": cancel,
			"index": isCount(index)
				? index
				: undefined
		};
	}

	return undefined;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Ground, shapeOfBuilding } = await import("./ground");
	const { octagon } = await import("./shape");

	const limits: Limits = {
		"ground": new Ground({ "height": 10, "tilewidth": 32, "width": 10 }, () => false),
		"kinds": {
			"walker": { "speed": 60, "sight": 4, "shape": octagon(32) },
			"farm": { "speed": 0, "sight": 4, "size": 2, "shape": shapeOfBuilding(2) }
		}
	};
	const to = { "x": 32 * FP, "y": 32 * FP };
	const across = (order: unknown) => JSON.parse(JSON.stringify(readOrder(order, limits) ?? null));

	for (const order of [
		{ "send": [0, 1], "to": to, "isNext": true, "isFighting": false },
		{ "attack": [0], "who": { "team": "red", "unit": 3 } },
		{ "stop": [0] },
		{ "build": "farm", "to": to },
		{ "train": [2], "kind": "walker" },
		{ "cancel": [2], "index": 1 },
		{ "cancel": [2] }
	]) {
		assert.deepEqual(across(order), order);
	}

	for (const nonsense of [
		undefined,
		42,
		{},
		{ "send": "all", "to": to },
		{ "send": [0.5], "to": to },
		{ "send": [0] },
		{ "attack": [0], "who": { "team": "red" } },
		{ "send": [0], "to": { "x": -1, "y": 0 } },
		{ "send": [0], "to": { "x": 11 * 32 * FP, "y": 0 } },
		{ "build": "walker", "to": to },
		{ "build": "constructor", "to": to },
		{ "train": [2], "kind": "farm" }
	]) {
		assert.equal(across(nonsense), null);
	}
}
