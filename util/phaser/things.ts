import { addComponent, addEntity, createWorld, query, removeComponent, removeEntity } from "bitecs";

interface Things {
	"world": object;
	"position": { "x": number[]; "y": number[] };
	"order": { "x": number[]; "y": number[] };
	"kinds": Map<string, object>;
	"entities": Map<any, number>;
	"byEntity": any[];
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
			"order": { "x": [], "y": [] },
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

export function moveTo(thing, x: number, y: number) {
	const { entities, order, world } = thingsOf(thing.scene);
	const entity = entities.get(thing);

	if (entity === undefined) {
		throw new Error("Unable to move a thing with no name.");
	}

	addComponent(world, entity, order);
	order.x[entity] = x;
	order.y[entity] = y;
}

export function carryOutOrders(scene) {
	const { order, position, world } = thingsOf(scene);

	for (const entity of [
		...query(world, [order, position])
	]) {
		position.x[entity] = order.x[entity];
		position.y[entity] = order.y[entity];
		removeComponent(world, entity, order);
	}
}
