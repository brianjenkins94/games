import type { Border, Near } from "./border";
import type { Ground } from "./ground";
import type { Kind, Limits } from "./history";
import type { Box } from "./nearby";
import type { Shape, Standing } from "./shape";
import type { Body, Move, Place } from "./simulation";
import type { Leg, Units } from "./units";
import type { Field } from "./way";
import { bordersOf, isWithin, mostIn, TOUCHING } from "./border";
import { apart } from "./ground";
import { CHECK } from "./history";
import { boxOf, Nearby } from "./nearby";
import { gap, keepsOff, nearest, sum } from "./shape";
import { distance, FP, isStill, run } from "./simulation";
import { LOOKED_OVER, SLACK, Ways } from "./way";

// How far from their middle those sent together may be and keep the shape they're in, in tiles.
const SPREAD = 8;
// How far ahead one looks for someone standing in its way, and how far on it comes back to it, in tiles.
const AHEAD = 3;
const BACK_BY = 6;
// How near its place one is when it finds it taken, in tiles, as further off it may be free by then.
const NEAR_PLACE = 2;
// How long one that's held up waits before it gives up, and before it looks for a way round again, in ticks.
const PATIENCE = 36;
// (and how many times as long with one of another side's near that's going somewhere too, and how near, in tiles)
const FOR_GOING = 12;
const GOING_NEAR = 4;
const LOOK_AGAIN = 10;
// (there's no way through a crowd until it has moved on)
const LOOK_AGAIN_AT_OTHERS = 20;
// (and what each new way costs it of that, or one could look for ways forever)
const NEW_WAY = 3;
// How many ticks' worth of room one that waited wants before it goes on.
const ROOM_TO_GO = 4;
// How long one's held up by its own side's before it asks them to make way, how long it goes on asking, in ticks, and how
// far ahead of it, in tiles.
const ASKS_AFTER = 3;
const ASKS_FOR = 20;
const LANE = 3;
// (and how long before it goes around those that can't)
const ASKED_ENOUGH = 12;
// (and before it lets everyone else go first, and for how long, or the same ones would be in each other's way forever)
const LETS_GO_AFTER = 36;
const LETS_GO_FOR = 72;
// How many places one can be told to go to after the one it's going to.
const MOST_NEXT = 32;

// Where one that asks for room is going. The lower its rank, the more who make way for it.
interface Lane { "places": Place[]; "box": Box; "rank": number; "shape": Shape }

// What's its own of the ground between it and the other sides', this turn, from where it began it.
interface Part { "from": Place; "borders": Border[] }

// What it goes by between turns, besides the units.
export interface Marched { "last": string; "others": Near[]; "ways": Record<string, Field[]> }

// One side's units, of which no two are ever in one place. Whoever checks one has only its moves, so why it stopped or
// went around is nobody else's to know.
export class March {
	private readonly ground: Ground;
	private readonly kinds: Record<string, Kind>;
	private readonly units: Units;
	// (by the shape they're for)
	private readonly ways = new Map<Ground, Ways>();
	// Who was sent where last.
	private last: string;
	// Those of the other sides, and their buildings, as the turn began.
	private others: Near[];
	private othersNearby = new Nearby<Near>();
	private theirBuildings = new Nearby<Near>();
	private parts = new Map<number, Part>();
	// How far the widest reaches from its middle, and the fastest goes in a turn.
	private readonly widest: number;
	private readonly furthest: number;
	private readonly widestBuilding: number;

	constructor({ ground, kinds }: Limits, units: Units, { last = "", others = [], ways = {} }: Partial<Marched> = {}) {
		this.last = last;
		this.know(others);
		this.ground = ground;
		this.kinds = kinds;
		this.units = units;
		[this.widest, this.widestBuilding] = [false, true].map((isBuilding) => Math.max(0, ...Object.values(kinds).filter(({ size }) => (size !== undefined) === isBuilding).map(({ shape }) => Math.max(shape.w, shape.h))));
		this.furthest = Math.max(...Object.values(kinds).map(mostIn));

		for (const [shape, fields] of Object.entries(ways)) {
			const fits = ground.fitting(Object.values(kinds).find((kind) => named(kind.shape) === shape).shape);

			this.ways.set(fits, new Ways(fits, fields));
		}
	}

	get state(): Marched {
		return {
			"last": this.last,
			"others": this.others,
			"ways": Object.fromEntries([...this.ways].map(([{ shape }, ways]) => [named(shape), ways.state]))
		};
	}

	// What's in sight of the others' as a turn begins is all it goes by until the next.
	startTurn(others: Near[]) {
		const { units } = this;

		for (const unit of units.entities) {
			units.moves[unit] = [];
		}

		this.know(others);
		this.parts = new Map(units.entities.map((unit) => [
			unit,
			{
				"from": units.placeOf(unit),
				"borders": this.bordersOf(unit)
			}
		]));
	}

	private know(others: Near[]) {
		this.others = others;
		this.othersNearby = new Nearby();
		this.theirBuildings = new Nearby();

		for (const other of others) {
			(other.site === undefined
				? this.othersNearby
				: this.theirBuildings).put(other, other);
		}
	}

	// Together they keep the shape they're in, at the pace of the slowest. From far apart, or sent to the same place again,
	// they close up, each at its own. Sent there next, each goes on as it gets to where it was going, in the shape they'll
	// be in by then.
	send(told: number[], place: Place, { isBack = false, isFighting, isNext = false, speed }: { "isBack"?: boolean; "isFighting"?: boolean; "isNext"?: boolean; "speed"?: number } = {}) {
		const { units } = this;
		const { next } = units.order;
		const sent = told.filter((unit) => !isNext || next[unit].length < MOST_NEXT);

		if (sent.length === 0) {
			return;
		}

		// (one that goes back to where it was going goes on from there)
		if (!isNext && !isBack) {
			this.forgetNext(sent);
		}

		const from = new Map(sent.map((unit) => [
			unit,
			isNext
				? this.lastOf(unit)
				: units.placeOf(unit)
		]));
		// (who stands where by the time they set off again is for then)
		const taken = isNext
			? []
			: this.takenBut(sent);
		const middle = middleOf([
			...from.values()
		]);
		const asked = `${[...sent].sort((one, other) => one - other).join(" ")} to ${this.ground.tileAt(place).join(" ")}`;
		const isSpread = Math.max(...[
			...from.values()
		].map((each) => far(each, middle))) > SPREAD * this.wide;
		const places = sent.length > 1 && (asked === this.last || isSpread)
			? this.closeUp(from, middle, place, taken)
			: this.keepShape(from, middle, place, taken);
		const order = this.nextOrder();
		const pace = Math.min(...sent.map((unit) => this.kindOf(unit).speed));
		const legs = new Map([...places].map(([unit, to]) => [
			unit,
			{
				"to": to,
				"order": order,
				"speed": Math.min(speed ?? Infinity, isSpread || speed !== undefined
					? this.kindOf(unit).speed
					: pace),
				"isFighting": isFighting === true
					? true
					: undefined
			}
		]));

		this.last = asked;

		if (isNext) {
			for (const [unit, leg] of legs) {
				next[unit] = [...next[unit], leg];
			}
		} else {
			this.setOut(legs);
		}
	}

	// Each rests where it is, or no more than about a tile on, as they rest in line with the tiles.
	stop(told: number[]) {
		this.forgetNext(told);
		this.halt(told);
	}

	halt(told: number[]) {
		const { units } = this;
		const going = told.filter((unit) => units.isGoing(unit));
		const claimed = this.takenBut(going);
		const order = this.nextOrder();

		this.last = "";

		for (const unit of going) {
			const from = units.placeOf(unit);
			const to = this.waysOf(unit).findPlace(from, this.nearestInLine(unit, this.justAhead(unit)), claimed) ?? from;

			claimed.push(this.standing(unit, to));
			this.setOut(new Map([
				[
					unit,
					{
						"to": to,
						"order": order,
						"speed": units.order.speed[unit]
					}
				]
			]));
		}
	}

	// To the nearest place that will do beside another, if there's one.
	close(unit: number, other: Near, willDo: (place: Place) => boolean, reach: number): boolean {
		const { units } = this;
		const { shape } = this.kindOf(unit);
		const far = reach + Math.max(shape.w, shape.h) + Math.max(other.shape.w, other.shape.h);
		const place = this.waysOf(unit).findBy(units.placeOf(unit), other, far, willDo, this.takenBut([unit]));

		if (place !== undefined) {
			this.setOut(new Map([
				[
					unit,
					{
						"to": place,
						"order": this.nextOrder(),
						"speed": this.kindOf(unit).speed
					}
				]
			]));
		}

		return place !== undefined;
	}

	// Those who've got to where they were going go on to what's next, and those sent there together who got here at once go
	// together.
	private goOn() {
		const { units } = this;
		const { next } = units.order;
		const groups = new Map<number, number[]>();

		for (const unit of units.standing.filter((each) => next[each].length > 0 && units.fight[each].target === undefined)) {
			const [{ order }] = next[unit];

			groups.set(order, [
				...groups.get(order) ?? [],
				unit
			]);
		}

		for (const group of groups.values()) {
			const claimed = this.takenBut(group);
			const legs = new Map<number, Leg>();

			for (const unit of group) {
				const [leg, ...rest] = next[unit];
				const from = units.placeOf(unit);
				const to = this.waysOf(unit).findPlace(from, leg.to, claimed) ?? from;

				next[unit] = rest;
				claimed.push(this.standing(unit, to));
				legs.set(unit, { ...leg, "to": to });
			}

			this.setOut(legs);

			for (const [unit, { isFighting, to }] of legs) {
				units.fight[unit] = {
					"goal": isFighting === true
						? to
						: undefined,
					"swing": units.fight[unit].swing
				};
			}
		}
	}

	private setOut(legs: Map<number, Leg>) {
		const { units } = this;
		const sent = [
			...legs.keys()
		];
		const standing = this.everyoneStanding(sent);
		const middle = middleOf(sent.map((unit) => units.placeOf(unit)));
		const [lead, ...rest] = [...sent].sort((one, other) => far(units.placeOf(one), middle) - far(units.placeOf(other), middle));
		const led = far(units.placeOf(rest.at(-1) ?? lead), middle) <= SPREAD * this.wide
			? {
					"from": units.placeOf(lead),
					"way": this.waysOf(lead).find(units.placeOf(lead), legs.get(lead).to, standing)
				}
			: undefined;

		for (const [unit, { order, speed, to }] of legs) {
			units.setWay(unit, unit === lead && led !== undefined
				? led.way
				: led !== undefined
					? this.waysOf(unit).findBeside(led, units.placeOf(unit), to, standing)
					: this.waysOf(unit).find(units.placeOf(unit), to, standing));
			units.order.speed[unit] = speed;
			units.order.sent[unit] = to;
			units.order.number[unit] = order;
			this.setOff(unit);
		}
	}

	private nextOrder(): number {
		const { next, number } = this.units.order;

		return 1 + Math.max(0, ...this.units.entities.flatMap((unit) => [
			number[unit],
			...next[unit].map(({ order }) => order)
		]));
	}

	private forgetNext(told: number[]) {
		for (const unit of told) {
			this.units.order.next[unit] = [];
		}
	}

	// Where it'll be once it's done all it's told.
	private lastOf(unit: number): Place {
		return this.units.order.next[unit].at(-1)?.to ?? this.units.endOf(unit);
	}

	// Where everyone else stands, or will.
	private takenBut(sent: number[]): Standing[] {
		const { units } = this;

		return [
			...this.others.filter(isStill),
			...units.entities.filter((unit) => !sent.includes(unit)).map((unit) => this.standing(unit, units.endOf(unit))),
			...units.buildings.map((building) => this.standing(building))
		];
	}

	// These tiles have been seen to block.
	learn(tiles: [number, number][]) {
		this.ground.learn(tiles);
		this.findOthers((ground, from, to) => ground.isCut(from, to, tiles));
	}

	// A building's in the way from now on, or isn't any more.
	put(building: Standing) {
		this.ground.put(building);
		this.findOthers((ground, from, to) => ground.isCutBy(from, to, building));
	}

	take(building: Place) {
		this.ground.take(building);
		this.forgetWays();
	}

	// Whoever stands on a building's ground, or is to, goes to the nearest place that isn't.
	clear(site: Standing) {
		const { units } = this;
		const isOnIt = (unit: number, place: Place) => gap(this.standing(unit, place), site) < -SLACK * FP;

		for (const unit of units.entities.filter((each) => isOnIt(each, units.endOf(each)))) {
			const from = units.placeOf(unit);
			const to = this.waysOf(unit).findPlace(from, units.endOf(unit), this.takenBut([unit]));

			if (to !== undefined) {
				this.setOut(new Map([
					[
						unit,
						{
							"to": to,
							"order": this.nextOrder(),
							"speed": units.isGoing(unit)
								? units.order.speed[unit]
								: this.kindOf(unit).speed
						}
					]
				]));
			}
		}
	}

	private forgetWays() {
		for (const ways of this.ways.values()) {
			ways.forget();
		}
	}

	// Whoever's way is cut finds another from where it is.
	private findOthers(isCut: (ground: Ground, from: Place, to: Place) => boolean) {
		const { units } = this;

		this.forgetWays();

		for (const unit of units.going.filter((each) => units.wayOf(each).some((there, index, way) => isCut(this.groundOf(each), way[index - 1] ?? units.placeOf(each), there)))) {
			const from = units.placeOf(unit);
			const ways = this.waysOf(unit);
			const taken = this.takenBut([unit]);
			const place = ways.findPlace(from, units.order.sent[unit], taken) ?? ways.findPlace(from, this.nearestInLine(unit), taken);
			const standing = this.everyoneStanding([]);

			units.setWay(unit, place === undefined
				? []
				: ways.find(from, place, standing));
			units.order.cutOff[unit] += 1;
			units.wait.held[unit] = undefined;
			units.wait.aside[unit] = undefined;
		}
	}

	// (as it goes from here on)
	private setOff(unit: number) {
		const { wait } = this.units;

		wait.held[unit] = undefined;
		wait.asks[unit] = 0;
		wait.still[unit] = 0;
		wait.aside[unit] = undefined;
		wait.stood[unit] = false;
		wait.letsGo[unit] = 0;
	}

	private bordersOf(unit: number): Border[] {
		const body = this.units.bodyOf(unit);

		return bordersOf({
			...body,
			...this.kindOf(unit)
		}, [
			...this.othersNearby.around([body], this.reachOf(unit) + 2 * this.furthest),
			...this.theirBuildings.around([body], this.reachOf(unit) + this.widestBuilding + this.furthest)
		]);
	}

	// Nobody steps into another. The sooner one gets to its place the sooner it goes, and those in its way that aren't getting
	// out of it make way, so no two wait for each other.
	step(tick: number) {
		const { units } = this;
		const { wait } = units;

		this.goOn();

		for (const unit of units.entities) {
			if (units.isGoing(unit) && wait.asks[unit] > 0 && wait.still[unit] > 0 && wait.still[unit] % ASKED_ENOUGH === 0) {
				const lane = this.laneOf(unit, 0);

				if (!this.trade(unit, this.thoseIn(lane).filter((each) => each !== unit))) {
					this.stirThoseIn(lane);
				}
			}
		}

		const left = new Map(units.going.map((unit) => [
			unit,
			leftOf({
				"body": units.placeOf(unit),
				"way": units.wayOf(unit)
			})
		]));
		const { speed } = units.order;
		const queue = [...left].sort((one, other) => this.lastness(one[0]) - this.lastness(other[0]) || one[1] / speed[one[0]] - other[1] / speed[other[0]]).map(([unit]) => unit);
		const lanes = new Nearby<Lane>();
		const ranks = new Map<number, number>();

		// (one that makes way goes before all but whoever it's for, or it could be shut in)
		for (const [index, unit] of queue.entries()) {
			const rank = Math.min(index, ...this.lanesBy(unit, lanes).filter((lane) => !this.isOff(lane, unit)).map((lane) => Math.floor(lane.rank) + (index + 1) / (queue.length + 1)));

			ranks.set(unit, rank);

			if (wait.asks[unit] > 0) {
				wait.asks[unit] -= 1;
				putLane(lanes, this.laneOf(unit, rank));
			}
		}

		const looked = new Set<number>();

		while (queue.length > 0) {
			const unit = queue.shift();
			const before = this.lanesBy(unit, lanes, ranks.get(unit));

			if (!looked.has(unit)) {
				this.look(unit, left.get(unit));

				if (wait.still[unit] > 0 && wait.still[unit] % ASKED_ENOUGH === 0 && wait.held[unit].lookAt <= LOOK_AGAIN) {
					this.goAround(unit, true, 0);
				}

				// (each in its own tick of the turn, or in a crowd they'd all choose again on every one)
				if ((tick + unit) % CHECK === 0) {
					this.makeWay(unit, lanes, ranks.get(unit));
				}
			}

			// (whoever's in front goes first, so they go on together)
			const front = looked.has(unit)
				? []
				: this.inWayOf(unit, this.stepOf(unit, tick).wanted).filter((each) => queue.includes(each) && !looked.has(each));

			looked.add(unit);

			if (front.length > 0) {
				queue.unshift(...front.flatMap((each) => queue.splice(queue.indexOf(each), 1)), unit);

				continue;
			}

			const from = units.placeOf(unit);
			const isBlocked = this.go(unit, tick, before);

			wait.still[unit] = apart(from, units.placeOf(unit)) === 0
				? wait.still[unit] + 1
				: 0;

			wait.letsGo[unit] = Math.max(0, wait.letsGo[unit] - 1);

			if (wait.still[unit] > 0 && wait.still[unit] % LETS_GO_AFTER === 0 && before.every((lane) => this.isOff(lane, unit))) {
				wait.letsGo[unit] = LETS_GO_FOR;
			}

			if (isBlocked && wait.still[unit] >= ASKS_AFTER) {
				wait.asks[unit] = ASKS_FOR;
			}
		}
	}

	// (one that stood in its place goes after the rest, and one that lets the others go first after them)
	private lastness(unit: number): number {
		const { letsGo, stood } = this.units.wait;

		return (letsGo[unit] > 0
			? 2
			: 0) + Number(stood[unit]);
	}

	private laneOf(unit: number, rank: number): Lane {
		const places: Place[] = [
			this.units.placeOf(unit)
		];
		let left = LANE * this.wide;

		for (const there of this.units.wayOf(unit)) {
			const here = places.at(-1);
			const far = distance(there.x - here.x, there.y - here.y);
			const part = Math.min(1, left / far);

			places.push({ "x": here.x + Math.trunc((there.x - here.x) * part), "y": here.y + Math.trunc((there.y - here.y) * part) });
			left -= far;

			if (left <= 0) {
				break;
			}
		}

		return {
			"places": places,
			"box": boxOf(places),
			"rank": rank,
			"shape": this.kindOf(unit).shape
		};
	}

	// How far out of a lane one is, or in it, below 0.
	private outOf({ places, shape }: Lane, unit: number, place: Place = this.units.placeOf(unit)): number {
		const both = sum(shape, this.kindOf(unit).shape);

		return Math.min(...places.slice(1).map((there, index) => nearest(places[index], there, place, both)));
	}

	private isOff(lane: Lane, unit: number, place: Place = this.units.placeOf(unit)): boolean {
		const { box, shape } = lane;
		const { h, w } = this.kindOf(unit).shape;
		const { x, y } = place;

		return x < box.left - w - shape.w || x > box.right + w + shape.w || y < box.top - h - shape.h || y > box.bottom + h + shape.h || this.outOf(lane, unit, place) >= -TOUCHING;
	}

	private thoseIn(lane: Lane): number[] {
		return this.units.around(lane.places, Math.max(lane.shape.w, lane.shape.h) + this.widest).filter((each) => !this.isOff(lane, each) && !this.units.isFighting(each));
	}

	// (those of a lower rank that come as near as `by` to it)
	private lanesBy(unit: number, lanes: Nearby<Lane>, rank = Infinity, by = this.wide): Lane[] {
		return lanes.around([
			this.units.placeOf(unit)
		], this.reachOf(unit) + LANE * this.wide + by).filter((lane) => lane.rank < rank);
	}

	// It's all the same which of those sent together stands where, so one trades places with whoever's in its way, if that
	// leaves neither as far to go.
	private trade(unit: number, inWay: number[]): boolean {
		const { units } = this;
		const { next, number, sent } = units.order;
		const goes = (each: number, to: number) => (far(units.placeOf(each), units.endOf(to)) / FP) ** 2;
		const saves = (each: number) => goes(unit, unit) + goes(each, each) - goes(unit, each) - goes(each, unit);
		const [other] = inWay.filter((each) => number[each] === number[unit] && number[unit] > 0 && this.waysOf(each) === this.waysOf(unit) && saves(each) > 0).sort((one, two) => saves(two) - saves(one));

		if (other === undefined) {
			return false;
		}

		const standing = this.everyoneStanding([unit, other]);
		const places = [
			units.endOf(other),
			units.endOf(unit)
		];

		for (const [index, each] of [unit, other].entries()) {
			units.setWay(each, this.waysOf(each).find(units.placeOf(each), places[index], standing));
			sent[each] = places[index];
			this.setOff(each);
		}

		// (and wherever they're sent next together, or they'd cross each other's way to it)
		const nexts = [next[unit], next[other]];

		for (const [index, each] of [unit, other].entries()) {
			next[each] = nexts[index].map((leg) => ({ ...leg, "to": nexts[1 - index].find(({ order }) => order === leg.order)?.to ?? leg.to }));
		}

		return true;
	}

	// Those standing in the way of one that can't get around them step out of it, and back once it's gone by.
	private stirThoseIn(lane: Lane) {
		const { units } = this;
		const lanes = new Nearby<Lane>();

		putLane(lanes, lane);

		for (const unit of this.thoseIn(lane).filter((each) => !units.isGoing(each))) {
			const home = units.placeOf(unit);

			units.setWay(unit, [home]);
			this.makeWay(unit, lanes);

			if (apart(units.wayOf(unit)[0], home) === 0) {
				units.setWay(unit, []);
			} else {
				units.order.speed[unit] = this.kindOf(unit).speed;
				units.order.sent[unit] = home;
				units.wait.held[unit] = undefined;
				units.wait.asks[unit] = 0;
				units.wait.still[unit] = 0;
				units.wait.stood[unit] = true;
				units.wait.letsGo[unit] = LETS_GO_FOR;
			}
		}
	}

	private isMakingWay(unit: number): boolean {
		const aside = this.units.wait.aside[unit];

		return aside !== undefined && this.units.wayOf(unit).some((place) => apart(place, aside) === 0);
	}

	// To the nearest place that's out of the way of all who go before it, and on from there once they've gone by.
	private makeWay(unit: number, askers: Nearby<Lane>, rank?: number) {
		const { units } = this;
		const { aside } = units.wait;
		const still = units.wait.still[unit];

		const inWayOf = this.lanesBy(unit, askers, rank).filter((lane) => !this.isOff(lane, unit));

		if (inWayOf.length === 0) {
			return;
		}

		const far = LOOKED_OVER * this.wide;
		const lanes = this.lanesBy(unit, askers, rank, far);
		const first = inWayOf.reduce((one, other) => (other.rank < one.rank
			? other
			: one));
		// (what it goes past may have moved since)
		const looksAgain = still > 0 && still % (still < ASKED_ENOUGH
			? ASKS_AFTER
			: ASKED_ENOUGH) === 0;

		if (!looksAgain && this.isMakingWay(unit) && this.isOff(first, unit, aside[unit])) {
			return;
		}

		const ways = this.waysOf(unit);
		const from = units.placeOf(unit);
		const to = units.endOf(unit);
		const others = this.othersBy(unit, [from], far);
		const standing = [
			...others,
			...this.matesBy(unit, [from], far).filter((each) => !units.isGoing(each)).map((each) => this.standing(each))
		];
		const everyone = [
			...others,
			...this.matesBy(unit, [from], far).map((each) => this.standing(each))
		];

		const asker = { ...first.places[0], "shape": first.shape };

		// (past everyone, or else for the first alone, or else past those who can go out of its way in turn, but never past
		// whoever it's for)
		for (const { near, asking } of [
			{ "near": everyone, "asking": lanes },
			{
				"near": everyone,
				"asking": [first]
			},
			{
				"near": [...standing, asker],
				"asking": [first]
			},
			{
				"near": [...others, asker],
				"asking": [first]
			}
		]) {
			const out = ways.findOut(from, (place) => asking.every((lane) => this.isOff(lane, unit, place)) && !this.isTaken(unit, place, near), near);

			if (out !== undefined) {
				const place = out.at(-1);

				aside[unit] = place;
				units.setWay(unit, [
					...ways.straighten(from, out, near),
					...ways.find(place, to, this.everyoneStanding([unit]))
				]);

				return;
			}
		}
	}

	private get wide(): number {
		return this.ground.tile * FP;
	}

	private kindOf(unit: number): Kind {
		return this.kinds[this.units.kind[unit]];
	}

	private groundOf(unit: number): Ground {
		return this.ground.fitting(this.kindOf(unit).shape);
	}

	private standing(unit: number, { x, y }: Place = this.units.placeOf(unit)): Standing {
		return { "x": x, "y": y, "shape": this.kindOf(unit).shape };
	}

	private everyoneStanding(but: number[]): Standing[] {
		return [
			...this.others.filter(isStill),
			...this.units.standing.filter((each) => !but.includes(each)).map((each) => this.standing(each)),
			...this.units.buildings.map((building) => this.standing(building))
		];
	}

	private reachOf(unit: number): number {
		const { h, w } = this.kindOf(unit).shape;

		return Math.max(w, h) + this.widest + TOUCHING;
	}

	// The others of its own side that come as near as `by` to it at any of these places, and some that don't.
	private matesBy(unit: number, places: Place[], by = 0): number[] {
		return this.units.around(places, this.reachOf(unit) + by).filter((each) => each !== unit);
	}

	// (and whatever's built, whoever's it is)
	private othersBy(unit: number, places: Place[], by = 0): Standing[] {
		const reach = this.reachOf(unit) + by;

		return [
			...this.othersNearby.around(places, reach).filter(isStill),
			...this.theirBuildings.around(places, reach + this.widestBuilding),
			...this.units.buildingsAround(places, reach + this.widestBuilding).map((building) => this.standing(building))
		];
	}

	private standingBy(unit: number, places: Place[], by = 0): Standing[] {
		return [
			...this.othersBy(unit, places, by),
			...this.matesBy(unit, places, by).filter((each) => !this.units.isGoing(each)).map((each) => this.standing(each))
		];
	}

	private waysOf(unit: number): Ways {
		const ground = this.groundOf(unit);

		if (!this.ways.has(ground)) {
			this.ways.set(ground, new Ways(ground));
		}

		return this.ways.get(ground);
	}

	private keepShape(from: Map<number, Place>, middle: Place, place: Place, taken: Standing[]): Map<number, Place> {
		const claimed = [...taken];
		const places = new Map<number, Place>();
		const wanted = [...from].map(([unit, { x, y }]) => ({
			"unit": unit,
			"to": this.lineUp(unit, place, x - middle.x, y - middle.y)
		}));

		// (who can have the place it wants, first, or one that can't may take it)
		for (const { unit, to } of wanted.sort((one, other) => Number(this.canStand(other.unit, other.to)) - Number(this.canStand(one.unit, one.to)))) {
			this.claim(unit, from.get(unit), to, claimed, places);
		}

		return wanted.every(({ to, unit }) => apart(to, places.get(unit)) === 0)
			? places
			: this.handOut(places, from, middle);
	}

	// Where the ground breaks their shape up, the furthest place goes to whoever's nearest it, of those it fits that can get
	// there, or others would stand around it first and shut it off.
	private handOut(places: Map<number, Place>, from: Map<number, Place>, middle: Place): Map<number, Place> {
		const handed = new Map<number, Place>();
		const furthest = [...places].sort(([, one], [, other]) => far(other, middle) - far(one, middle));

		for (const [has, place] of furthest) {
			const [unit] = [
				...places.keys()
			].filter((each) => !handed.has(each) && (each === has || (this.waysOf(each) === this.waysOf(has) && this.waysOf(each).canReach(from.get(each), place)))).sort((one, other) => far(from.get(one), place) - far(from.get(other), place));

			handed.set(unit, place);
		}

		return handed;
	}

	private closeUp(from: Map<number, Place>, middle: Place, place: Place, taken: Standing[]): Map<number, Place> {
		const sent = [
			...from.keys()
		];
		// (as far from each other as the widest needs)
		const wide = Math.max(...sent.map((unit) => 2 * this.kindOf(unit).shape.w));
		const claimed = [...taken];
		const places = new Map<number, Place>();
		const across = Math.round(Math.sqrt(sent.length));
		const down = Math.ceil(sent.length / across);
		const block = sent.map((_, index) => ({
			"x": (index % across - (across - 1) / 2) * wide,
			"y": (Math.floor(index / across) - (down - 1) / 2) * wide
		})).sort((one, other) => distance(place.x + one.x - middle.x, place.y + one.y - middle.y) - distance(place.x + other.x - middle.x, place.y + other.y - middle.y));

		for (const { x, y } of block) {
			const to = { "x": place.x + x, "y": place.y + y };
			const [unit] = sent.filter((each) => !places.has(each)).sort((one, other) => far(from.get(one), to) - far(from.get(other), to));

			this.claim(unit, from.get(unit), this.lineUp(unit, place, x, y), claimed, places);
		}

		return places;
	}

	// One of a group rests in the middle of a tile, so they're in line with each other, and all of them as far off it as the
	// place they're sent to is, by a quarter of a tile at most. It's the nearest such place, so half a tile off at most.
	private lineUp(unit: number, place: Place, across: number, down: number): Place {
		const middle = this.ground.middleOf(...this.ground.tileAt(place));
		const quarter = this.wide / 4;
		const [x, y] = [place.x - middle.x, place.y - middle.y].map((by) => Math.min(Math.max(Math.round(by / quarter), -1), 1) * quarter);

		return this.inLine(unit, { "x": place.x + across, "y": place.y + down }, { "x": x, "y": y });
	}

	private inLine(unit: number, place: Place, off: Place): Place {
		const ground = this.groundOf(unit);
		const tile = ground.middleOf(...ground.tileAt({ "x": place.x - off.x, "y": place.y - off.y }));

		return { "x": tile.x + off.x, "y": tile.y + off.y };
	}

	// (not quite half a tile, or one in the middle of a tile might go on a whole one)
	private justAhead(unit: number): Place {
		const { x, y } = this.units.placeOf(unit);
		const [to] = this.units.wayOf(unit);
		const [dx, dy] = [to.x - x, to.y - y];
		const part = Math.min(1, 0.49 * this.wide / Math.max(1, distance(dx, dy)));

		return { "x": x + Math.trunc(dx * part), "y": y + Math.trunc(dy * part) };
	}

	// The nearest place to where it is that's in line with where it was sent.
	private nearestInLine(unit: number, place = this.units.placeOf(unit)): Place {
		const ground = this.groundOf(unit);
		const sent = this.units.order.sent[unit];
		const middle = ground.middleOf(...ground.tileAt(sent));

		return this.inLine(unit, place, { "x": sent.x - middle.x, "y": sent.y - middle.y });
	}

	// (one that can get nowhere near stays as it is)
	private claim(unit: number, from: Place, to: Place, claimed: Standing[], places: Map<number, Place>) {
		const found = this.waysOf(unit).findPlace(from, to, claimed) ?? this.lastOf(unit);

		claimed.push(this.standing(unit, found));
		places.set(unit, found);
	}

	private canStand(unit: number, place: Place): boolean {
		return this.groundOf(unit).canStand(place);
	}

	// Another place, as near as there is, for one whose own is taken.
	private giveWay(unit: number, to: Place) {
		const { units } = this;
		const standing = this.everyoneStanding([unit]);
		const from = units.placeOf(unit);
		const ways = this.waysOf(unit);
		const place = ways.findPlace(from, to, [
			...standing,
			...units.going.filter((each) => each !== unit).map((each) => this.standing(each, units.endOf(each)))
		]);

		units.setWay(unit, place === undefined
			? []
			: ways.find(from, place, standing));
	}

	private look(unit: number, left: number) {
		const { units } = this;
		const held = units.wait.held[unit] ?? {
			"ticks": 0,
			"left": left,
			"lookAt": 0,
			"gaveUp": false
		};

		units.wait.held[unit] = held;

		if (left < held.left - this.wide) {
			held.left = left;
			held.ticks = 0;
			held.gaveUp = false;
		}

		if (held.ticks >= PATIENCE) {
			// (and where it is, if it can't get even to the nearest place, but not between tiles)
			if (held.gaveUp && apart(units.placeOf(unit), this.nearestInLine(unit)) === 0) {
				units.setWay(unit, []);
			} else {
				this.giveWay(unit, this.nearestInLine(unit));
			}

			units.wait.held[unit] = { ...held, "ticks": 0, "gaveUp": true };
		} else if (left <= NEAR_PLACE * this.wide && this.isTaken(unit, units.endOf(unit), this.standingBy(unit, [
			units.endOf(unit)
		]))) {
			this.wait(unit, NEW_WAY);
			this.giveWay(unit, units.endOf(unit));
		} else if (held.lookAt > 0) {
			held.lookAt -= 1;
		} else if (!this.isMakingWay(unit)) {
			// (one that's making way gets there first, or it'd turn back at once)
			this.goAround(unit);
		}
	}

	private wait(unit: number, ticks: number) {
		this.units.wait.held[unit].ticks += this.isAmongOthers(unit)
			? ticks / FOR_GOING
			: ticks;
	}

	// How long one has got no nearer to where it's going.
	heldFor(unit: number): number {
		const { ticks = 0 } = this.units.wait.held[unit] ?? {};

		return this.isAmongOthers(unit)
			? ticks * FOR_GOING
			: ticks;
	}

	private isAmongOthers(unit: number): boolean {
		return this.othersNearby.around([
			this.units.placeOf(unit)
		], this.reachOf(unit) + GOING_NEAR * this.wide).some((each) => each.move !== undefined && gap(this.standing(unit), each) < GOING_NEAR * this.wide);
	}

	// Past whoever's standing in the way, or stopped on the way too, and back to it further on.
	private goAround(unit: number, isPastGoing = false, costs = NEW_WAY) {
		const { units } = this;
		const from = units.placeOf(unit);
		const { shape } = this.kindOf(unit);
		const ways = this.waysOf(unit);
		const along = this.placesAlong(unit);
		const standingNear = (places: Place[], by = 0) => [
			...this.standingBy(unit, places, by),
			...isPastGoing
				? this.matesBy(unit, places, by).filter((each) => units.isGoing(each) && units.wait.still[each] > 0).map((each) => this.standing(each))
				: []
		];
		const ahead = standingNear([
			from,
			...along.slice(0, AHEAD).map(({ place }) => place)
		]);
		const blocked = ahead.length === 0
			? -1
			: along.findIndex(({ place }, index) => index < AHEAD && !keepsOff(along[index - 1]?.place ?? from, place, shape, ahead, TOUCHING));

		if (blocked === -1) {
			return;
		}

		const near = standingNear([from], 2 * (BACK_BY + 1) * this.wide);

		// (the furthest on, or else the nearest: from where neither can be got to, nor can those between)
		const free = along.slice(blocked).filter(({ place }) => !this.isTaken(unit, place, near));

		for (const { next, place } of new Set([
			free.at(-1),
			free[0]
		].filter((each) => each !== undefined))) {
			const either = ways.findUpClose(from, place, near);

			if (either !== undefined) {
				const lefts = this.leftOfOthers(unit, place, near);
				const around = lefts.length === 0
					? either
					: ways.findUpClose(from, place, [
						...near,
						...lefts
					]) ?? either;

				units.setWay(unit, [
					...ways.straighten(from, around, near),
					...units.wayOf(unit).slice(next)
				]);
				this.wait(unit, costs);

				return;
			}
		}

		units.wait.held[unit].lookAt = this.isAmongOthers(unit)
			? LOOK_AGAIN_AT_OTHERS
			: LOOK_AGAIN;
	}

	// It keeps to the right of the other sides', as they do of it, or two that meet would step the same way and meet again.
	// So each of them takes up room to its left as well.
	private leftOfOthers(unit: number, place: Place, near: Standing[]): Standing[] {
		const from = this.units.placeOf(unit);
		const [dx, dy] = [place.x - from.x, place.y - from.y];
		const length = Math.max(1, distance(dx, dy));

		return this.others.filter((each) => each.site === undefined && near.includes(each)).map((each) => ({
			...each,
			"x": each.x + Math.trunc(dy * this.wide / 2 / length),
			"y": each.y - Math.trunc(dx * this.wide / 2 / length)
		}));
	}

	// Its way by the tile, and each turn of it, with which part of it comes after.
	private placesAlong(unit: number): { "place": Place; "next": number }[] {
		const places: { "place": Place; "next": number }[] = [];
		let here = this.units.placeOf(unit);

		for (const [index, there] of this.units.wayOf(unit).entries()) {
			const tiles = Math.ceil(distance(there.x - here.x, there.y - here.y) / this.wide);

			for (let tile = 1; tile <= tiles; tile += 1) {
				places.push(tile === tiles
					? { "place": there, "next": index + 1 }
					: {
							"place": { "x": here.x + Math.trunc((there.x - here.x) * tile / tiles), "y": here.y + Math.trunc((there.y - here.y) * tile / tiles) },
							"next": index
						});

				if (places.length === BACK_BY) {
					return places;
				}
			}

			here = there;
		}

		return places;
	}

	private isTaken(unit: number, place: Place, standing: Standing[]): boolean {
		return standing.some((each) => gap(this.standing(unit, place), each) < -SLACK * FP);
	}

	private inWayOf(unit: number, wanted: Place): number[] {
		const from = this.units.placeOf(unit);
		const { shape } = this.kindOf(unit);

		return this.matesBy(unit, [from, wanted]).filter((each) => this.units.isGoing(each) && !keepsOff(from, wanted, shape, [
			this.standing(each)
		], TOUCHING));
	}

	private stepOf(unit: number, tick: number): { "sent": Move; "next": Body; "wanted": Body } {
		const { units } = this;
		const body = units.bodyOf(unit);
		const { move, x, y } = body;
		const speed = units.order.speed[unit];
		const [to] = units.wayOf(unit);
		const sent = to !== undefined && move?.x === to.x && move.y === to.y && move.speed === speed
			? move
			: {
					"at": tick,
					...to ?? { "x": x, "y": y },
					"speed": speed
				};
		const goTo = (ticks: number) => run({ "x": x, "y": y, "move": sent }, [], 0, ticks);
		const next = goTo(1);

		return {
			"sent": sent,
			"next": next,
			// (those sent together set off together)
			"wanted": isStill(body) && units.wait.still[unit] > 0
				? goTo(ROOM_TO_GO)
				: next
		};
	}

	// Whether someone's in its way.
	private go(unit: number, tick: number, lanes: Lane[]): boolean {
		const { units } = this;
		const part = this.parts.get(unit);
		const moves = units.moves[unit];
		const body = units.bodyOf(unit);
		const { move, x, y } = body;
		const { next, sent, wanted } = this.stepOf(unit, tick);
		const isHeld = !keepsOff(body, wanted, this.kindOf(unit).shape, this.standingBy(unit, [body, wanted]), TOUCHING)
			|| (part !== undefined && !isWithin(part.borders, next.x - part.from.x, next.y - part.from.y));
		const isBlocked = isHeld || this.inWayOf(unit, wanted).length > 0;
		// (nor into the way of one that asked for it)
		const isShut = !this.isMakingWay(unit) && lanes.some((lane) => !this.isOff(lane, unit, wanted) && this.outOf(lane, unit, wanted) < this.outOf(lane, unit));

		if (isBlocked || isShut) {
			// (it says where it waits to go, as the ground between it and the other sides' is split by that)
			if (move?.speed !== 0 || move.x !== sent.x || move.y !== sent.y) {
				const waits = { ...sent, "at": tick, "speed": 0 };

				moves.push(waits);
				units.move[unit] = waits;
			}

			if (isHeld) {
				this.wait(unit, 1);
			}

			return isBlocked;
		}

		if (sent !== move && (units.isGoing(unit) || move !== undefined)) {
			moves.push(sent);
		}

		units.setBody(unit, next);

		if (next.move === undefined) {
			units.setWay(unit, units.wayOf(unit).slice(1));
		}

		return false;
	}
}

const named = ({ d, h, w }: Shape) => [w, h, d].join(" ");

function putLane(lanes: Nearby<Lane>, lane: Lane) {
	lanes.put(lane, lane.places[0]);
}

const far = (one: Place, other: Place) => distance(one.x - other.x, one.y - other.y);

function middleOf(places: Place[]): Place {
	const [x, y] = (["x", "y"] as const).map((axis) => Math.trunc(places.reduce((sum, place) => sum + place[axis], 0) / places.length));

	return { "x": x, "y": y };
}

export function leftOf({ body, way }: { "body": Place; "way": Place[] }): number {
	return way.reduce((sum, place, index) => sum + distance(place.x - (way[index - 1] ?? body).x, place.y - (way[index - 1] ?? body).y), 0);
}
