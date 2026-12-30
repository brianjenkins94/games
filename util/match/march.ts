import type { Border, Near } from "./border";
import type { Ground } from "./ground";
import type { Kind, Limits } from "./history";
import type { Shape, Standing } from "./shape";
import type { Body, Move, Place } from "./simulation";
import { isWithin, TOUCHING } from "./border";
import { apart } from "./ground";
import { gap, keepsOff, nearest, sum } from "./shape";
import { distance, FP, isStill, run } from "./simulation";
import { SLACK, Ways } from "./way";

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

// Where it's going is what's left of its way, the last being its own place to stand. Each part is a move once it's begun.
// It may end up elsewhere than the place it was sent to, if that's taken or can't be got to.
export interface Walker {
	"kind": string;
	"body": Body;
	"moves": Move[];
	"way": Place[];
	"speed": number;
	"sent"?: Place;
	// Which of the orders it was sent by, as those sent together can trade places.
	"order"?: number;
	// How many ticks it's stood still for, and has left to ask for, and where it's making way to.
	"still"?: number;
	"asks"?: number;
	"aside"?: Place;
	"letsGo"?: number;
	// Whether it stood in its place, and goes back there after everyone.
	"stood"?: boolean;
	"held"?: { "ticks": number; "left": number; "lookAt": number; "gaveUp": boolean };
}

// Where one that asks for room is going. The lower its rank, the more who make way for it.
interface Lane { "places": Place[]; "rank": number; "shape": Shape }

// What's its own of the ground between it and the other sides', this turn, from where it began it.
export interface Part { "from": Place; "borders": Border[] }

// One side's units, of which no two are ever in one place. Whoever checks one has only its moves, so why it stopped or
// went around is nobody else's to know.
export class March {
	private readonly ground: Ground;
	private readonly kinds: Record<string, Kind>;
	// (by the shape they're for)
	private readonly ways = new Map<Ground, Ways>();
	private last = "";
	// Those of the other sides, as the turn began.
	private others: Near[] = [];

	constructor({ ground, kinds }: Limits) {
		this.ground = ground;
		this.kinds = kinds;
	}

	// Together they keep the shape they're in, at the pace of the slowest. From far apart, or sent to the same place again,
	// they close up, each at its own.
	send(units: Walker[], chosen: number[], place: Place, speed?: number, others: Standing[] = []) {
		const sent = chosen.map((unit) => units[unit]);
		const standing = [
			...others,
			...units.filter((unit) => !isGoing(unit) && !sent.includes(unit)).map((unit) => this.standing(unit))
		];
		const taken = [
			...others,
			...units.filter((unit) => !sent.includes(unit)).map((unit) => this.standing(unit, placeOf(unit)))
		];
		const middle = middleOf(sent.map(({ body }) => body));
		const asked = `${[...chosen].sort((one, other) => one - other).join(" ")} to ${this.ground.tileAt(place).join(" ")}`;
		const spread = Math.max(...sent.map(({ body }) => distance(body.x - middle.x, body.y - middle.y)));
		const places = sent.length > 1 && (asked === this.last || spread > SPREAD * this.wide)
			? this.closeUp(sent, middle, place, taken)
			: this.keepShape(sent, middle, place, taken);
		const [lead] = [
			...places.keys()
		].sort((one, other) => distance(one.body.x - middle.x, one.body.y - middle.y) - distance(other.body.x - middle.x, other.body.y - middle.y));
		const led = lead !== undefined && spread <= SPREAD * this.wide
			? {
					"from": lead.body,
					"way": this.waysOf(lead).find(lead.body, places.get(lead), standing)
				}
			: undefined;
		const order = 1 + Math.max(0, ...units.map((unit) => unit.order ?? 0));
		const pace = Math.min(...sent.map(({ kind }) => this.kinds[kind].speed));

		this.last = asked;

		for (const [unit, to] of places) {
			Object.assign(unit, {
				"way": unit === lead && led !== undefined
					? led.way
					: led !== undefined
						? this.waysOf(unit).findBeside(led, unit.body, to, standing)
						: this.waysOf(unit).find(unit.body, to, standing),
				"speed": speed ?? (led === undefined
					? this.kinds[unit.kind].speed
					: pace),
				"sent": to,
				"order": order,
				"held": undefined,
				"asks": undefined,
				"still": 0,
				"aside": undefined,
				"stood": false,
				"letsGo": 0
			});
		}
	}

	// Nobody steps into another. The sooner one gets to its place the sooner it goes, and those in its way that aren't getting
	// out of it make way, so no two wait for each other.
	step(units: Walker[], tick: number, seen: Near[] = [], parts = new Map<Walker, Part>()) {
		const others = seen.filter(isStill);

		this.others = seen;

		for (const unit of units) {
			if (isGoing(unit) && unit.asks > 0 && unit.still > 0 && unit.still % ASKED_ENOUGH === 0) {
				const lane = this.laneOf(unit, 0);

				if (!this.trade(unit, units.filter((each) => each !== unit && !this.isOff(lane, each)), units, others)) {
					this.stirThoseIn(lane, units, others);
				}
			}
		}

		const left = new Map(units.filter(isGoing).map((unit) => [
			unit,
			leftOf(unit)
		]));
		const standing = [
			...others,
			...units.filter((unit) => !left.has(unit)).map((unit) => this.standing(unit))
		];
		const queue = [...left].sort((one, other) => lastness(one[0]) - lastness(other[0]) || one[1] / one[0].speed - other[1] / other[0].speed).map(([unit]) => unit);
		const lanes: Lane[] = [];
		const ranks = new Map<Walker, number>();

		// (one that makes way goes before all but whoever it's for, or it could be shut in)
		for (const [index, unit] of queue.entries()) {
			const rank = Math.min(index, ...lanes.filter((lane) => !this.isOff(lane, unit)).map((lane) => Math.floor(lane.rank) + (index + 1) / (queue.length + 1)));

			ranks.set(unit, rank);

			if (unit.asks > 0) {
				unit.asks -= 1;
				lanes.push(this.laneOf(unit, rank));
			}
		}

		const looked = new Set<Walker>();

		while (queue.length > 0) {
			const unit = queue.shift();
			const before = lanes.filter(({ rank }) => rank < ranks.get(unit));
			const mates = units.filter((each) => each !== unit && isGoing(each));

			if (!looked.has(unit)) {
				this.look(unit, units, left.get(unit), standing);

				if (unit.still > 0 && unit.still % ASKED_ENOUGH === 0 && unit.held.lookAt <= LOOK_AGAIN) {
					this.goAround(unit, [
						...standing,
						...mates.filter(({ still }) => still > 0).map((each) => this.standing(each))
					], 0);
				}

				this.makeWay(unit, before, standing, mates, others);
			}

			// (whoever's in front goes first, so they go on together)
			const front = looked.has(unit)
				? []
				: this.inWayOf(unit, this.stepOf(unit, tick).wanted, mates).filter((each) => queue.includes(each) && !looked.has(each));

			looked.add(unit);

			if (front.length > 0) {
				queue.unshift(...front.flatMap((each) => queue.splice(queue.indexOf(each), 1)), unit);

				continue;
			}

			const from = unit.body;
			const isBlocked = this.go(unit, tick, standing, mates, before, parts.get(unit));

			unit.still = apart(from, unit.body) === 0
				? (unit.still ?? 0) + 1
				: 0;

			unit.letsGo = Math.max(0, (unit.letsGo ?? 0) - 1);

			if (unit.still > 0 && unit.still % LETS_GO_AFTER === 0 && before.every((lane) => this.isOff(lane, unit))) {
				unit.letsGo = LETS_GO_FOR;
			}

			if (isBlocked && unit.still >= ASKS_AFTER) {
				unit.asks = ASKS_FOR;
			}

			if (!isGoing(unit)) {
				standing.push(this.standing(unit));
			}
		}
	}

	private laneOf({ body, kind, way }: Walker, rank: number): Lane {
		const places: Place[] = [body];
		let left = LANE * this.wide;

		for (const there of way) {
			const here = places.at(-1);
			const far = distance(there.x - here.x, there.y - here.y);
			const part = Math.min(1, left / far);

			places.push({ "x": here.x + Math.trunc((there.x - here.x) * part), "y": here.y + Math.trunc((there.y - here.y) * part) });
			left -= far;

			if (left <= 0) {
				break;
			}
		}

		return { "places": places, "rank": rank, "shape": this.kinds[kind].shape };
	}

	// How far out of a lane one is, or in it, below 0.
	private outOf({ places, shape }: Lane, { body, kind }: Walker, place: Place = body): number {
		const both = sum(shape, this.kinds[kind].shape);

		return Math.min(...places.slice(1).map((there, index) => nearest(places[index], there, place, both)));
	}

	private isOff(lane: Lane, unit: Walker, place?: Place): boolean {
		return this.outOf(lane, unit, place) >= -TOUCHING;
	}

	// It's all the same which of those sent together stands where, so one trades places with whoever's in its way, if that
	// leaves neither as far to go.
	private trade(unit: Walker, inWay: Walker[], units: Walker[], others: Standing[]): boolean {
		const far = ({ body }: Walker, { x, y }: Place) => (distance(body.x - x, body.y - y) / FP) ** 2;
		const saves = (each: Walker) => far(unit, placeOf(unit)) + far(each, placeOf(each)) - far(unit, placeOf(each)) - far(each, placeOf(unit));
		const [other] = inWay.filter((each) => each.order === unit.order && unit.order !== undefined && this.waysOf(each) === this.waysOf(unit) && saves(each) > 0).sort((one, two) => saves(two) - saves(one));

		if (other === undefined) {
			return false;
		}

		const standing = [
			...others,
			...units.filter((each) => each !== unit && each !== other && !isGoing(each)).map((each) => this.standing(each))
		];
		const places = [
			placeOf(other),
			placeOf(unit)
		];

		for (const [index, each] of [unit, other].entries()) {
			Object.assign(each, {
				"way": this.waysOf(each).find(each.body, places[index], standing),
				"sent": places[index],
				"held": undefined,
				"asks": undefined,
				"still": 0,
				"aside": undefined,
				"stood": false,
				"letsGo": 0
			});
		}

		return true;
	}

	// Those standing in the way of one that can't get around them step out of it, and back once it's gone by.
	private stirThoseIn(lane: Lane, units: Walker[], others: Standing[]) {
		for (const unit of units.filter((each) => !isGoing(each) && !this.isOff(lane, each))) {
			const home = placeOf(unit);

			unit.way = [home];
			this.makeWay(unit, [lane], [
				...others,
				...units.filter((each) => each !== unit && !isGoing(each)).map((each) => this.standing(each))
			], units.filter((each) => each !== unit && isGoing(each)), others);

			if (apart(unit.way[0], home) === 0) {
				unit.way = [];
			} else {
				Object.assign(unit, {
					"speed": this.kinds[unit.kind].speed,
					"sent": home,
					"held": undefined,
					"asks": undefined,
					"still": 0,
					"stood": true,
					"letsGo": LETS_GO_FOR
				});
			}
		}
	}

	private isMakingWay({ aside, way }: Walker): boolean {
		return aside !== undefined && way.some((place) => apart(place, aside) === 0);
	}

	// To the nearest place that's out of the way of all who go before it, and on from there once they've gone by.
	private makeWay(unit: Walker, lanes: Lane[], standing: Standing[], mates: Walker[], others: Standing[]) {
		if (lanes.every((lane) => this.isOff(lane, unit))) {
			return;
		}

		const first = lanes.reduce((one, other) => (other.rank < one.rank
			? other
			: one));
		// (what it goes past may have moved since)
		const looksAgain = unit.still > 0 && unit.still % (unit.still < ASKED_ENOUGH
			? ASKS_AFTER
			: ASKED_ENOUGH) === 0;

		if (!looksAgain && this.isMakingWay(unit) && this.isOff(first, unit, unit.aside)) {
			return;
		}

		const ways = this.waysOf(unit);
		const to = placeOf(unit);
		const everyone = [
			...standing,
			...mates.map((each) => this.standing(each))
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
			const out = ways.findOut(unit.body, (place) => asking.every((lane) => this.isOff(lane, unit, place)) && !this.isTaken(unit, place, near), near);

			if (out !== undefined) {
				const place = out.at(-1);

				unit.aside = place;
				unit.way = [
					...ways.straighten(unit.body, out, near),
					...ways.find(place, to, standing)
				];

				return;
			}
		}
	}

	private get wide(): number {
		return this.ground.tile * FP;
	}

	private standing({ body, kind }: Walker, { x, y }: Place = body): Standing {
		return { "x": x, "y": y, "shape": this.kinds[kind].shape };
	}

	private waysOf({ kind }: Walker): Ways {
		const ground = this.ground.fitting(this.kinds[kind].shape);

		if (!this.ways.has(ground)) {
			this.ways.set(ground, new Ways(ground));
		}

		return this.ways.get(ground);
	}

	private keepShape(sent: Walker[], middle: Place, place: Place, taken: Standing[]): Map<Walker, Place> {
		const claimed = [...taken];
		const places = new Map<Walker, Place>();
		const wanted = sent.map((unit) => ({
			"unit": unit,
			"to": this.lineUp(unit, place, unit.body.x - middle.x, unit.body.y - middle.y)
		}));

		// (who can have the place it wants, first, or one that can't may take it)
		for (const { unit, to } of wanted.sort((one, other) => Number(this.canStand(other.unit, other.to)) - Number(this.canStand(one.unit, one.to)))) {
			this.claim(unit, to, claimed, places);
		}

		return wanted.every(({ to, unit }) => apart(to, places.get(unit)) === 0)
			? places
			: this.handOut(places, middle);
	}

	// Where the ground breaks their shape up, the furthest place goes to whoever's nearest it, of those it fits that can get
	// there, or others would stand around it first and shut it off.
	private handOut(places: Map<Walker, Place>, middle: Place): Map<Walker, Place> {
		const handed = new Map<Walker, Place>();
		const furthest = [...places].sort(([, one], [, other]) => distance(other.x - middle.x, other.y - middle.y) - distance(one.x - middle.x, one.y - middle.y));

		for (const [has, place] of furthest) {
			const [unit] = [
				...places.keys()
			].filter((each) => !handed.has(each) && (each === has || (this.waysOf(each) === this.waysOf(has) && this.waysOf(each).canReach(each.body, place)))).sort((one, other) => distance(one.body.x - place.x, one.body.y - place.y) - distance(other.body.x - place.x, other.body.y - place.y));

			handed.set(unit, place);
		}

		return handed;
	}

	private closeUp(sent: Walker[], middle: Place, place: Place, taken: Standing[]): Map<Walker, Place> {
		// (as far from each other as the widest needs)
		const wide = Math.max(...sent.map(({ kind }) => 2 * this.kinds[kind].shape.w));
		const claimed = [...taken];
		const places = new Map<Walker, Place>();
		const across = Math.round(Math.sqrt(sent.length));
		const down = Math.ceil(sent.length / across);
		const block = sent.map((_, index) => ({
			"x": (index % across - (across - 1) / 2) * wide,
			"y": (Math.floor(index / across) - (down - 1) / 2) * wide
		})).sort((one, other) => distance(place.x + one.x - middle.x, place.y + one.y - middle.y) - distance(place.x + other.x - middle.x, place.y + other.y - middle.y));

		for (const { x, y } of block) {
			const [unit] = sent.filter((each) => !places.has(each)).sort((one, other) => distance(one.body.x - place.x - x, one.body.y - place.y - y) - distance(other.body.x - place.x - x, other.body.y - place.y - y));

			this.claim(unit, this.lineUp(unit, place, x, y), claimed, places);
		}

		return places;
	}

	// One of a group rests in the middle of a tile, so they're in line with each other, and all of them as far off it as the
	// place they're sent to is, by a quarter of a tile at most. It's the nearest such place, so half a tile off at most.
	private lineUp(unit: Walker, place: Place, across: number, down: number): Place {
		const middle = this.ground.middleOf(...this.ground.tileAt(place));
		const quarter = this.wide / 4;
		const [x, y] = [place.x - middle.x, place.y - middle.y].map((by) => Math.min(Math.max(Math.round(by / quarter), -1), 1) * quarter);

		return this.inLine(unit, { "x": place.x + across, "y": place.y + down }, { "x": x, "y": y });
	}

	private inLine({ kind }: Walker, place: Place, off: Place): Place {
		const ground = this.ground.fitting(this.kinds[kind].shape);
		const tile = ground.middleOf(...ground.tileAt({ "x": place.x - off.x, "y": place.y - off.y }));

		return { "x": tile.x + off.x, "y": tile.y + off.y };
	}

	// The nearest place to where it is that's in line with where it was sent.
	private nearestInLine(unit: Walker): Place {
		const ground = this.ground.fitting(this.kinds[unit.kind].shape);
		const middle = ground.middleOf(...ground.tileAt(unit.sent));

		return this.inLine(unit, unit.body, { "x": unit.sent.x - middle.x, "y": unit.sent.y - middle.y });
	}

	// (one that can get nowhere near stays as it is)
	private claim(unit: Walker, to: Place, claimed: Standing[], places: Map<Walker, Place>) {
		const found = this.waysOf(unit).findPlace(unit.body, to, claimed) ?? placeOf(unit);

		claimed.push(this.standing(unit, found));
		places.set(unit, found);
	}

	private canStand({ kind }: Walker, place: Place): boolean {
		return this.ground.fitting(this.kinds[kind].shape).canStand(place);
	}

	// Another place, as near as there is, for one whose own is taken.
	private giveWay(unit: Walker, units: Walker[], to: Place, standing: Standing[]) {
		const ways = this.waysOf(unit);
		const place = ways.findPlace(unit.body, to, [
			...standing,
			...units.filter((each) => each !== unit && isGoing(each)).map((each) => this.standing(each, placeOf(each)))
		]);

		unit.way = place === undefined
			? []
			: ways.find(unit.body, place, standing);
	}

	private look(unit: Walker, units: Walker[], far: number, standing: Standing[]) {
		unit.held ??= {
			"ticks": 0,
			"left": far,
			"lookAt": 0,
			"gaveUp": false
		};

		const { held } = unit;

		if (far < held.left - this.wide) {
			held.left = far;
			held.ticks = 0;
			held.gaveUp = false;
		}

		if (held.ticks >= PATIENCE) {
			// (and where it is, if it can't get even to the nearest place, but not between tiles)
			if (held.gaveUp && apart(unit.body, this.nearestInLine(unit)) === 0) {
				unit.way = [];
			} else {
				this.giveWay(unit, units, this.nearestInLine(unit), standing);
			}

			unit.held = { ...held, "ticks": 0, "gaveUp": true };
		} else if (far <= NEAR_PLACE * this.wide && this.isTaken(unit, placeOf(unit), standing)) {
			this.wait(unit, NEW_WAY);
			this.giveWay(unit, units, placeOf(unit), standing);
		} else if (held.lookAt > 0) {
			held.lookAt -= 1;
		} else {
			this.goAround(unit, standing);
		}
	}

	private wait(unit: Walker, ticks: number) {
		unit.held.ticks += this.isAmongOthers(unit)
			? ticks / FOR_GOING
			: ticks;
	}

	private isAmongOthers(unit: Walker): boolean {
		return this.others.some(({ move, ...each }) => move !== undefined && gap(this.standing(unit), each) < GOING_NEAR * this.wide);
	}

	// Past whoever's standing in the way, and back to it further on.
	private goAround(unit: Walker, standing: Standing[], costs = NEW_WAY) {
		const { shape } = this.kinds[unit.kind];
		const ways = this.waysOf(unit);
		const near = standing.filter((each) => apart(each, unit.body) < 2 * (BACK_BY + 1) * this.wide);
		const along = near.length === 0
			? []
			: this.placesAlong(unit);
		const blocked = along.findIndex(({ place }, index) => index < AHEAD && !keepsOff(along[index - 1]?.place ?? unit.body, place, shape, near, TOUCHING));

		if (blocked === -1) {
			return;
		}

		// (the furthest on, or else the nearest: from where neither can be got to, nor can those between)
		const free = along.slice(blocked).filter(({ place }) => !this.isTaken(unit, place, near));

		for (const { next, place } of new Set([
			free.at(-1),
			free[0]
		].filter((each) => each !== undefined))) {
			const either = ways.findUpClose(unit.body, place, near);

			if (either !== undefined) {
				const lefts = this.leftOfOthers(unit, place, near);
				const around = lefts.length === 0
					? either
					: ways.findUpClose(unit.body, place, [
						...near,
						...lefts
					]) ?? either;

				unit.way = [
					...ways.straighten(unit.body, around, near),
					...unit.way.slice(next)
				];
				this.wait(unit, costs);

				return;
			}
		}

		unit.held.lookAt = this.isAmongOthers(unit)
			? LOOK_AGAIN_AT_OTHERS
			: LOOK_AGAIN;
	}

	// It keeps to the right of the other sides', as they do of it, or two that meet would step the same way and meet again.
	// So each of them takes up room to its left as well.
	private leftOfOthers({ body }: Walker, place: Place, near: Standing[]): Standing[] {
		const [dx, dy] = [place.x - body.x, place.y - body.y];
		const far = Math.max(1, distance(dx, dy));

		return this.others.filter((each) => near.includes(each)).map((each) => ({
			...each,
			"x": each.x + Math.trunc(dy * this.wide / 2 / far),
			"y": each.y - Math.trunc(dx * this.wide / 2 / far)
		}));
	}

	// Its way by the tile, and each turn of it, with which part of it comes after.
	private placesAlong({ body, way }: Walker): { "place": Place; "next": number }[] {
		const places: { "place": Place; "next": number }[] = [];
		let here: Place = body;

		for (const [index, there] of way.entries()) {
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

	private isTaken(unit: Walker, place: Place, standing: Standing[]): boolean {
		return standing.some((each) => gap(this.standing(unit, place), each) < -SLACK * FP);
	}

	private inWayOf({ body, kind }: Walker, wanted: Place, mates: Walker[]): Walker[] {
		return mates.filter((each) => !keepsOff(body, wanted, this.kinds[kind].shape, [
			this.standing(each)
		], TOUCHING));
	}

	private stepOf({ body, speed, still, way }: Walker, tick: number): { "sent": Move; "next": Body; "wanted": Body } {
		const { move, x, y } = body;
		const [to] = way;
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
			"wanted": isStill(body) && still > 0
				? goTo(ROOM_TO_GO)
				: next
		};
	}

	// Whether someone's in its way.
	private go(unit: Walker, tick: number, standing: Standing[], mates: Walker[], lanes: Lane[], part?: Part): boolean {
		const { body, moves, speed, way } = unit;
		const { move, x, y } = body;
		const { next, sent, wanted } = this.stepOf(unit, tick);
		const isHeld = !keepsOff(body, wanted, this.kinds[unit.kind].shape, standing, TOUCHING)
			|| (part !== undefined && !isWithin(part.borders, next.x - part.from.x, next.y - part.from.y));
		const isBlocked = isHeld || this.inWayOf(unit, wanted, mates).length > 0;
		// (nor into the way of one that asked for it)
		const isShut = !this.isMakingWay(unit) && lanes.some((lane) => !this.isOff(lane, unit, wanted) && this.outOf(lane, unit, wanted) < this.outOf(lane, unit));

		if (isBlocked || isShut) {
			// (it says where it waits to go, as the ground between it and the other sides' is split by that)
			if (move?.speed !== 0 || move.x !== sent.x || move.y !== sent.y) {
				const waits = { ...sent, "at": tick, "speed": 0 };

				moves.push(waits);
				unit.body = { "x": x, "y": y, "move": waits };
			}

			if (isHeld) {
				this.wait(unit, 1);
			}

			return isBlocked;
		}

		if (sent !== move && (way.length > 0 || move !== undefined)) {
			moves.push(sent);
		}

		unit.body = next;

		if (next.move === undefined) {
			way.shift();
		}

		return false;
	}
}

function lastness({ letsGo = 0, stood = false }: Walker) {
	return (letsGo > 0
		? 2
		: 0) + Number(stood);
}

export const isGoing = ({ way }: Walker) => way.length > 0;

const placeOf = ({ body, way }: Walker): Place => way.at(-1) ?? { "x": body.x, "y": body.y };

function middleOf(places: Place[]): Place {
	const [x, y] = (["x", "y"] as const).map((axis) => Math.trunc(places.reduce((sum, place) => sum + place[axis], 0) / places.length));

	return { "x": x, "y": y };
}

export function leftOf({ body, way }: Walker): number {
	return way.reduce((sum, place, index) => sum + distance(place.x - (way[index - 1] ?? body).x, place.y - (way[index - 1] ?? body).y), 0);
}
