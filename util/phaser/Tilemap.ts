import Phaser from "phaser";
import { Pieces, showPieces } from "./pieces";

function eachCell(source: (number | undefined)[][], callback: (gid: number, column: number, row: number) => void) {
	for (const [row, cells] of source.entries()) {
		for (const [column, gid] of cells.entries()) {
			if (gid !== undefined) {
				callback(gid, column, row);
			}
		}
	}
}

class Layer {
	data: number[];
	height: number;
	id: number;
	name: string;
	opacity = 1;
	type = "tilelayer";
	visible = true;
	width: number;
	x = 0;
	y = 0;
	properties?: object[];

	constructor(name: string, tilemap: Tilemap) {
		this.data = new Array(tilemap.width * tilemap.height).fill(0);
		this.height = tilemap.height;
		this.id = tilemap.nextlayerid;
		this.name = name;
		this.width = tilemap.width;
	}

	addProperty(property: object) {
		this.properties ??= [];
		this.properties.push(property);

		return this;
	}

	fill(gid: number) {
		this.data = this.data.fill(gid);

		return this;
	}

	bitblt(dx: number, dy: number, source: (number | undefined)[][]) {
		eachCell(source, (gid, column, row) => {
			this.data[((dy + row) * this.width) + dx + column] = gid;
		});

		return this;
	}
}

class ObjectLayer {
	draworder = "topdown";
	id = 8;
	name: string;
	objects: object[] = [];
	opacity = 1;
	type = "objectgroup";
	visible = true;
	x = 0;
	y = 0;
	properties?: object[];
	// (Phaser copies a map deeply, and never sees a private field: a plain one would be a loop)
	readonly #tilemap: Tilemap;

	constructor(name: string, tilemap: Tilemap) {
		this.name = name;
		this.#tilemap = tilemap;
	}

	addProperty(property: object) {
		this.properties ??= [];
		this.properties.push(property);

		return this;
	}

	// Those of one name together, in the order the names come.
	get named(): { "id": number; "name": string; "texture": string }[] {
		const objects = this.objects as { "gid": number; "id": number; "name": string }[];

		return [
			...new Set(objects.map(({ name }) => name))
		].flatMap((each) => objects.filter(({ name }) => name === each).map(({ gid, id, name }) => ({
			"id": id,
			"name": name,
			"texture": this.tilesetOf(gid)
		})));
	}

	addObject(gid: number, x: number, y: number, name = this.tilesetOf(gid)) {
		this.objects.push({
			"gid": gid,
			"height": this.#tilemap.tileheight,
			// TODO: This assumes one tile per tileset.
			"id": (this.objects as any[]).length + 1,
			"name": name,
			"rotation": 0,
			"type": "",
			"visible": true,
			"width": this.#tilemap.tilewidth,
			"x": x * this.#tilemap.tilewidth,
			// (Tiled places a tile's object by its bottom left)
			"y": (y + 1) * this.#tilemap.tileheight
		});
	}

	// (each by the name of its tileset, unless there's one for them all)
	bitblt(dx: number, dy: number, source: (number | undefined)[][], name?: string) {
		eachCell(source, (gid, column, row) => {
			this.addObject(gid, dx + column, dy + row, name);
		});

		return this;
	}

	private tilesetOf(gid: number): string {
		return this.#tilemap.tilesets.find((ts) => ts.firstgid === gid)["name"];
	}
}

// What a tile says of itself, as Tiled has it, by its place in its tileset.
// Phaser gives it to each thing made of the tile, as its data.
export function being(what: string, id = 0) {
	return {
		"id": id,
		"properties": [
			{ "name": what, "type": "bool", "value": true }
		]
	};
}

export const BLOCKS = [
	being("blocks")
];

export class Tilemap {
	compressionlevel = -1;
	height: number;
	infinite = false;
	layers: any[] = [];
	nextlayerid = 1;
	nextobjectid = 1;
	orientation = "orthogonal";
	renderorder = "right-down";
	tiledversion = "1.11.0";
	tileheight: number;
	tilesets: any[] = [];
	tilewidth: number;
	type = "map";
	version = "1.10";
	width: number;
	// (Phaser copies a map deeply, and never sees a private field)
	readonly #blocking = new Set<number>();

	constructor(width: number, height: number, tileWidth = 32, tileHeight = 32) {
		this.width = width;
		this.height = height;
		this.tilewidth = tileWidth;
		this.tileheight = tileHeight;
	}

	addTileset(name: string, imagePath: string, tileProperties: ReturnType<typeof being>[] = [], columns = 1, rows = 1, spacing = 0) {
		const before = this.tilesets.at(-1);
		const firstgid = before === undefined
			? 1
			: before.firstgid + before.tilecount;

		for (const { id, properties } of tileProperties) {
			if (properties.some(({ name, value }) => name === "blocks" && value)) {
				this.#blocking.add(firstgid + id);
			}
		}

		this.tilesets.push({
			"columns": columns,
			"firstgid": firstgid,
			"image": imagePath,
			"imageheight": (this.tileheight + spacing) * rows - spacing,
			"imagewidth": (this.tilewidth + spacing) * columns - spacing,
			"margin": 0,
			"name": name,
			"spacing": spacing,
			"tilecount": columns * rows,
			"tileheight": this.tileheight,
			"tilewidth": this.tilewidth,
			"tiles": tileProperties
		});
		this.nextobjectid += 1;
	}

	addLayer(name: string) {
		this.layers.push(new Layer(name, this));
		this.nextlayerid += 1;

		return this.layers.at(-1) as Layer;
	}

	// For a map too big to have a tile for every place in it (Phaser makes an object of each).
	addPieces(name: string, gidAt: (column: number, row: number) => number) {
		this.layers.push(new Pieces(name, this, gidAt));
		this.nextlayerid += 1;

		return this.layers.at(-1) as Pieces;
	}

	blocks(column: number, row: number): boolean {
		return this.layers.some((layer) => layer instanceof Pieces && this.#blocking.has(layer.gidAt(column, row)));
	}

	addObjectLayer(name: string) {
		this.layers.push(new ObjectLayer(name, this));
		this.nextlayerid += 1;

		return this.layers.at(-1) as ObjectLayer;
	}
}

// What's particular to the things an object layer names.
export type ThingConfig = Record<string, { "depth"?: number }>;

// Each tile layer is a thing by its own name, and so is each object, with a body for physics to ask about.
export function load(
	scene: Phaser.Scene,
	levelName: string,
	tilemapData: Tilemap,
	thingConfig: ThingConfig = {}
) {
	scene.cache.tilemap.add(levelName, {
		"format": Phaser.Tilemaps.Formats.TILED_JSON,
		"data": tilemapData
	});

	for (const { name, image } of tilemapData.tilesets) {
		scene.load.image(name, image);
	}

	scene.load.once("complete", function() {
		const map = scene.make.tilemap({ "key": levelName });

		for (const { name } of tilemapData.tilesets) {
			map.addTilesetImage(name, name);
		}

		for (const layer of tilemapData.layers) {
			if (layer.type === "tilelayer") {
				map.createLayer(layer.name, map.tilesets).setName(layer.name);

				continue;
			}

			if (layer instanceof Pieces) {
				showPieces(scene, map, layer);

				continue;
			}

			for (const { id, name, texture } of layer.named) {
				for (const thing of map.createFromObjects(layer.name, { "id": id, "key": texture }) as any[]) {
					thing.setDepth(thingConfig[name]?.depth ?? 0);
					scene.physics.add.existing(thing);
				}
			}
		}
	});
}
