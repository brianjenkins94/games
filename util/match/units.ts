import type { Key } from "./history";
import type { Body, Move, Place } from "./simulation";
import { addComponent, addEntity, createWorld, hasComponent, Not, query, removeComponent } from "bitecs";
import { isEntry } from "@brianjenkins94/util/env";
import { Nearby } from "./nearby";

export interface Held { "ticks": number; "left": number; "lookAt": number; "gaveUp": boolean }

// One part of where it's told to go: its own place there, how fast, and which of the orders it's of, as those sent
// together can trade places.
export interface Leg { "to": Place; "order": number; "speed": number }

// A unit as it's kept when its page reloads, and as whoever only looks is given it.
export interface Unit {
	"kind": string;
	"body": Body;
	// Every move and key from the start, as any of it may have to be shown.
	"moves": Move[];
	"keys": Key[];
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

// One side's units, as entities of a world of their own. What's known of them is in columns, each by the entity.
export class Units {
	// Each by its number, which is what the other players know it by, and is never another's.
	readonly entities: number[] = [];

	readonly position = { "x": [] as number[], "y": [] as number[] };
	readonly kind: string[] = [];
	readonly move: (Move | undefined)[] = [];
	readonly history = { "moves": [] as Move[][], "keys": [] as Key[][] };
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
	private readonly world = createWorld();
	private readonly nearby = new Nearby<number>();

	constructor(units: Unit[]) {
		for (const unit of units) {
			this.add(unit);
		}
	}

	// In the order they were made, whichever set off last, or a page that reloads would have them step in another.
	get going(): number[] {
		return [
			...query(this.world, [this.position, this.way])
		].sort((one, other) => one - other);
	}

	get standing(): number[] {
		return [
			...query(this.world, [this.position, Not(this.way)])
		].sort((one, other) => one - other);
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
			: { ...this.placeOf(entity), "move": move };
	}

	setBody(entity: number, { move, x, y }: Body) {
		this.position.x[entity] = x;
		this.position.y[entity] = y;
		this.move[entity] = move;
		this.nearby.put(entity, this.placeOf(entity));
	}

	// Those as near as that to any of these places, and some a little further.
	around(places: Place[], reach: number): number[] {
		return this.nearby.around(places, reach).sort((one, other) => one - other);
	}

	records(): Unit[] {
		return this.entities.map((entity) => ({
			"kind": this.kind[entity],
			"body": this.bodyOf(entity),
			"moves": this.history.moves[entity],
			"keys": this.history.keys[entity],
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

	private add({ asks = 0, aside, body, cutOff = 0, held, keys, kind, letsGo = 0, moves, next = [], order = 0, sent, speed, still = 0, stood = false, way }: Unit) {
		const entity = addEntity(this.world);

		this.entities.push(entity);
		addComponent(this.world, entity, this.position);
		this.setBody(entity, body);
		this.setWay(entity, way);
		this.kind[entity] = kind;
		this.history.moves[entity] = moves;
		this.history.keys[entity] = keys;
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
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const at = (x: number): Unit => ({
		"kind": "walker",
		"body": { "x": x, "y": 0 },
		"moves": [],
		"keys": [],
		"way": [],
		"speed": 0
	});
	const units = new Units([at(0), at(1), at(2), at(3)]);
	const [first, second, third, fourth] = units.entities;

	// whichever set off last, they're in the order they were made, and kept and brought back they're as they were
	units.setWay(third, [
		{ "x": 9, "y": 9 }
	]);
	units.setWay(first, [
		{ "x": 9, "y": 0 }
	]);

	for (const each of [units, new Units(JSON.parse(JSON.stringify(units.records())))]) {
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
}
