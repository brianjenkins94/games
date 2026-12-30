import type { Deed, Key, Life, Limits, Made } from "./history";
import type { Body, Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { addComponent, addEntity, createWorld, hasComponent, Not, query, removeComponent } from "bitecs";
import { isThere } from "./history";
import { Nearby } from "./nearby";

export interface Held { "ticks": number; "left": number; "lookAt": number; "gaveUp": boolean }

// One part of where it's told to go: its own place there, how fast, and which of the orders it's of, as those sent
// together can trade places.
export interface Leg { "to": Place; "order": number; "speed": number }

// What a building makes, the first in the making, and for how many ticks it has been. It sends each to its rally point.
export interface Training { "queue": string[]; "spent": number; "rally"?: Place }

// A unit or a building as it's kept when its page reloads, and as whoever only looks is given it.
export interface Unit {
	"life": Life;
	"body": Body;
	// Everything that was ever done in its number, whoever was in it, as any of it may have to be shown.
	"deeds": Deed[];
	"keys": Key[];
	// Which others have been shown it, and not that it's gone, and whether it has made anyone, who'd have to say by whom.
	"seenBy"?: string[];
	"hasTrained"?: boolean;
	"training"?: Training;
	// Where it's going is what's left of its way, the last being its own place to stand. Each part is a move once it's begun.
	// It may end up elsewhere than the place it was sent to, if that's taken or can't be got to.
	"way": Place[];
	"speed": number;
	"sent"?: Place;
	// How many times what it has seen on the way there has cut its way off.
	"cutOff"?: number;
	"order"?: number;
	// Where it goes once it's there, and then.
	"next"?: Leg[];
	// How many ticks it's stood still for, and has left to ask for, and where it's making way to.
	"still"?: number;
	"asks"?: number;
	"aside"?: Place;
	"letsGo"?: number;
	// Whether it stood in its place, and goes back there after everyone.
	"stood"?: boolean;
	"held"?: Held;
}

// One side's units and buildings, as entities of a world of their own. What's known of them is in columns, each by the
// entity.
export class Units {
	// Each by its number, which is what the other players know it by. One that's gone has its number until it's another's.
	readonly numbered: number[] = [];
	// Those there now, in the order of their numbers.
	entities: number[] = [];
	buildings: number[] = [];

	readonly position = { "x": [] as number[], "y": [] as number[] };
	readonly kind: string[] = [];
	readonly life: Life[] = [];
	readonly move: (Move | undefined)[] = [];
	readonly history = { "deeds": [] as Deed[][], "keys": [] as Key[][] };
	readonly seenBy: string[][] = [];
	readonly hasTrained: boolean[] = [];
	readonly training: Training[] = [];
	readonly order = {
		"speed": [] as number[],
		"sent": [] as (Place | undefined)[],
		"cutOff": [] as number[],
		"number": [] as number[],
		"next": [] as Leg[][]
	};

	readonly wait = {
		"still": [] as number[],
		"asks": [] as number[],
		"aside": [] as (Place | undefined)[],
		"letsGo": [] as number[],
		"stood": [] as boolean[],
		"held": [] as (Held | undefined)[]
	};

	// (only those that have somewhere to go have one)
	private readonly way: Place[][] = [];
	private readonly kinds: Limits["kinds"];
	private readonly number: number[] = [];
	private readonly world = createWorld();
	private readonly nearby = new Nearby<number>();
	private readonly buildingsNearby = new Nearby<number>();

	constructor(units: Unit[], kinds: Limits["kinds"]) {
		this.kinds = kinds;

		for (const [number, unit] of units.entries()) {
			this.add(unit, number);
		}
	}

	// In the order of their numbers, whichever set off last, or a page that reloads would have them step in another.
	get going(): number[] {
		return [
			...query(this.world, [this.position, this.way])
		].sort(this.byNumber);
	}

	get standing(): number[] {
		return [
			...query(this.world, [
				this.position,
				Not(this.way)
			])
		].sort(this.byNumber);
	}

	private readonly byNumber = (one: number, other: number) => this.number[one] - this.number[other];

	numberOf(entity: number): number {
		return this.number[entity];
	}

	// In the number of one that's gone, once everyone who was shown it knows, or in a new one.
	make(made: Made, keyFor: (number: number) => string): number {
		const free = this.numbered.findIndex((entity) => !isThere(this.life[entity]) && this.seenBy[entity].length === 0 && !this.hasTrained[entity]);
		const number = free === -1
			? this.numbered.length
			: free;
		const before = this.numbered[number];

		return this.add({
			"life": { ...made },
			"body": { "x": made.x, "y": made.y },
			"deeds": [
				...this.history.deeds[before] ?? [],
				made
			],
			"keys": this.history.keys[before] ?? [
				{
					"from": 1,
					"key": keyFor(number)
				}
			],
			"way": [],
			"speed": 0
		}, number);
	}

	mark(entity: number, at: number, what: "gone" | "up") {
		this.life[entity][what] = at;
		this.history.deeds[entity].push({ "at": at, "what": what });

		if (what === "gone") {
			this.setWay(entity, []);
			removeComponent(this.world, entity, this.position);
			this.nearby.remove(entity);
			this.buildingsNearby.remove(entity);
			this.entities = this.entities.filter((each) => each !== entity);
			this.buildings = this.buildings.filter((each) => each !== entity);
		}
	}

	isGoing(entity: number): boolean {
		return hasComponent(this.world, entity, this.way);
	}

	wayOf(entity: number): Place[] {
		return this.way[entity];
	}

	setWay(entity: number, way: Place[]) {
		this.way[entity] = way;

		if (way.length > 0) {
			addComponent(this.world, entity, this.way);
		} else {
			removeComponent(this.world, entity, this.way);
		}
	}

	placeOf(entity: number): Place {
		return { "x": this.position.x[entity], "y": this.position.y[entity] };
	}

	// Where it'll stand, once it's there.
	endOf(entity: number): Place {
		return this.way[entity].at(-1) ?? this.placeOf(entity);
	}

	bodyOf(entity: number): Body {
		const move = this.move[entity];

		return move === undefined
			? this.placeOf(entity)
			: {
					...this.placeOf(entity),
					"move": move
				};
	}

	setBody(entity: number, { move, x, y }: Body) {
		this.position.x[entity] = x;
		this.position.y[entity] = y;
		this.move[entity] = move;
		this.nearby.put(entity, this.placeOf(entity));
	}

	// Those as near as that to any of these places, and some a little further.
	around(places: Place[], reach: number): number[] {
		return this.nearby.around(places, reach).sort(this.byNumber);
	}

	buildingsAround(places: Place[], reach: number): number[] {
		return this.buildings.length === 0
			? []
			: this.buildingsNearby.around(places, reach).sort(this.byNumber);
	}

	records(): Unit[] {
		return this.numbered.map((entity) => ({
			"life": this.life[entity],
			"body": this.bodyOf(entity),
			"deeds": this.history.deeds[entity],
			"keys": this.history.keys[entity],
			"seenBy": this.seenBy[entity],
			"hasTrained": this.hasTrained[entity],
			"training": this.training[entity],
			"way": this.way[entity],
			"speed": this.order.speed[entity],
			"sent": this.order.sent[entity],
			"cutOff": this.order.cutOff[entity],
			"order": this.order.number[entity],
			"next": this.order.next[entity],
			"still": this.wait.still[entity],
			"asks": this.wait.asks[entity],
			"aside": this.wait.aside[entity],
			"letsGo": this.wait.letsGo[entity],
			"stood": this.wait.stood[entity],
			"held": this.wait.held[entity]
		}));
	}

	private add({ asks = 0, aside, body, cutOff = 0, deeds, hasTrained = false, held, keys, letsGo = 0, life, next = [], order = 0, seenBy = [], sent, speed, still = 0, stood = false, training = { "queue": [], "spent": 0 }, way }: Unit, number: number): number {
		const entity = addEntity(this.world);

		this.numbered[number] = entity;
		this.number[entity] = number;
		this.kind[entity] = life.kind;
		this.life[entity] = life;
		this.position.x[entity] = body.x;
		this.position.y[entity] = body.y;
		this.setWay(entity, way);

		if (isThere(life) && this.kinds[life.kind]?.size !== undefined) {
			this.buildings = [...this.buildings, entity].sort(this.byNumber);
			this.buildingsNearby.put(entity, body);
		} else if (isThere(life)) {
			this.entities = [...this.entities, entity].sort(this.byNumber);
			addComponent(this.world, entity, this.position);
			this.setBody(entity, body);
		}

		this.history.deeds[entity] = deeds;
		this.history.keys[entity] = keys;
		this.seenBy[entity] = seenBy;
		this.hasTrained[entity] = hasTrained;
		this.training[entity] = training;
		this.order.speed[entity] = speed;
		this.order.sent[entity] = sent;
		this.order.cutOff[entity] = cutOff;
		this.order.number[entity] = order;
		this.order.next[entity] = next;
		this.wait.still[entity] = still;
		this.wait.asks[entity] = asks;
		this.wait.aside[entity] = aside;
		this.wait.letsGo[entity] = letsGo;
		this.wait.stood[entity] = stood;
		this.wait.held[entity] = held;

		return entity;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { shapeOfBuilding } = await import("./ground");

	const kinds = {
		"farm": {
			"speed": 0,
			"sight": 4,
			"size": 2,
			"shape": shapeOfBuilding(2)
		}
	};
	const at = (x: number): Unit => ({
		"life": {
			"at": 0,
			"kind": "walker",
			"x": x,
			"y": 0
		},
		"body": { "x": x, "y": 0 },
		"deeds": [],
		"keys": [],
		"way": [],
		"speed": 0
	});
	const units = new Units([
		at(0),
		at(1),
		at(2),
		at(3)
	], kinds);
	const [first, second, third, fourth] = units.entities;

	// whichever set off last, they're in the order they were made, and kept and brought back they're as they were
	units.setWay(third, [
		{ "x": 9, "y": 9 }
	]);
	units.setWay(first, [
		{ "x": 9, "y": 0 }
	]);

	for (const each of [
		units,
		new Units(JSON.parse(JSON.stringify(units.records())), kinds)
	]) {
		assert.deepEqual([each.going, each.standing], [
			[first, third],
			[second, fourth]
		]);
		assert.deepEqual(each.endOf(third), { "x": 9, "y": 9 });
	}

	units.setWay(first, []);
	assert.deepEqual([units.going, units.standing], [
		[third],
		[first, second, fourth]
	]);
	assert.deepEqual(units.endOf(first), { "x": 0, "y": 0 });

	// a building's number is another's once it's gone and all who saw it know, and not before
	const make = (kind: string) => units.make({
		"at": 5,
		"kind": kind,
		"x": 0,
		"y": 0
	}, () => "a key");
	const farm = make("farm");

	assert.equal(units.numberOf(farm), 4);
	assert.deepEqual([
		units.buildings,
		units.standing.includes(farm)
	], [
		[farm],
		false
	]);
	units.seenBy[farm].push("another");
	units.mark(farm, 6, "gone");
	assert.deepEqual([
		units.buildings,
		units.numberOf(make("walker"))
	], [[], 5]);
	units.seenBy[farm].pop();

	const walker = make("walker");

	assert.equal(units.numberOf(walker), 4);
	assert.equal(units.history.deeds[walker].length, 3);
	assert.deepEqual(units.entities.map((entity) => units.numberOf(entity)), [0, 1, 2, 3, 4, 5]);
}
