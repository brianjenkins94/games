import type { Near } from "./border";
import type { Ground } from "./ground";
import type { Life, Limits, Made } from "./history";
import type { March } from "./march";
import type { Standing } from "./shape";
import type { Body, Place } from "./simulation";
import type { Units } from "./units";
import { mostIn } from "./border";
import { areOpen, FOUND, siteNear, tilesUnder } from "./ground";
import { CHECK, finishedAt, ticksToMake } from "./history";
import { gap } from "./shape";
import { distance, FP } from "./simulation";

// How many a building can be told to make, how many units a side can have, and how many buildings.
const MOST_QUEUED = 16;
const MOST = 100;

// How far from a building's ground one it makes may come out, in tiles.
const OUT = 3;

export interface Site extends Place { "kind": string }

export interface Eye extends Place { "sight": number }

// One as the ground between it and others is split.
export function nearOf(body: Body, { at, kind, up }: Life, kinds: Limits["kinds"]): Near {
	const { shape, size, speed } = kinds[kind];

	return {
		...body,
		"shape": shape,
		"speed": speed,
		"site": size === undefined
			? undefined
			: { "at": at, "up": up, "size": size }
	};
}

function overlap(one: Near, other: Near, tile: number): boolean {
	const reach = (one.site.size + other.site.size) / 2 * tile * FP;

	return Math.abs(one.x - other.x) < reach && Math.abs(one.y - other.y) < reach;
}

// How many tiles out of a building's ground a place is.
function tilesOut(ground: Ground, building: Place, size: number, place: Place): number {
	const [left, top] = tilesUnder(ground, building, size)[0];
	const [column, row] = ground.tileAt(place);

	return Math.max(left - column, column - left - size + 1, top - row, row - top - size + 1);
}

// Wherever it could go in a turn.
function reachOf(near: Near): Standing {
	const most = mostIn(near);
	const { d, h, w } = near.shape;

	return {
		"x": near.x,
		"y": near.y,
		"shape": { "w": w + most, "h": h + most, "d": d + 2 * most }
	};
}

const placed = ({ x, y }: Place) => `${String(x)} ${String(y)}`;

// What it goes by between turns, besides the buildings.
export interface Worked { "marks": Site[]; "theirs": Near[] }

// What one side builds and trains. All of it's done as a turn begins or ends, when both sides know who's near.
export class Works {
	// What's to be marked out as this turn ends.
	marks: Site[];

	private readonly ground: Ground;
	private readonly kinds: Limits["kinds"];
	private readonly march: March;
	private readonly sees: (column: number, row: number) => boolean;
	private readonly units: Units;
	private others: Near[];
	// What saw them.
	private eyes: Eye[] = [];
	// The other sides' buildings that are in the ground, by where they are.
	private readonly theirs: Map<string, Near>;

	constructor({ ground, kinds }: Limits, units: Units, march: March, sees: (column: number, row: number) => boolean, { marks = [], theirs = [] }: Partial<Worked> = {}) {
		this.ground = ground;
		this.kinds = kinds;
		this.march = march;
		this.sees = sees;
		this.units = units;
		this.marks = marks;
		this.others = march.state.others;
		this.theirs = new Map(theirs.map((building) => [placed(building), building]));
	}

	get state(): Worked {
		return {
			"marks": this.marks,
			"theirs": [
				...this.theirs.values()
			]
		};
	}

	near(entity: number): Near {
		return nearOf(this.units.bodyOf(entity), this.units.life[entity], this.kinds);
	}

	// Where there's room for it, on ground that's in sight, as far as this side knows. Its own units step off.
	canBuild(kind: string, place: Place): boolean {
		const { shape, size } = this.kinds[kind];
		const site = {
			...place,
			"shape": shape,
			"speed": 0,
			"site": { "at": 0, "size": size }
		};
		const tiles = tilesUnder(this.ground, place, size);
		const built = [
			...this.units.buildings.map((building) => this.near(building)),
			...this.marks.map(({ kind, x, y }) => ({
				...site,
				"x": x,
				"y": y,
				"site": { "at": 0, "size": this.kinds[kind].size }
			})),
			...this.others.filter((each) => each.site !== undefined)
		];

		return this.units.buildings.length + this.marks.length < MOST
			&& tiles.every(([column, row]) => this.sees(column, row))
			&& areOpen(this.ground, tiles)
			&& !built.some((each) => overlap(each, site, this.ground.tile))
			&& this.others.every((each) => each.site !== undefined || gap(each, site) >= 0);
	}

	// Its ground is whole tiles, the nearest to a place.
	siteAt(kind: string, place: Place): Place & { "isFree": boolean } {
		const site = siteNear(this.ground, place, this.kinds[kind].size);

		return {
			...site,
			"isFree": this.canBuild(kind, site)
		};
	}

	build(kind: string, place: Place): boolean {
		const { isFree, x, y } = this.siteAt(kind, place);

		if (isFree) {
			this.marks.push({ "kind": kind, "x": x, "y": y });
		}

		return isFree;
	}

	isFinished(building: number, tick: number): boolean {
		return tick >= finishedAt(this.units.life[building], this.kinds[this.units.kind[building]]);
	}

	train(building: number, kind: string, tick: number): boolean {
		const { queue } = this.units.training[building];

		if (!this.isFinished(building, tick) || this.kinds[this.units.kind[building]].trains?.includes(kind) !== true || queue.length >= MOST_QUEUED) {
			return false;
		}

		queue.push(kind);

		return true;
	}

	// One that isn't finished, or else one it was told to make: the last, if it isn't said which.
	cancel(building: number, tick: number, index?: number) {
		const training = this.units.training[building];
		const { queue } = training;
		const which = index ?? queue.length - 1;

		if (!this.isFinished(building, tick)) {
			this.callOff(building, tick + 1);
		} else if (queue[which] !== undefined) {
			queue.splice(which, 1);
			// (the next is made from the start)
			training.spent = which === 0
				? 0
				: training.spent;
		}
	}

	// (of the others' buildings, all it knows of are in the way, in sight or not)
	startTurn(tick: number, others: Near[], theirs: Near[], eyes: Eye[]) {
		const { units } = this;
		const known = new Map(theirs.map((building) => [placed(building), building]));

		this.eyes = eyes;
		this.others = others;

		for (const [key, building] of this.theirs) {
			if (!known.has(key)) {
				this.march.take(building);
				this.theirs.delete(key);
			}
		}

		for (const [key, building] of known) {
			if (!this.theirs.has(key)) {
				this.theirs.set(key, building);
				this.march.put(building);
			}
		}

		for (const building of units.buildings.filter((each) => units.life[each].up === undefined)) {
			const site = this.near(building);

			// (of two sides' on the same ground, the one that was first stays, and neither of two that were at once)
			if (others.some((each) => each.site !== undefined && each.site.at <= site.site.at && overlap(each, site, this.ground.tile))) {
				this.callOff(building, tick);
			} else if (isClear(site, [
				...units.entities.map((unit) => this.near(unit)),
				...others
			])) {
				units.mark(building, tick, "up");
				this.march.put(site);
			}
		}
	}

	// (one that's held has nobody come out)
	endTurn(tick: number, isHeld = false) {
		const { marks, units } = this;

		this.marks = [];

		for (const { kind, x, y } of marks) {
			if (this.canBuild(kind, { "x": x, "y": y })) {
				const building = this.make({
					"at": tick,
					"kind": kind,
					"x": x,
					"y": y
				});

				this.march.clear(this.near(building));
			}
		}

		for (const building of units.buildings) {
			const training = units.training[building];
			const [kind] = training.queue;

			if (kind !== undefined && this.isFinished(building, tick - CHECK)) {
				const time = ticksToMake(this.kinds[kind]);

				training.spent = Math.min(training.spent + CHECK, time);

				const place = training.spent === time && !isHeld && units.entities.length < MOST
					? this.placeBy(building, kind)
					: undefined;

				if (place !== undefined) {
					const unit = this.make({
						"at": tick,
						"kind": kind,
						"x": place.x,
						"y": place.y,
						"by": units.numberOf(building)
					});

					training.queue.shift();
					training.spent = 0;

					if (training.rally !== undefined) {
						this.march.send([unit], training.rally);
					}
				}
			}
		}
	}

	private make(made: Made): number {
		return this.units.make(made);
	}

	private callOff(building: number, tick: number) {
		this.units.mark(building, tick, "gone");
		this.march.take(this.units.placeOf(building));
	}

	// The nearest free place beside it, on the side it sends them to, that nobody of another side's can get to by the end of
	// the turn, as they don't know of it yet.
	private placeBy(building: number, kind: string): Place | undefined {
		const { shape } = this.kinds[kind];
		const { units } = this;
		const ground = this.ground.fitting(shape);
		const { size } = this.kinds[units.kind[building]];
		const middle = units.placeOf(building);
		const { x, y } = units.training[building].rally ?? { "x": middle.x, "y": middle.y + size * ground.tile * FP };
		const [left, top] = tilesUnder(ground, middle, size)[0];
		const others = this.others.map(reachOf);
		const reach = Math.max(shape.w, shape.h) + Math.max(...Object.values(this.kinds).map((each) => Math.max(each.shape.w, each.shape.h)));
		const wide = ground.tile * FP;
		// (as far as anyone who could get there may have been, in tiles)
		const far = Math.ceil(Math.max(...Object.values(this.kinds).filter((each) => each.size === undefined).map((each) => Math.max(shape.w, shape.h) + Math.max(each.shape.w, each.shape.h) + mostIn(each))) / wide);
		const wasSeen = ([column, row]: number[]) => this.eyes.some(function(eye) {
			const [across, down] = [eye.x, eye.y].map((each) => Math.floor(each / wide));

			return distance(across - column, down - row) <= eye.sight;
		});

		for (let ring = 1; ring <= OUT; ring += 1) {
			const places: Place[] = [];

			for (let row = top - ring; row < top + size + ring; row += 1) {
				for (let column = left - ring; column < left + size + ring; column += 1) {
					const place = ground.middleOf(column, row);

					if (tilesOut(ground, middle, size, place) === ring) {
						places.push(place);
					}
				}
			}

			const place = places.sort((one, other) => distance(one.x - x, one.y - y) - distance(other.x - x, other.y - y)).find((each) => {
				const standing = { ...each, "shape": shape };
				const [column, row] = [each.x, each.y].map((at) => Math.floor(at / wide) - far);
				const around = Array.from({ "length": (2 * far + 1) ** 2 }, (_, index) => [column + index % (2 * far + 1), row + Math.floor(index / (2 * far + 1))]);

				return ground.areaAt(...ground.tileAt(each)) !== 0
					&& [
						...units.around([each], reach),
						...units.buildingsAround([each], reach)
					].every((other) => gap(standing, this.near(other)) >= 0)
					&& others.every((other) => gap(standing, other) >= 0)
					&& around.every(wasSeen);
			});

			if (place !== undefined) {
				return place;
			}
		}

		return undefined;
	}
}

// Whether nobody's on a building's ground.
function isClear(site: Standing, others: Near[]): boolean {
	return others.every((each) => each.site !== undefined || gap(each, site) >= -FOUND * FP);
}
