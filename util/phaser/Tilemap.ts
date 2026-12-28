import { addComponent, addEntity } from "bitecs";
import Phaser from "phaser";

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

	addObject(gid: number, x: number, y: number) {
		this.objects.push({
			"gid": gid,
			"height": this.#tilemap.tileheight,
			// TODO: This assumes one tile per tileset.
			"id": (this.objects as any[]).length + 1,
			"name": this.#tilemap.tilesets.find((ts) => ts.firstgid === gid)["name"],
			"rotation": 0,
			"type": "",
			"visible": true,
			"width": this.#tilemap.tilewidth,
			"x": x * this.#tilemap.tilewidth,
			"y": y * this.#tilemap.tileheight
		});
	}

	bitblt(dx: number, dy: number, source: (number | undefined)[][]) {
		eachCell(source, (gid, column, row) => {
			this.addObject(gid, dx + column, dy + row);
		});

		return this;
	}
}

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

	constructor(width: number, height: number, tileWidth = 32, tileHeight = 32) {
		this.width = width;
		this.height = height;
		this.tilewidth = tileWidth;
		this.tileheight = tileHeight;
	}

	addTileset(name: string, imagePath: string, tileProperties: object[] = []) {
		this.tilesets.push({
			"columns": 1,
			// TODO: This assumes one tile per tileset.
			"firstgid": this.tilesets.length + 1,
			"image": imagePath,
			"imageheight": this.tileheight,
			"imagewidth": this.tilewidth,
			"margin": 0,
			"name": name,
			"spacing": 0,
			"tilecount": 1,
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

	addObjectLayer(name: string) {
		this.layers.push(new ObjectLayer(name, this));
		this.nextlayerid += 1;

		return this.layers.at(-1) as ObjectLayer;
	}
}

// What an object layer's names spawn, and what sets each one's data as it does.
export type EntityConfig = Record<string, {
	"components"?: any[];
	"depth"?: number;
	"onSpawn"?: (eid: number, tx: number, ty: number) => void;
}>;

export function load(
	scene: Phaser.Scene,
	levelName: string,
	tilemapData: Tilemap,
	entityConfig: EntityConfig
) {
	scene.cache.tilemap.add(levelName, {
		"format": Phaser.Tilemaps.Formats.TILED_JSON,
		"data": tilemapData
	});

	for (const { name, image } of tilemapData.tilesets) {
		scene.load.image(name, image);
	}

	scene.load.once("complete", function() {
		const { world } = scene;

		const map = scene.make.tilemap({ "key": levelName });

		for (const { name, tilewidth, tileheight, margin, spacing } of tilemapData.tilesets) {
			map.addTilesetImage(
				name,
				name,
				tilewidth,
				tileheight,
				margin,
				spacing
			);
		}

		for (const layerData of tilemapData.layers) {
			if (layerData.type !== "tilelayer") {
				continue;
			}

			map.createLayer(layerData.name, map.tilesets);
		}

		world.sprites = new Map<number, Phaser.GameObjects.Sprite>();
		world.tileConfig = {
			"tileWidth": tilemapData.tilewidth,
			"tileHeight": tilemapData.tileheight,
			"mapWidth": tilemapData.width * tilemapData.tilewidth,
			"mapHeight": tilemapData.height * tilemapData.tileheight
		};

		// Every layer but the background paints floor, and where there's none is a wall.
		const floor = new Set<string>();

		for (const layerData of tilemapData.layers) {
			if (layerData.type !== "tilelayer" || layerData.name === "background") {
				continue;
			}

			for (let i = 0; i < layerData.data.length; i++) {
				if (layerData.data[i] !== 0) {
					floor.add(`${i % layerData.width},${Math.floor(i / layerData.width)}`);
				}
			}
		}

		world.walls = new Set<string>();
		for (let ty = 0; ty < tilemapData.height; ty++) {
			for (let tx = 0; tx < tilemapData.width; tx++) {
				if (!floor.has(`${tx},${ty}`)) {
					world.walls.add(`${tx},${ty}`);
				}
			}
		}

		for (const layerData of tilemapData.layers) {
			if (layerData.type !== "objectgroup") {
				continue;
			}

			for (const obj of layerData.objects as any[]) {
				const config = entityConfig[obj.name];

				if (config === undefined) {
					continue;
				}

				const tx = Math.round(obj.x / tilemapData.tilewidth);
				const ty = Math.round(obj.y / tilemapData.tileheight);

				const eid = addEntity(world);

				const sprite = scene.add.sprite(
					tx * tilemapData.tilewidth + tilemapData.tilewidth / 2,
					ty * tilemapData.tileheight + tilemapData.tileheight / 2,
					obj.name
				);

				if (config.depth !== undefined) {
					sprite.setDepth(config.depth);
				}

				world.sprites.set(eid, sprite);

				for (const component of config.components ?? []) {
					addComponent(world, eid, component);
				}

				config.onSpawn?.(eid, tx, ty);
			}
		}
	});
}
