import { Tilemap } from "../../util/phaser/Tilemap";

const ASSETS = "https://brianjenkins94.github.io/assets/sc1/maps/";
const name = new URLSearchParams(location.search).get("map") ?? "(8)Plains of Snow '98";

export interface Place { "name": string; "type": string; "x": number; "y": number; "properties": { "name": string; "value": number }[] }

interface Tiled {
	"height": number;
	"layers": { "type": string; "data"?: number[]; "objects"?: Place[] }[];
	"tileheight": number;
	"tilesets": { "columns": number; "image": string; "name": string; "spacing": number; "tilecount": number }[];
	"tilewidth": number;
	"width": number;
}

// One of StarCraft's own maps, as Tiled has it.
async function read() {
	const answer = await fetch(`${ASSETS}${name.split("/").map(encodeURIComponent).join("/")}.json`);

	if (!answer.ok) {
		document.querySelector("#about").textContent = `There's no map called ${name}.`;

		throw new Error(`Unable to find ${name}.`);
	}

	const { height, layers, tileheight, "tilesets": [tileset], tilewidth, width }: Tiled = await answer.json();
	const { data } = layers.find(({ type }) => type === "tilelayer");
	const tilemap = new Tilemap(width, height, tilewidth, tileheight);

	tilemap.addTileset(
		tileset.name,
		new URL(tileset.image, new URL(ASSETS)).toString(),
		[],
		tileset.columns,
		tileset.tilecount / tileset.columns,
		tileset.spacing
	);
	tilemap.addPieces("ground", (column, row) => data[row * width + column]);

	return {
		"name": name,
		"places": layers.flatMap(({ objects }) => objects ?? []),
		"tilemap": tilemap
	};
}

export const level = await read();
