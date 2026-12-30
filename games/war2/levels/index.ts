import type { Tilemap } from "../../../util/phaser/Tilemap";
import { field } from "./field";
import { plainsOfSnow } from "./plains";

export interface Level {
	"name": string;
	"season": "summer" | "winter";
	// Where each team begins, by the tile.
	"starts": [column: number, row: number][];
	"tilemap": Tilemap;
}

async function chosen(): Promise<Level> {
	// (there's no address in Node)
	return globalThis.location === undefined || new URL(location.href).searchParams.get("map") === field.name
		? field
		: await plainsOfSnow() ?? field;
}

export const level = await chosen();

// Whether it's the one that's drawn here.
export const isDrawn = level === field;
