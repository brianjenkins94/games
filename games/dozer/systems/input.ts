import { query } from "bitecs";
import Phaser from "phaser";
import { Direction } from "../schemas/direction";
import { MoveIntent } from "../schemas/moveIntent";

export function inputSystem(world) {
	const { cursors } = world;

	for (const eid of query(world, [MoveIntent])) {
		if (Phaser.Input.Keyboard.JustDown(cursors.up)) {
			MoveIntent.direction[eid] = Direction.Up;
		} else if (Phaser.Input.Keyboard.JustDown(cursors.right)) {
			MoveIntent.direction[eid] = Direction.Right;
		} else if (Phaser.Input.Keyboard.JustDown(cursors.down)) {
			MoveIntent.direction[eid] = Direction.Down;
		} else if (Phaser.Input.Keyboard.JustDown(cursors.left)) {
			MoveIntent.direction[eid] = Direction.Left;
		}
	}
}
