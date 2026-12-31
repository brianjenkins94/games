import type { Near } from "./border";
import type { Blow, Life, Limits } from "./history";
import type { March } from "./march";
import type { Standing } from "./shape";
import type { Place } from "./simulation";
import type { Units } from "./units";
import { isEntry } from "@brianjenkins94/util/env";
import { apart } from "./ground";
import { CHECK, healthOf, isThere } from "./history";
import { distance, facing, FP } from "./simulation";

// How much further than its range one reaches, in tiles, as not everyone stands in the middle of one.
const LEEWAY = 0.5;
// How near whoever it's told to attack is when one of a group goes for it by itself, in tiles, and how far off where they
// were sent it may be before they're sent again.
const UP_CLOSE = 7;
const GONE_ON = 3;
// How long one that's going somewhere is held up before it turns on whoever's in reach, in ticks.
const HELD_UP = 30;
// How many of the others it looks for room beside before it waits for some.
const TRIES = 4;

// One of another side's, by what this side calls it.
export interface Target { "team": string; "unit": number }

// One that can be attacked, as this side sees it.
export interface Foe extends Near { "who": Target; "kind": string }

// Begun on a tick, at whoever stood there.
export interface Swing { "at": number; "who": Target; "to": Place }

// Whom one attacks, whether it was told to or does so by itself, and where it's fighting its way to, which it goes back to
// once it has strayed.
export interface Fight { "target"?: Target; "isTold"?: boolean; "goal"?: Place; "hasStrayed"?: boolean; "swing"?: Swing }

// What landed in a turn.
export interface Strike { "at": number; "by": number; "kind": string; "who": Target }

// How much each of a side's lost in a turn, by its number.
export type Losses = Record<number, number>;

const isSame = (one: Target | undefined, other: Target | undefined) => one !== undefined && one.team === other?.team && one.unit === other.unit;

const placed = ({ x, y }: Place) => `${String(x)} ${String(y)}`;

// How far apart two are, across or down, whichever is more, so one's as near from corner to corner as side by side.
export function between(one: Standing, other: Standing): number {
	return Math.max(Math.abs(one.x - other.x) - one.shape.w - other.shape.w, Math.abs(one.y - other.y) - one.shape.h - other.shape.h);
}

// Whom one side's attack, which is settled as a turn begins by where everyone is then, so its page and the referee come to
// the same. What a blow does is the referee's to say, as only it has everyone.
export class Fights {
	strikes: Strike[] = [];

	private readonly kinds: Limits["kinds"];
	private readonly march: March;
	private readonly units: Units;
	private readonly wide: number;

	constructor({ ground, kinds }: Limits, units: Units, march: March) {
		this.kinds = kinds;
		this.march = march;
		this.units = units;
		this.wide = ground.tile * FP;
	}

	// Told something else, one lets go of whom it was after. (one that has just struck isn't ready any sooner)
	tell(told: number[], fight: Fight, tick: number) {
		for (const unit of told) {
			const { swing } = this.units.fight[unit];

			this.units.fight[unit] = {
				...fight,
				"swing": swing !== undefined && swing.at + this.blowOf(unit).lands <= tick
					? swing
					: undefined
			};
		}
	}

	attack(told: number[], target: Target, tick: number) {
		this.tell(told.filter((unit) => this.blowOf(unit) !== undefined), { "target": target, "isTold": true }, tick);
	}

	// (after `tick`, the last one played)
	startTurn(tick: number, foes: Foe[]) {
		const { units } = this;
		// Those who are to go somewhere together, by where that is.
		const sent = new Map<string, { "units": number[]; "to": Place }>();
		const send = (unit: number, to: Place) => {
			const group = sent.get(placed(to)) ?? { "units": [], "to": to };

			group.units.push(unit);
			sent.set(placed(to), group);
		};

		this.strikes = [];

		for (const unit of units.entities.filter((each) => this.blowOf(each) !== undefined)) {
			const fight = units.fight[unit];

			this.finish(unit, tick, foes);

			const told = fight.isTold === true
				? foes.find(({ who }) => isSame(who, fight.target))
				: undefined;
			const choices = told === undefined
				? this.choicesFor(unit, foes)
				: [told];

			// (one that's out of sight is let go)
			if (told === undefined) {
				fight.isTold = undefined;
			}

			if (choices.length === 0) {
				this.rest(unit, send);
			} else if (told !== undefined && this.apartFrom(unit, told) > UP_CLOSE * this.wide) {
				const { sent } = units.order;

				if (!units.isGoing(unit) || distance(sent[unit].x - told.x, sent[unit].y - told.y) > GONE_ON * this.wide) {
					send(unit, told);
				}
			} else {
				this.goFor(unit, choices, tick);
			}
		}

		for (const { to, "units": group } of sent.values()) {
			this.march.send(group, to, { "isBack": true });
		}
	}

	private blowOf(unit: number): Blow | undefined {
		return this.kinds[this.units.kind[unit]].attack;
	}

	private reachOf(unit: number): number {
		return Math.round((this.blowOf(unit).range - 1 + LEEWAY) * this.wide);
	}

	private apartFrom(unit: number, foe: Foe, place = this.units.placeOf(unit)): number {
		return between({ ...place, "shape": this.kinds[this.units.kind[unit]].shape }, foe);
	}

	// A blow that's begun lands, unless whoever it's at has gone by then, and it's a while before the next.
	private finish(unit: number, tick: number, foes: Foe[]) {
		const fight = this.units.fight[unit];
		const { swing } = fight;

		const { every, lands } = this.blowOf(unit);

		if (swing === undefined || swing.at + lands <= tick) {
			fight.swing = swing !== undefined && swing.at + every > tick
				? swing
				: undefined;
		} else if (foes.some(({ who }) => isSame(who, swing.who))) {
			this.land(unit, tick);
		} else {
			fight.swing = undefined;
		}
	}

	private land(unit: number, tick: number) {
		const { swing } = this.units.fight[unit];
		const at = swing.at + this.blowOf(unit).lands;

		if (at <= tick + CHECK) {
			this.strikes.push({
				"at": at,
				"by": this.units.numberOf(unit),
				"kind": this.units.kind[unit],
				"who": swing.who
			});
		}
	}

	// Whoever it may go for by itself, the best of them first: those that fight, then the rest, and buildings last. One that's
	// told to go somewhere goes there, unless it's held up. A timid one only fights its way to where it's told to.
	private choicesFor(unit: number, foes: Foe[]): Foe[] {
		const { units } = this;
		const { goal, target } = units.fight[unit];
		const { isTimid, sight } = this.kinds[units.kind[unit]];
		const isGoing = units.isGoing(unit);

		if (isTimid === true && goal === undefined) {
			return [];
		}

		const reach = this.reachOf(unit);
		const isFree = goal !== undefined || target !== undefined || (!isGoing && units.order.next[unit].length === 0);

		if (!isFree && this.march.heldFor(unit) < HELD_UP) {
			return [];
		}

		const rank = ({ kind }: Foe) => (this.kinds[kind].size !== undefined
			? 2
			: this.kinds[kind].attack === undefined || this.kinds[kind].isTimid === true
				? 1
				: 0);

		return foes.map((foe) => ({ "foe": foe, "apart": this.apartFrom(unit, foe) })).filter(({ apart }) => apart <= (isFree
			? Math.max(reach, sight * this.wide)
			: reach)).sort((one, other) => rank(one.foe) - rank(other.foe)
			|| Number(other.apart <= reach) - Number(one.apart <= reach)
			|| Number(isSame(other.foe.who, target)) - Number(isSame(one.foe.who, target))
			|| one.apart - other.apart).map(({ foe }) => foe).slice(0, TRIES);
	}

	private goFor(unit: number, choices: Foe[], tick: number) {
		const { units } = this;
		const { attack, shape } = this.kinds[units.kind[unit]];
		const fight = units.fight[unit];
		const reach = this.reachOf(unit);
		const [first] = choices;
		const last = fight.swing;

		if (!units.isGoing(unit) && this.apartFrom(unit, first) <= reach) {
			const at = Math.max(tick + 1, last === undefined
				? 0
				: last.at + attack.every);

			fight.target = first.who;

			if (at <= tick + CHECK) {
				const { x, y } = first;
				const from = units.placeOf(unit);

				fight.swing = { "at": at, "who": first.who, "to": { "x": x, "y": y } };
				units.faces[unit] = facing(x - from.x, y - from.y);
				this.land(unit, tick);
			}

			return;
		}

		// (it isn't off until it's done)
		if (last !== undefined && tick < last.at + attack.lands) {
			return;
		}

		if (fight.goal === undefined && fight.target === undefined && units.isGoing(unit)) {
			fight.goal = units.order.sent[unit];
		}

		fight.hasStrayed = true;

		const end = units.endOf(unit);
		// (one that can't get to its place looks for another)
		const isOnItsWay = units.isGoing(unit) && this.march.heldFor(unit) < HELD_UP;

		for (const foe of choices) {
			if ((isOnItsWay && this.apartFrom(unit, foe, end) <= reach) || this.march.close(unit, foe, (place) => between({ ...place, "shape": shape }, foe) <= reach && (isOnItsWay || apart(place, end) > 0), reach)) {
				fight.target = foe.who;

				return;
			}
		}

		// (there's no room beside any of them, so it waits for some)
		fight.target = first.who;
		this.march.halt([unit]);
	}

	// Nobody's left to go for, so it goes on to where it was fighting its way to, if it isn't there.
	private rest(unit: number, send: (unit: number, to: Place) => void) {
		const fight = this.units.fight[unit];

		fight.target = undefined;

		if (fight.goal !== undefined && fight.hasStrayed === true) {
			send(unit, fight.goal);
		} else if (!this.units.isGoing(unit)) {
			fight.goal = undefined;
		}

		fight.hasStrayed = undefined;
	}
}

// Anything from half of what's left of a blow once its armour has taken some, up to all of it. It's by who struck whom and
// when, so it's the same wherever it's worked out.
function damageOf({ basic, piercing }: Blow, armor: number, { at, by, who }: Strike): number {
	const most = Math.max(0, basic - armor) + piercing;
	const mixed = Math.imul(at ^ Math.imul(by ^ Math.imul(who.unit, 0xC2B2AE35), 0x9E3779B1), 0x85EBCA6B);

	return most - ((mixed ^ mixed >>> 15) >>> 0) % (Math.floor(most / 2) + 1);
}

interface Fighting { "name": string; "strikes": Strike[]; "lives": Life[]; "numberOf": (unit: number) => number }

// What every side's blows in a turn did to the others', all at once, so two that strike each other down both fall.
export function lossesOf(sides: Fighting[], kinds: Limits["kinds"]): Record<string, Losses> {
	const losses: Record<string, Losses> = Object.fromEntries(sides.map(({ name }) => [name, {}]));

	for (const strike of sides.flatMap(({ strikes }) => strikes)) {
		const { kind, who } = strike;
		const side = sides.find(({ name }) => name === who.team);
		const number = side?.numberOf(who.unit);
		const life = side?.lives[number];

		if (isThere(life) && kinds[life.kind].health !== undefined) {
			losses[who.team][number] = (losses[who.team][number] ?? 0) + damageOf(kinds[kind].attack, kinds[life.kind].armor ?? 0, { ...strike, "who": { ...who, "unit": number } });
		}
	}

	return losses;
}

export const isKilledBy = (hurt: number, life: Life, kinds: Limits["kinds"], tick: number) => kinds[life.kind].health !== undefined && hurt >= healthOf(life, kinds[life.kind], tick);

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { octagon } = await import("./shape");

	const shape = octagon(32);
	const kinds = {
		"footman": {
			"speed": 60,
			"sight": 4,
			"shape": shape,
			"health": 60,
			"armor": 2,
			"attack": { "basic": 6, "piercing": 3, "range": 1, "every": 25, "lands": 9 }
		},
		"farm": {
			"speed": 0,
			"sight": 4,
			"shape": shape,
			"health": 400,
			"armor": 20
		}
	};
	const life = (kind: string): Life => ({ "at": 0, "kind": kind, "x": 0, "y": 0 });
	const strike = (team: string, unit: number, at: number): Strike => ({
		"at": at,
		"by": 0,
		"kind": "footman",
		"who": { "team": team, "unit": unit }
	});
	const counts = { "footman": new Set<number>(), "farm": new Set<number>() };

	// from half of what armour lets through to all of it, the same for both, and at once
	for (let at = 0; at < 200; at += 1) {
		const { blue, red } = lossesOf([
			{
				"name": "blue",
				"strikes": [strike("red", 10, at), strike("red", 11, at)],
				"lives": [life("footman")],
				"numberOf": (unit) => unit
			},
			{
				"name": "red",
				"strikes": [strike("blue", 0, at)],
				"lives": [life("footman"), life("farm")],
				"numberOf": (unit) => unit - 10
			}
		], kinds);

		counts.footman.add(red[0]).add(blue[0]);
		counts.farm.add(red[1]);
	}

	assert.deepEqual([...counts.footman].sort((one, other) => one - other), [4, 5, 6, 7]);
	assert.deepEqual([...counts.farm].sort((one, other) => one - other), [2, 3]);
}
