import { groundOf } from "../../util/match";
import { octagon, outlineOf } from "../../util/match/shape";
import { isBuilding, kinds } from "./rules";

// Units rest on a grid of quarter tiles, and look for their ways on it up close (F-9).
const PARTS = 4;
const [LINE, BLOCKS, UNIT] = [0xFFFFFF, 0xE0604F, 0xFFFFFF];

const shown = new WeakSet<object>();

export function togglePathing(scene) {
	if (!shown.delete(scene)) {
		shown.add(scene);
	}
}

function drawLines({ height, scrollX, scrollY, width }, pen, every: number, alpha: number) {
	pen.lineStyle(1, LINE, alpha);

	for (let x = Math.ceil(scrollX / every) * every; x <= scrollX + width; x += every) {
		pen.lineBetween(x, scrollY, x, scrollY + height);
	}

	for (let y = Math.ceil(scrollY / every) * every; y <= scrollY + height; y += every) {
		pen.lineBetween(scrollX, y, scrollX + width, y);
	}
}

// Everything by its own box: a unit's may touch what's red, or another's, and never be over it.
export function drawPathing(scene, things: any[], pen) {
	// (as far as this player's side knows, which is what its units go by)
	const ground = groundOf(scene);

	if (!shown.has(scene) || ground === undefined) {
		return;
	}

	const { tile } = ground;
	const camera = scene.cameras.main;
	const { height, scrollX, scrollY, width } = camera;
	const boxOf = (thing) => outlineOf(kinds[thing.getData("kind")].shape, thing);

	pen.fillStyle(BLOCKS, 0.5);

	for (let row = Math.floor(scrollY / tile); row * tile < scrollY + height; row += 1) {
		for (let column = Math.floor(scrollX / tile); column * tile < scrollX + width; column += 1) {
			if (ground.blocksAt(column, row)) {
				pen.fillPoints(outlineOf(octagon(tile), { "x": (column + 0.5) * tile, "y": (row + 0.5) * tile }), true);
			}
		}
	}

	for (const building of things.filter(isBuilding)) {
		pen.fillPoints(boxOf(building), true);
	}

	drawLines(camera, pen, tile / PARTS, 0.08);
	drawLines(camera, pen, tile, 0.25);
	pen.lineStyle(2, UNIT);

	for (const unit of things.filter((thing) => !isBuilding(thing))) {
		pen.strokePoints(boxOf(unit), true);
	}
}
