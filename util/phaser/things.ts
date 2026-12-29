import { addComponent, addEntity, createWorld, hasComponent, query, removeComponent, removeEntity } from "bitecs";

interface Things {
	"world": object;
	"position": { "x": number[]; "y": number[] };
	"order": { "x": number[]; "y": number[]; "speed": (number | undefined)[] };
	"kinds": Map<string, object>;
	"entities": Map<any, number>;
	"byEntity": any[];
	"send"?: (order: Order) => void;
}

export interface Order { "thing": number; "x": number; "y": number; "speed"?: number }

export interface ThingState { "thing": number; "x": number; "y": number; "order"?: Order }

// How far a thing here can be from where the host has it before it is put there: closer, and it is only a moment behind.
const CLOSE = 16;

const known = new WeakMap<object, Things>();

function kindOf({ kinds }: Things, name: string): object {
	if (!kinds.has(name)) {
		kinds.set(name, {});
	}

	return kinds.get(name);
}

function adopt(things: Things, thing) {
	const { byEntity, entities, position, world } = things;
	const entity = addEntity(world);

	entities.set(thing, entity);
	byEntity[entity] = thing;
	addComponent(world, entity, position);
	addComponent(world, entity, kindOf(things, thing.name));

	// bitecs holds where it is, and Phaser reads it there.
	for (const axis of ["x", "y"]) {
		position[axis][entity] = thing[axis];
		Object.defineProperty(thing, axis, {
			"configurable": true,
			"enumerable": true,
			"get": () => position[axis][entity],
			"set": function(value: number) {
				position[axis][entity] = value;
			}
		});
	}

	thing.once("destroy", function() {
		for (const axis of ["x", "y"]) {
			Object.defineProperty(thing, axis, {
				"configurable": true,
				"enumerable": true,
				"writable": true,
				"value": thing[axis]
			});
		}

		entities.delete(thing);
		byEntity[entity] = undefined;
		removeEntity(world, entity);
	});
}

function thingsOf(scene): Things {
	if (!known.has(scene)) {
		known.set(scene, {
			"world": createWorld(),
			"position": { "x": [], "y": [] },
			"order": { "x": [], "y": [], "speed": [] },
			"kinds": new Map(),
			"entities": new Map(),
			"byEntity": []
		});
	}

	const things = known.get(scene);

	// Whatever has a name is an entity, from the first time anything asks after it's named.
	for (const thing of scene.children.list) {
		if (thing.name !== "" && !things.entities.has(thing)) {
			adopt(things, thing);
		}
	}

	return things;
}

export function thingsNamed(scene, name: string): any[] {
	const things = thingsOf(scene);

	return [
		...query(things.world, [
			kindOf(things, name)
		])
	].map((entity) => things.byEntity[entity]);
}

function giveOrder({ order, world }: Things, { thing, x, y, speed }: Order) {
	addComponent(world, thing, order);
	order.x[thing] = x;
	order.y[thing] = y;
	order.speed[thing] = speed;
}

// At `speed`, in pixels a second as Phaser has it, or there by the next frame.
export function moveTo(thing, x: number, y: number, speed?: number) {
	const things = thingsOf(thing.scene);
	const entity = things.entities.get(thing);

	if (entity === undefined) {
		throw new Error("Unable to move a thing with no name.");
	}

	const order = {
		"thing": entity,
		"x": x,
		"y": y,
		"speed": speed
	};

	if (things.send === undefined) {
		giveOrder(things, order);
	} else {
		things.send(order);
	}
}

export function carryOutOrders(scene, delta = 0) {
	const { order, position, world } = thingsOf(scene);

	for (const entity of [
		...query(world, [order, position])
	]) {
		const dx = order.x[entity] - position.x[entity];
		const dy = order.y[entity] - position.y[entity];
		const left = Math.hypot(dx, dy);
		const step = (order.speed[entity] ?? Infinity) * delta / 1000;

		if (order.speed[entity] === undefined || step >= left) {
			position.x[entity] = order.x[entity];
			position.y[entity] = order.y[entity];
			removeComponent(world, entity, order);
		} else {
			position.x[entity] += dx * step / left;
			position.y[entity] += dy * step / left;
		}
	}
}

// What a match (util/match) shares a scene by. Its orders go to `send`, not straight to its things.
export function shareThings(scene, send: (order: Order) => void) {
	const things = thingsOf(scene);
	const { byEntity, order, position, world } = things;

	things.send = send;

	return {
		"nameOf": (thing: number): string | undefined => byEntity[thing]?.name,
		"order": (given: Order) => { giveOrder(things, given); },
		"read": (): ThingState[] => [
			...query(world, [position])
		].map((thing) => ({
			"thing": thing,
			"x": position.x[thing],
			"y": position.y[thing],
			...hasComponent(world, thing, order)
				? {
						"order": {
							"thing": thing,
							"x": order.x[thing],
							"y": order.y[thing],
							"speed": order.speed[thing]
						}
					}
				: {}
		})),
		"write": function(state: ThingState[]) {
			for (const { thing, x, y, "order": given } of state) {
				if (Math.hypot(x - position.x[thing], y - position.y[thing]) > CLOSE || (given === undefined && !hasComponent(world, thing, order))) {
					removeComponent(world, thing, order);
					position.x[thing] = x;
					position.y[thing] = y;
				}

				if (given !== undefined) {
					giveOrder(things, given);
				}
			}
		}
	};
}
