import { isEntry } from "@brianjenkins94/util/env";
import { addComponent, addEntity, createWorld, query } from "bitecs";
import { Position } from "../schemas/position";
import { Pushable } from "../schemas/pushable";
import { Target } from "../schemas/target";

export function winSystem(world) {
	const targets = new Set<string>();

	for (const eid of query(world, [Target, Position])) {
		targets.add(`${Position.x[eid]},${Position.y[eid]}`);
	}

	if (targets.size === 0) {
		return;
	}

	for (const eid of query(world, [Pushable, Position])) {
		if (!targets.has(`${Position.x[eid]},${Position.y[eid]}`)) {
			return;
		}
	}

	world.onWin?.();
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	let wins = 0;
	const world = createWorld({
		"onWin": () => {
			wins += 1;
		}
	});

	function spawn(component: number[], x: number) {
		const eid = addEntity(world);

		addComponent(world, eid, Position);
		addComponent(world, eid, component);
		Position.x[eid] = x;
		Position.y[eid] = 0;

		return eid;
	}

	spawn(Target, 1);
	spawn(Target, 2);
	spawn(Pushable, 1);

	const last = spawn(Pushable, 3);

	// won once every boulder is on a target, and not before
	winSystem(world);
	assert.equal(wins, 0);

	Position.x[last] = 2;
	winSystem(world);
	assert.equal(wins, 1);
}
