import type { Place } from "./level";
import { load } from "../../util/phaser/Tilemap";
import { level } from "./level";

const { places, tilemap } = level;
const [WIDE, HIGH] = [tilemap.width * tilemap.tilewidth, tilemap.height * tilemap.tileheight];

const VIEW_SPEED = 900;
// (by halves, so each pixel shown is one of the map's)
const FURTHEST = 1 / 8;

const [MINERALS, GAS, NEUTRAL, SHADE] = [0x5FC8F0, 0x3FBF5F, 0xE8D27A, 0x0A2A3A];
// StarCraft's, in the order it gives them out.
const PLAYERS = [0xF40404, 0x0C48CC, 0x2CB494, 0x88409C, 0xF88C14, 0x703014, 0xCCE0D0, 0xFCFC38];

export const name = "sc1";

// There are no pictures of what's on the map, so each is a shape as big as it'd be.
const shapes = {
	"mineral_field": function(pen, { x, y }: Place) {
		pen.fillStyle(SHADE, 0.6).fillRect(x - 30, y - 6, 60, 18);
		pen.fillStyle(MINERALS);

		for (const [across, high] of [
			[-20, 16],
			[-6, 24],
			[8, 20],
			[20, 14]
		]) {
			pen.fillTriangle(x + across - 7, y + 10, x + across + 7, y + 10, x + across, y + 10 - high);
		}
	},
	"vespene_geyser": function(pen, { x, y }: Place) {
		pen.fillStyle(SHADE, 0.6).fillEllipse(x, y, 124, 60);
		pen.lineStyle(4, GAS).strokeEllipse(x, y, 124, 60);
		pen.fillStyle(GAS).fillEllipse(x - 24, y, 26, 14).fillEllipse(x + 20, y - 8, 26, 14).fillEllipse(x + 12, y + 14, 20, 10);
	},
	"start_location": function(pen, { properties, x, y }: Place) {
		const colour = PLAYERS[properties.find((property) => property.name === "owner").value];

		pen.fillStyle(colour, 0.35).fillRect(x - 64, y - 48, 128, 96);
		pen.lineStyle(4, colour).strokeRect(x - 64, y - 48, 128, 96);
	},
	"unit": function(pen, { x, y }: Place) {
		pen.fillStyle(NEUTRAL).fillCircle(x, y, 8);
	}
};

export function preload(scene) {
	load(scene, level.name, tilemap);
}

function zoomBy(scene, times: number) {
	const camera = scene.cameras.main;

	camera.setZoom(Math.min(1, Math.max(FURTHEST, camera.zoom * times)));
}

export function create(scene) {
	const camera = scene.cameras.main;
	const pen = scene.add.graphics();

	for (const place of places) {
		shapes[place.type]?.(pen, place);
	}

	const start = places.find(({ type }) => type === "start_location");

	camera.centerOn(start?.x ?? WIDE / 2, start?.y ?? HIGH / 2);
	scene.input.on("pointermove", function({ isDown, position, prevPosition }) {
		if (isDown) {
			camera.setScroll(camera.scrollX - (position.x - prevPosition.x) / camera.zoom, camera.scrollY - (position.y - prevPosition.y) / camera.zoom);
		}
	});
	scene.input.on("wheel", (pointer, over, across, down: number) => {
		zoomBy(scene, down > 0
			? 1 / 2
			: 2);
	});
	document.querySelector("#about").textContent = `${level.name.split("/").at(-1)}, ${String(tilemap.width)} × ${String(tilemap.height)}. Drag or use the arrows to look around, and the wheel to see more of it.`;
}

// (one that's smaller than the view is in the middle of it)
function holdView(camera) {
	const [wide, high] = [Math.max(WIDE, camera.width / camera.zoom), Math.max(HIGH, camera.height / camera.zoom)];

	camera.setBounds((WIDE - wide) / 2, (HIGH - high) / 2, wide, high);
}

export function update(scene, time: number, delta: number) {
	const { down, left, right, up } = scene.input.keyboard.createCursorKeys();
	const camera = scene.cameras.main;

	holdView(camera);

	const step = VIEW_SPEED * delta / 1000 / camera.zoom;

	camera.scrollX += (Number(right.isDown) - Number(left.isDown)) * step;
	camera.scrollY += (Number(down.isDown) - Number(up.isDown)) * step;
}
