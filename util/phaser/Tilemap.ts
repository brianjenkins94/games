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
		const objects = (this.objects as { "gid"?: number; "id": number; "name": string }[]).filter(({ gid }) => gid !== undefined);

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

	get texts(): { "name": string; "text": { "bold": boolean; "pixelsize": number; "text": string }; "x": number; "y": number }[] {
		return (this.objects as any[]).filter(({ text }) => text !== undefined);
	}

	// Words of its own, as Tiled has them: a sign, say.
	addText(name: string, x: number, y: number, words = "") {
		this.objects.push({
			"height": this.#tilemap.tileheight,
			"id": this.objects.length + 1,
			"name": name,
			"rotation": 0,
			"text": { "bold": true, "color": "#ffffff", "pixelsize": 22, "text": words },
			"type": "",
			"visible": true,
			"width": this.#tilemap.tilewidth,
			"x": x * this.#tilemap.tilewidth,
			"y": y * this.#tilemap.tileheight
		});

		return this;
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

// How much of something it has, as `being` says what it is.
export function having(what: string, count: number, id = 0) {
	return {
		"id": id,
		"properties": [
			{ "name": what, "type": "int", "value": count }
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

	addTileset(name: string, imagePath: string, tileProperties: (ReturnType<typeof being> | ReturnType<typeof having>)[] = [], columns = 1, rows = 1, spacing = 0) {
		const before = this.tilesets.at(-1);
		const firstgid = before === undefined
			? 1
			: before.firstgid + before.tilecount;

		for (const { id, properties } of tileProperties) {
			if (properties.some(({ name, value }) => name === "blocks" && value === true)) {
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

const levels = new WeakMap<Phaser.Scene, { "thingConfig": ThingConfig; "tilesets": any[] }>();

function given(thing, { thingConfig }: { "thingConfig": ThingConfig }) {
	thing.setDepth(thingConfig[thing.name]?.depth ?? 0);
	thing.scene.physics.add.existing(thing);

	return thing;
}

// One more of a kind the level has a tile for, where another thing is, and all that its tile says it is.
export function putAt(place, kind: string) {
	const level = levels.get(place.scene);
	const tileset = level.tilesets.find(({ name }) => name === kind);

	if (tileset === undefined) {
		throw new Error(`Unable to find a tile for "${kind}".`);
	}

	const thing = place.scene.add.sprite(place.x, place.y, kind).setName(kind);

	for (const { name, value } of tileset.tiles.flatMap(({ properties }) => properties)) {
		thing.setData(name, value);
	}

	return given(thing, level);
}

// Each tile layer is a thing by its own name, and so is each object, with a body for physics to ask about.
export function load(
	scene: Phaser.Scene,
	levelName: string,
	tilemapData: Tilemap,
	thingConfig: ThingConfig = {}
) {
	levels.set(scene, { "thingConfig": thingConfig, "tilesets": tilemapData.tilesets });
	scene.cache.tilemap.add(levelName, {
		"format": Phaser.Tilemaps.Formats.TILED_JSON,
		"data": tilemapData
	});

	for (const { name, image } of tilemapData.tilesets) {
		scene.load.image(name, image);
	}

	function make() {
		const map = scene.make.tilemap({ "key": levelName });

		for (const { name } of tilemapData.tilesets) {
			map.addTilesetImage(name, name);
		}

		for (const layer of tilemapData.layers) {
			if (layer.type === "tilelayer") {
				map.createLayer(layer.name, map.tilesets).setName(layer.name).setCollisionByProperty({ "blocks": true });

				continue;
			}

			if (layer instanceof Pieces) {
				showPieces(scene, map, layer);

				continue;
			}

			for (const { id, texture } of layer.named) {
				for (const thing of map.createFromObjects(layer.name, { "id": id, "key": texture }) as any[]) {
					given(thing, { "thingConfig": thingConfig });
				}
			}

			for (const { name, "text": { bold, pixelsize, text }, x, y } of layer.texts) {
				given(scene.add.text(x, y, text, {
					"fontSize": `${String(pixelsize)}px`,
					"fontStyle": bold
						? "bold"
						: ""
				}).setName(name), { "thingConfig": thingConfig });
			}
		}
	}

	// (a scene that starts again has its pictures already, and Phaser says nothing of loading none)
	if (scene.load.list.size === 0) {
		make();
	} else {
		scene.load.once("complete", make);
	}
}
