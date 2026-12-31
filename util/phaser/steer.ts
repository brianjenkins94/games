import Phaser from "phaser";

// As fast on a slant as along a side, and still when no arrow key is held.
export function steer(thing, speed: number) {
	const { down, left, right, up } = thing.scene.input.keyboard.createCursorKeys();
	const { x, y } = new Phaser.Math.Vector2(Number(right.isDown) - Number(left.isDown), Number(down.isDown) - Number(up.isDown)).setLength(speed);

	thing.body.setVelocity(x, y);
}
