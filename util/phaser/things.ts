import { addComponent, addEntity, createWorld, query, removeComponent, removeEntity } from "bitecs";

// What a rule can tell a match's units and buildings.
export interface Orders {
	"send": (things: any[], x: number, y: number, how: { "isNext"?: boolean; "isFighting"?: boolean; "speed"?: number }) => void;
	"attack": (things: any[], other: any) => void;
	"stop": (things: any[]) => void;
	"build": (kind: string, x: number, y: number) => boolean;
	"train": (things: any[], kind: string) => void;
	"cancel": (things: any[], index?: number) => void;
}

interface Things {
	"world": object;
	"position": { "x": number[]; "y": number[] };
	"order": { "x": number[]; "y": number[]; "speed": (number | undefined)[] };
	"kinds": Map<string, object>;
	"entities": Map<any, number>;
	"byEntity": any[];
	"orders"?: Orders;
}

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

function thingsOfAll(sent: any[]): Things {
	const things = thingsOf(sent[0].scene);

	if (sent.some((each) => !things.entities.has(each))) {
		throw new Error("Unable to move a thing with no name.");
	}

	return things;
}

// At `speed`, in pixels a second as Phaser has it, or there by the next frame. A match's units go at their kind's unless
// it's said. Several go together, each to a place of its own.
export function moveTo(thing, x: number, y: number, speed?: number) {
	const sent = [thing].flat();

	if (sent.length === 0) {
		return;
	}

	const things = thingsOfAll(sent);
	const [entity] = sent.map((each) => things.entities.get(each));

	if (things.orders !== undefined) {
		things.orders.send(sent, x, y, { "speed": speed });

		return;
	}

	if (sent.length > 1) {
		throw new Error("Not yet implemented.");
	}

	addComponent(things.world, entity, things.order);
	things.order.x[entity] = x;
	things.order.y[entity] = y;
	things.order.speed[entity] = speed;
}

// There once it's been where it's going, and everywhere else it was already told to go next.
export function thenMoveTo(thing, x: number, y: number) {
	tell(thing, (orders, sent) => { orders.send(sent, x, y, { "isNext": true }); });
}

function tell(thing, order: (orders: Orders, told: any[]) => void) {
	const told = [thing].flat();

	if (told.length > 0) {
		const { orders } = thingsOfAll(told);

		if (orders === undefined) {
			throw new Error("Not yet implemented.");
		}

		order(orders, told);
	}
}

// Wherever it goes, until it's gone. One left standing attacks whoever comes near by itself.
export function attack(thing, other) {
	tell(thing, (orders, told) => { orders.attack(told, other); });
}

// There, attacking whoever it meets on the way.
export function attackTo(thing, x: number, y: number) {
	tell(thing, (orders, sent) => { orders.send(sent, x, y, { "isFighting": true }); });
}

export function stop(thing) {
	tell(thing, (orders, told) => { orders.stop(told); });
}

// If there's room for it there.
export function build(scene, kind: string, x: number, y: number): boolean {
	const { orders } = thingsOf(scene);

	if (orders === undefined) {
		throw new Error("Not yet implemented.");
	}

	return orders.build(kind, x, y);
}

// After whoever a building was already told to train. They go where it was told to move to.
export function train(building, kind: string) {
	tell(building, (orders, told) => { orders.train(told, kind); });
}

// A building that's going up, or else one it was to train: the last, or the one in this place in its queue.
export function cancel(building, index?: number) {
	tell(building, (orders, told) => { orders.cancel(told, index); });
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

// What a match (util/match) does with a scene: a rule's orders go to it, not straight to its things.
export function sendOrders(scene, orders: Orders) {
	thingsOf(scene).orders = orders;
}

// A thing out of sight is on the scene still, and no rule finds it.
export function setInSight(thing, seen: boolean) {
	const things = thingsOf(thing.scene);
	const entity = things.entities.get(thing);

	if (seen) {
		addComponent(things.world, entity, kindOf(things, thing.name));
	} else {
		removeComponent(things.world, entity, kindOf(things, thing.name));
	}

	thing.setVisible(seen);
}
