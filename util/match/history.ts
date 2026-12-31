import type { Ground } from "./ground";
import type { Shape } from "./shape";
import type { Place } from "./simulation";
import { TICK } from "./simulation";

// A turn, in ticks. A player's orders are for the next, and nobody plays it until they've been told what they see as the last
// ended.
export const CHECK = 5;

// What one does each time it strikes, how far off, in tiles, how often, and how long after it begins to, in ticks. Armour
// takes from what's basic, and none from what pierces.
export interface Blow { "basic": number; "piercing": number; "range": number; "every": number; "lands": number }

// How fast it goes, in pixels a second, how far it sees, in tiles, and how big it is. A building has a size, in tiles, and
// stays where it is. What's made takes a time, in seconds. One with no health can't be hurt, and one that's timid only
// attacks whom it's told to.
export interface Kind {
	"speed": number;
	"sight": number;
	"shape": Shape;
	"size"?: number;
	"time"?: number;
	"trains"?: string[];
	"health"?: number;
	"armor"?: number;
	"attack"?: Blow;
	"isTimid"?: boolean;
}

// What everyone's units are held to.
export interface Limits { "ground": Ground; "kinds": Record<string, Kind> }

// Where one was when the match began, and what it is, which everyone knows.
export interface Start extends Place { "kind": string }

// One comes to be as a turn ends, so it's known of before anyone moves again. A unit is made by a building, which is known
// by its number, as it is.
export interface Made extends Place { "at": number; "kind": string; "by"?: number }

// A building goes up once its ground is clear, and is gone if it's called off before it's finished.
export interface Life extends Made { "up"?: number; "gone"?: number }

// (as it's said: an archer)
export function named(kind: string) {
	return `${/^[aeiou]/u.test(kind)
		? "an"
		: "a"} ${kind}`;
}

export const ticksToMake = ({ time = 0 }: Kind) => Math.round(time * 1000 / TICK);

export const isThere = (life: Life | undefined) => life !== undefined && life.gone === undefined;

// The last tick before a building can be used.
export function finishedAt({ up }: Life, kind: Kind) {
	return up === undefined
		? Infinity
		: up - 1 + ticksToMake(kind);
}

// How far up a building is, from 0 up to 1.
export const partOf = ({ up = Infinity }: Life, kind: Kind, tick: number) => Math.min(1, Math.max(0, tick - up + 1) / Math.max(1, ticksToMake(kind)));

// All that one has, before it's hurt. A building has a tenth of it to begin with, and more as it goes up.
export function healthOf(life: Life, kind: Kind, tick: number): number {
	return kind.size === undefined
		? kind.health
		: Math.ceil(kind.health * Math.max(0.1, partOf(life, kind, tick)));
}

// What's there as the match begins is finished.
export function lifeAtStart({ kind, x, y }: Start, kinds: Limits["kinds"]): Life {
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
