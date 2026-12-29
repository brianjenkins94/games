import type { Ground } from "./ground";
import type { Body, Move, Place } from "./simulation";
import { apart } from "./ground";
import { distance, FP, run } from "./simulation";
import { keepsOff, SLACK, Ways } from "./way";

// How far from their middle those sent together may be and keep the shape they're in, in tiles.
const SPREAD = 8;
// How far ahead one looks for someone standing in its way, and how far on it comes back to it, in tiles.
const AHEAD = 3;
const BACK_BY = 6;
// How near its place one is when it finds it taken, in tiles, as further off it may be free by then.
const NEAR_PLACE = 2;
// How long one that's held up waits before it gives up, and before it looks for a way round again, in ticks.
const PATIENCE = 36;
const LOOK_AGAIN = 10;
// (and what each new way costs it of that, or one could look for ways forever)
const NEW_WAY = 3;
// How many ticks' worth of room one that waited wants before it goes on.
const ROOM_TO_GO = 4;
// (each step is rounded, so a way is planned with a pixel to spare)
const SPARE = 1;

// Where it's going is what's left of its way, the last being its own place to stand. Each part is a move once it's begun.
// It may end up elsewhere than the place it was sent to, if that's taken or can't be got to.
export interface Walker {
	"body": Body;
	"moves": Move[];
	"way": Place[];
	"speed": number;
	"sent"?: Place;
	"held"?: { "ticks": number; "left": number; "lookAt": number; "gaveUp": boolean };
}

// One side's units, which keep out of each other's place. Whoever checks one has only its moves, so why it stopped or
// went around is nobody else's to know.
export class March {
	private readonly ground: Ground;
	private readonly ways: Ways;
	private last = "";

	constructor(ground: Ground) {
		this.ground = ground;
		this.ways = new Ways(ground);
	}

	// Together they keep the shape they're in. From far apart, or sent to the same place again, they close up.
	send(units: Walker[], chosen: number[], place: Place, speed: number, others: Place[] = []) {
		const sent = chosen.map((unit) => units[unit]);
		const standing = [...others, ...units.filter((unit) => unit.way.length === 0 && !sent.includes(unit)).map(({ body }) => body)];
		const taken = [...others, ...units.filter((unit) => !sent.includes(unit)).map(placeOf)];
		const middle = middleOf(sent.map(({ body }) => body));
		const asked = `${[...chosen].sort((one, other) => one - other).join(" ")} to ${this.ground.tileAt(place).join(" ")}`;
		const spread = Math.max(...sent.map(({ body }) => distance(body.x - middle.x, body.y - middle.y)));
		const places = sent.length > 1 && (asked === this.last || spread > SPREAD * this.wide)
			? this.closeUp(sent, middle, place, taken)
			: this.keepShape(sent, middle, place, taken);
		const [lead] = [...places.keys()].sort((one, other) => distance(one.body.x - middle.x, one.body.y - middle.y) - distance(other.body.x - middle.x, other.body.y - middle.y));
		const led = lead !== undefined && spread <= SPREAD * this.wide
			? { "from": lead.body, "way": this.ways.find(lead.body, places.get(lead), standing) }
			: undefined;

		this.last = asked;

		for (const [unit, to] of places) {
			Object.assign(unit, {
				"way": unit === lead && led !== undefined
					? led.way
					: led !== undefined
						? this.ways.findBeside(led, unit.body, to, standing)
						: this.ways.find(unit.body, to, standing),
				"speed": speed,
				"sent": to,
				"held": undefined
			});
		}
	}

	// The nearer one is to its place the sooner it goes, and those behind wait for it, so no two wait for each other.
	step(units: Walker[], tick: number, others: Place[] = []) {
		const left = new Map(units.filter(isGoing).map((unit) => [unit, leftOf(unit)]));
		const standing = [...others, ...units.filter((unit) => !left.has(unit)).map(({ body }) => body)];
		const ahead: Place[] = [];

		for (const [unit, far] of [...left].sort((one, other) => one[1] - other[1])) {
			this.look(unit, units, far, standing);
			this.go(unit, tick, standing, ahead);
			(isGoing(unit)
				? ahead
				: standing).push(unit.body);
		}

		for (const [index, unit] of units.entries()) {
			if (!isGoing(unit) && units.slice(0, index).some((each) => !isGoing(each) && apart(each.body, unit.body) < this.room - SPARE * FP)) {
				this.giveWay(unit, units, unit.body, standing.filter((each) => each !== unit.body));
			}
		}
	}

	private get wide(): number {
		return this.ground.tile * FP;
	}

	private get room(): number {
		return this.wide - SLACK * FP;
	}

	private keepShape(sent: Walker[], middle: Place, place: Place, taken: Place[]): Map<Walker, Place> {
		const claimed = [...taken];
		const places = new Map<Walker, Place>();
		const wanted = sent.map((unit) => ({ "unit": unit, "to": { "x": place.x + unit.body.x - middle.x, "y": place.y + unit.body.y - middle.y } }));

		// (who can have the place it wants, first, or one that can't may take it)
		for (const { unit, to } of wanted.sort((one, other) => Number(this.ground.canStand(other.to)) - Number(this.ground.canStand(one.to)))) {
			this.claim(unit, to, claimed, places);
		}

		return places;
	}

	private closeUp(sent: Walker[], middle: Place, place: Place, taken: Place[]): Map<Walker, Place> {
		const claimed = [...taken];
		const places = new Map<Walker, Place>();
		const across = Math.round(Math.sqrt(sent.length));
		const down = Math.ceil(sent.length / across);
		const block = sent.map((_, index) => ({
			"x": place.x + (index % across - (across - 1) / 2) * this.wide,
			"y": place.y + (Math.floor(index / across) - (down - 1) / 2) * this.wide
		})).sort((one, other) => distance(one.x - middle.x, one.y - middle.y) - distance(other.x - middle.x, other.y - middle.y));

		for (const to of block) {
			const [unit] = sent.filter((each) => !places.has(each)).sort((one, other) => distance(one.body.x - to.x, one.body.y - to.y) - distance(other.body.x - to.x, other.body.y - to.y));

			this.claim(unit, to, claimed, places);
		}

		return places;
	}

	// (one that can get nowhere near stays as it is)
	private claim(unit: Walker, to: Place, claimed: Place[], places: Map<Walker, Place>) {
		const found = this.ways.findPlace(unit.body, to, claimed) ?? placeOf(unit);

		claimed.push(found);
		places.set(unit, found);
	}

	// Another place, as near as there is, for one whose own is taken.
	private giveWay(unit: Walker, units: Walker[], to: Place, standing: Place[]) {
		const place = this.ways.findPlace(unit.body, to, [...standing, ...units.filter((each) => each !== unit && isGoing(each)).map(placeOf)]);

		unit.way = place === undefined
			? []
			: this.ways.find(unit.body, place, standing);
	}

	private look(unit: Walker, units: Walker[], far: number, standing: Place[]) {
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
		}

		if (held.ticks >= PATIENCE) {
			// (and where it is, if it can't get even to the nearest place)
			if (held.gaveUp) {
				unit.way = [];
			} else {
				this.giveWay(unit, units, unit.body, standing);
			}

			unit.held = { ...held, "ticks": 0, "gaveUp": true };
		} else if (far <= NEAR_PLACE * this.wide && this.isTaken(placeOf(unit), standing)) {
			held.ticks += NEW_WAY;
			this.giveWay(unit, units, placeOf(unit), standing);
		} else if (held.lookAt > 0) {
			held.lookAt -= 1;
		} else {
			this.goAround(unit, standing);
		}
	}

	// Past whoever's standing in the way, and back to it further on.
	private goAround(unit: Walker, standing: Place[]) {
		const near = standing.filter((each) => apart(each, unit.body) < 2 * (BACK_BY + 1) * this.wide);
		const along = near.length === 0
			? []
			: this.placesAlong(unit);
		const blocked = along.findIndex(({ place }, index) => index < AHEAD && !keepsOff(along[index - 1]?.place ?? unit.body, place, near, this.room - SPARE * FP));

		if (blocked === -1) {
			return;
		}

		// (the furthest on, or else the nearest: from where neither can be got to, nor can those between)
		const free = along.slice(blocked).filter(({ place }) => !this.isTaken(place, near));

		for (const { next, place } of new Set([free.at(-1), free[0]].filter((each) => each !== undefined))) {
			const around = this.ways.findUpClose(unit.body, place, near);

			if (around !== undefined) {
				unit.way = [...this.ways.straighten(unit.body, around, near), ...unit.way.slice(next)];
				unit.held.ticks += NEW_WAY;

				return;
			}
		}

		unit.held.lookAt = LOOK_AGAIN;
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
					: { "place": { "x": here.x + Math.trunc((there.x - here.x) * tile / tiles), "y": here.y + Math.trunc((there.y - here.y) * tile / tiles) }, "next": index });

				if (places.length === BACK_BY) {
					return places;
				}
			}

			here = there;
		}

		return places;
	}

	private isTaken(place: Place, standing: Place[]): boolean {
		return standing.some((each) => apart(each, place) < this.room);
	}

	private go(unit: Walker, tick: number, standing: Place[], ahead: Place[]) {
		const { body, moves, speed, way } = unit;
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
		const wanted = move === undefined
			? goTo(ROOM_TO_GO)
			: next;
		const room = this.room - SPARE * FP;
		const isHeld = !keepsOff(body, wanted, standing, room);

		// (one that's on another ahead of it stays there till it's gone on, or they'd go all the way like that)
		if (isHeld || ahead.some((each) => apart(wanted, each) < room)) {
			if (move !== undefined) {
				moves.push({
					"at": tick,
					"x": x,
					"y": y,
					"speed": speed
				});
				unit.body = { "x": x, "y": y };
			}

			if (isHeld) {
				unit.held.ticks += 1;
			}

			return;
		}

		if (sent !== move && (to !== undefined || move !== undefined)) {
			moves.push(sent);
		}

		unit.body = next;

		if (next.move === undefined) {
			way.shift();
		}
	}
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
