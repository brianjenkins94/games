import Phaser from "phaser";

const { JustDown } = Phaser.Input.Keyboard;

// The way to the next square, when an arrow key has just been pressed.
export function arrowPressed(scene) {
	const { down, left, right, up } = scene.input.keyboard.createCursorKeys();
	const [{ "tilemap": { tileHeight, tileWidth } }] = scene.query("floor");

	if (JustDown(up)) {
		return { "x": 0, "y": -tileHeight };
	} else if (JustDown(right)) {
		return { "x": tileWidth, "y": 0 };
	} else if (JustDown(down)) {
		return { "x": 0, "y": tileHeight };
	} else if (JustDown(left)) {
		return { "x": -tileWidth, "y": 0 };
	}

	return undefined;
}

export function nextTo(thing, way, kind) {
	return thing.scene.query(kind).find(({ x, y }) => x === thing.x + way.x && y === thing.y + way.y);
}

export function hasRoom(thing, way) {
	const [floor] = thing.scene.query("floor");

	return floor.hasTileAtWorldXY(thing.x + way.x, thing.y + way.y) && nextTo(thing, way, "pushable") === undefined;
}
