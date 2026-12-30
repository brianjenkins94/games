import type { Level } from "./index";
import { blocking, Tilemap } from "../../../util/phaser/Tilemap";
import terrain from "./terrain.json" with { "type": "json" };

// One of Warcraft 2's own maps, as Tiled has it.
const NAME = "Plains of snow BNE";

const TILE = 64;
// What a tile is, by its gid: land, water, coast, or nothing that can be crossed.
const [LAND, , COAST] = [0, 1, 2];

interface Tiled {
	"height": number;
	"layers": { "type": string; "data"?: number[] }[];
	"properties": { "name": string; "value": unknown }[];
	"tilesets": { "columns": number; "image": string; "name": string; "spacing": number; "tilecount": number; "tileheight": number; "tilewidth": number }[];
	"width": number;
}

// Its tiles, side by side and as big as the ones here.
async function paintedTiles(address: string, { columns, spacing, tilecount, tileheight, tilewidth }: Tiled["tilesets"][0]) {
	const image = new Image();
	const canvas = document.createElement("canvas");

	// (or what's painted from another site can't be read back)
	image.crossOrigin = "anonymous";
	image.src = address;
	await image.decode();
	canvas.width = columns * TILE;
	canvas.height = tilecount / columns * TILE;

	const pen = canvas.getContext("2d");

	pen.imageSmoothingEnabled = false;

	for (let id = 0; id < tilecount; id += 1) {
		const [column, row] = [
			id % columns,
			Math.floor(id / columns)
		];

		pen.drawImage(image, column * (tilewidth + spacing), row * (tileheight + spacing), tilewidth, tileheight, column * TILE, row * TILE, TILE, TILE);
	}

	return canvas.toDataURL();
}

// Of those it has a place for, the first, and the furthest from it that can be walked to.
function farApart(starts: Level["starts"], tilemap: Tilemap): Level["starts"] {
	const [first] = starts;
	const reached = new Set([
		first.join(" ")
	]);
	const next = [first];

	for (const [column, row] of next) {
		for (const [x, y] of [
			[column + 1, row],
			[column - 1, row],
			[column, row + 1],
			[column, row - 1]
		]) {
			const isOn = x >= 0 && y >= 0 && x < tilemap.width && y < tilemap.height;

			if (isOn && !reached.has(`${String(x)} ${String(y)}`) && !tilemap.blocks(x, y)) {
				reached.add(`${String(x)} ${String(y)}`);
				next.push([x, y]);
			}
		}
	}

	const far = ([column, row]: number[]) => Math.hypot(column - first[0], row - first[1]);

	return [
		first,
		starts.filter((start) => reached.has(start.join(" "))).sort((one, other) => far(other) - far(one))[0]
	];
}

// Nothing where another map stands in for it.
export async function plainsOfSnow(): Promise<Level | undefined> {
	const answer = await fetch(new URL("../assets/maps/ladder/Plains of snow BNE.json", import.meta.url));
	const map: Tiled | { "standsIn": string } = await answer.json();

	if ("standsIn" in map) {
		return undefined;
	}

	const { height, layers, properties, "tilesets": [tileset], width } = map;
	const { data } = layers.find(({ type }) => type === "tilelayer");
	const tilemap = new Tilemap(width, height, TILE, TILE);
	const { columns, name, tilecount } = tileset;
	const said = Object.fromEntries(properties.map((property) => [property.name, property.value as number]));

	tilemap.addTileset(
		name,
		await paintedTiles(new URL(tileset.image, answer.url).toString(), tileset),
		Array.from({ "length": tilecount }, (_, id) => id).filter((id) => ![LAND, COAST].includes(terrain[name][id + 1])).map(blocking),
		columns,
		tilecount / columns
	);
	tilemap.addPieces("ground", (column, row) => data[row * width + column]);

	return {
		"name": NAME,
		"season": "winter",
		"starts": farApart(Array.from({ "length": said["numPlayers"] }, (_, player) => [
			said[`p${String(player)}_startX`],
			said[`p${String(player)}_startY`]
		]), tilemap),
		"tilemap": tilemap
	};
}
