import { isEntry } from "@brianjenkins94/util/env";
import { addComponent, addEntity, createWorld, query } from "bitecs";
import { Direction } from "../schemas/direction";
import { MoveIntent } from "../schemas/moveIntent";
import { Position } from "../schemas/position";
import { Pushable } from "../schemas/pushable";

const deltas: Record<number, [number, number]> = {
	[Direction.Up]: [0, -1],
	[Direction.Right]: [1, 0],
	[Direction.Down]: [0, 1],
	[Direction.Left]: [-1, 0]
};

function pushableAt(world, x: number, y: number): number | undefined {
	return query(world, [Pushable, Position]).find((eid) => Position.x[eid] === x && Position.y[eid] === y);
}

export function movementSystem(world) {
	const { walls } = world;

	for (const eid of query(world, [MoveIntent, Position])) {
		const direction = MoveIntent.direction[eid];

		if (direction === Direction.None) {
			continue;
		}

		MoveIntent.direction[eid] = Direction.None;

		const [dx, dy] = deltas[direction];
		const x = Position.x[eid] + dx;
		const y = Position.y[eid] + dy;

		if (walls.has(`${x},${y}`)) {
			continue;
		}

		const pushed = pushableAt(world, x, y);

		if (pushed !== undefined) {
			if (walls.has(`${x + dx},${y + dy}`) || pushableAt(world, x + dx, y + dy) !== undefined) {
				continue;
			}

			Position.x[pushed] = x + dx;
			Position.y[pushed] = y + dy;
		}

		Position.x[eid] = x;
		Position.y[eid] = y;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// a corridor: where its player and its boulders are after each move is made
	function driven(corridor: string, moves: number[]) {
		const world = createWorld({
			"walls": new Set<string>()
		});
		const spawned = [];

		for (const [x, character] of corridor.split("").entries()) {
			if (character === "#") {
				world.walls.add(`${x},0`);
			} else if (character !== " ") {
				const eid = addEntity(world);

				addComponent(world, eid, Position);
				addComponent(world, eid, character === "@"
					? MoveIntent
					: Pushable);
				Position.x[eid] = x;
				Position.y[eid] = 0;
				spawned.push(eid);
			}
		}

		for (const move of moves) {
			for (const eid of query(world, [MoveIntent])) {
				MoveIntent.direction[eid] = move;
			}

			movementSystem(world);
		}

		return spawned.map((eid) => Position.x[eid]);
	}

	const { Left, Right } = Direction;

	// a boulder is pushed, and never pulled back
	assert.deepEqual(driven("#@$  #", [Right, Right, Left]), [2, 4]);

	// a wall stops the player, and a boulder, and two boulders are too heavy
	assert.deepEqual(driven("#@ #", [Left]), [1]);
	assert.deepEqual(driven("#@$#", [Right]), [1, 2]);
	assert.deepEqual(driven("#@$$ #", [Right]), [1, 2, 3]);
}
