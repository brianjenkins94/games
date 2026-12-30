import { addComponent, addEntity, createWorld, query, removeComponent, removeEntity } from "bitecs";

interface Things {
	"world": object;
	"position": { "x": number[]; "y": number[] };
	"order": { "x": number[]; "y": number[]; "speed": (number | undefined)[] };
	"kinds": Map<string, object>;
	"entities": Map<any, number>;
	"byEntity": any[];
	"send"?: (things: any[], x: number, y: number, speed?: number) => void;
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

// At `speed`, in pixels a second as Phaser has it, or there by the next frame. A match's units go at their kind's unless
// it's said. Several go together, each to a place of its own.
export function moveTo(thing, x: number, y: number, speed?: number) {
	const sent = [thing].flat();

	if (sent.length === 0) {
		return;
	}

	const things = thingsOf(sent[0].scene);
	const [entity] = sent.map((each) => things.entities.get(each));

	if (sent.some((each) => !things.entities.has(each))) {
		throw new Error("Unable to move a thing with no name.");
	}

	if (things.send !== undefined) {
		things.send(sent, x, y, speed);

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

// What a match (util/match) does with a scene: a rule's orders go to `send`, not straight to its things.
export function sendOrders(scene, send: (things: any[], x: number, y: number, speed?: number) => void) {
	thingsOf(scene).send = send;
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
