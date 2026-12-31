import { isEntry } from "@brianjenkins94/util/env";
import { progressOf, swingOf, ticksOf } from "../../util/match";
import { facing, TICK } from "../../util/match/simulation";
import { level } from "./levels";
import { isBuilding, kinds } from "./rules";

// What's here stands in for Warcraft 2's own, which are at the same paths where it's published (vite.config.ts).
const unitsOf = (people: string, name: string) => new URL(`./assets/graphics/${people}/units/${name}.png`, import.meta.url).toString();
const buildingsOf = (people: string, name: string) => new URL(`./assets/graphics/tilesets/${level.season}/${people}/buildings/${name}.png`, import.meta.url).toString();

// Of the season's ground, the pictures it starts with.
export const EDGES = "edges";
const EDGES_SHEET = new URL(`./assets/graphics/tilesets/${level.season}/terrain/${level.season}.png`, import.meta.url).toString();

// The pictures on the panel, by where each is on the season's sheet of them.
export const ICON = { "width": 46, "height": 38 };
const ICONS_SHEET = new URL(`./assets/graphics/tilesets/${level.season}/icons.png`, import.meta.url).toString();
const ICONS = {
	"blue": {
		"peasant": 0,
		"footman": 2,
		"archer": 4,
		"knight": 8,
		"farm": 38,
		"hall": 40,
		"barracks": 42,
		"move": 83,
		"attack": 116,
		"build": 87,
		"cancel": 91,
		"stop": 164
	},
	"red": {
		"peasant": 1,
		"footman": 3,
		"archer": 5,
		"knight": 9,
		"farm": 39,
		"hall": 41,
		"barracks": 43,
		"move": 84,
		"attack": 119,
		"build": 87,
		"cancel": 91,
		"stop": 167
	}
};

// Which row of a sheet each tick of a walk is, five pictures a row: from away to toward, turning right.
const AWAY_TO_TOWARD = 5;

export const TOWARD = 4;
const WALK = [
	0,
	0,
	1,
	1,
	1,
	2,
	2,
	0,
	0,
	0,
	3,
	3,
	3,
	4,
	4,
	0
];
const RIDE = [0, 1, 1, 1, 2, 2, 3, 3, 3, 4, 4, 0];
const LUMBER = [0, 0, 1, 1, 2, 2, 0, 0, 3, 3, 4, 4, 0];

// Which row it is for how many ticks, one after another, as it strikes, and as it falls.
type Rows = [row: number, ticks: number][];

const STRIKE: Rows = [[5, 3], [6, 3], [7, 3], [8, 5]];
const SHOOT: Rows = [[5, 10], [6, 10]];
const HURL: Rows = [[5, 3], [6, 3], [7, 3], [8, 12]];
const CHOP: Rows = [[5, 3], [6, 3], [7, 3], [8, 5], [9, 3], [5, 8]];
const FALL: Rows = [[9, 3], [10, 3], [11, 100]];
const FALL_SOONER: Rows = [[7, 3], [8, 3], [9, 100]];
const FALL_LATER: Rows = [[10, 3], [11, 3], [12, 100]];
// (a rider's bones are on its own sheet)
const FALL_WHOLE: Rows = [[9, 3], [10, 3], [11, 100], [12, 200], [13, 200]];

function rowAt(rows: Rows, ticks: number): number | undefined {
	let left = ticks;

	return ticks < 0
		? undefined
		: rows.find(function([, each]) {
			left -= each;

			return left < 0;
		})?.[0];
}

// What's thrown goes so many pixels a tick. An axe turns over as it goes, a row at a time.
interface Missile { "sheet": string; "wide": number; "rows": number }

const MISSILE_SPEED = 16;
const ARROW: Missile = { "sheet": new URL("./assets/graphics/missiles/arrow.png", import.meta.url).toString(), "wide": 40, "rows": 1 };
const AXE: Missile = { "sheet": new URL("./assets/graphics/missiles/axe.png", import.meta.url).toString(), "wide": 32, "rows": 3 };

// What's left of whoever has fallen, first of each people's own and then the same for both, and of a building.
const CORPSES = new URL("./assets/graphics/neutral/units/corpses.png", import.meta.url).toString();
const BONES: Record<string, Rows> = {
	"blue": [[0, 200], [2, 200], [3, 200], [4, 200], [5, 200]],
	"red": [[1, 200], [2, 200], [3, 200], [4, 200], [5, 200]]
};
const RUBBLE = buildingsOf("neutral", "destroyed_site");
const RUINS: Rows = [[0, 200], [1, 200]];
const EXPLOSION = new URL("./assets/graphics/missiles/explosion.png", import.meta.url).toString();
const EXPLODES: Rows = Array.from({ "length": 16 }, (_, picture) => [picture, 2]);

interface Look { "sheet": string; "wide": number; "walk"?: number[]; "strikes"?: Rows; "falls"?: Rows; "missile"?: Missile }

const LOOKS: Record<string, Record<string, Look>> = {
	"blue": {
		"footman": { "sheet": unitsOf("human", "footman"), "wide": 72, "walk": WALK, "strikes": STRIKE, "falls": FALL },
		"archer": { "sheet": unitsOf("human", "elven_archer"), "wide": 72, "walk": WALK, "strikes": SHOOT, "falls": FALL_SOONER, "missile": ARROW },
		"knight": { "sheet": unitsOf("human", "knight"), "wide": 72, "walk": RIDE, "strikes": STRIKE, "falls": FALL_WHOLE },
		"peasant": { "sheet": unitsOf("human", "peasant"), "wide": 72, "walk": WALK, "strikes": CHOP, "falls": FALL_LATER },
		"farm": { "sheet": buildingsOf("human", "farm"), "wide": 64 },
		"barracks": { "sheet": buildingsOf("human", "barracks"), "wide": 96 },
		"hall": { "sheet": buildingsOf("human", "town_hall"), "wide": 128 }
	},
	"red": {
		"footman": { "sheet": unitsOf("orc", "grunt"), "wide": 72, "walk": WALK, "strikes": STRIKE, "falls": FALL },
		"archer": { "sheet": unitsOf("orc", "troll_axethrower"), "wide": 72, "walk": WALK, "strikes": HURL, "falls": FALL, "missile": AXE },
		"knight": { "sheet": unitsOf("orc", "ogre"), "wide": 72, "walk": LUMBER, "strikes": STRIKE, "falls": FALL_WHOLE },
		"peasant": { "sheet": unitsOf("orc", "peon"), "wide": 72, "walk": WALK, "strikes": CHOP, "falls": FALL_LATER },
		"farm": { "sheet": buildingsOf("orc", "pig_farm"), "wide": 64 },
		"barracks": { "sheet": buildingsOf("orc", "barracks"), "wide": 96 },
		"hall": { "sheet": buildingsOf("orc", "great_hall"), "wide": 128 }
	}
};

const SITE: Look = {
	"sheet": level.season === "summer"
		? new URL("./assets/graphics/neutral/buildings/land_construction_site.png", import.meta.url).toString()
		: buildingsOf("neutral", "land_construction_site"),
	"wide": 64
};

// Every sheet wears red, in four shades that nothing else in it is.
const RED = [
	[164, 0, 0],
	[124, 0, 0],
	[92, 4, 0],
	[68, 4, 0]
];
const COLOURS = {
	"red": RED,
	"blue": [
		[12, 72, 204],
		[4, 40, 160],
		[0, 20, 116],
		[0, 4, 76]
	]
};

// Every look a team has, by the name of its texture.
function looksOf(team: string): [name: string, look: Look][] {
	return [
		...Object.entries(LOOKS[team]),
		["site", SITE] as [string, Look]
	].map(([kind, look]) => [`${team} ${kind}`, look]);
}

export function loadLooks(scene) {
	for (const sheet of new Set(Object.keys(LOOKS).flatMap(looksOf).map(([, look]) => look.sheet))) {
		scene.load.image(sheet, sheet);
	}

	for (const [sheet, wide] of [
		[ARROW.sheet, ARROW.wide],
		[AXE.sheet, AXE.wide],
		[CORPSES, 72],
		[RUBBLE, 64],
		[EXPLOSION, 64]
	] as const) {
		scene.load.spritesheet(sheet, sheet, { "frameWidth": wide, "frameHeight": wide });
	}

	scene.load.image(ICONS_SHEET, ICONS_SHEET);
	scene.load.spritesheet(EDGES, EDGES_SHEET, {
		"frameWidth": 32,
		"frameHeight": 32,
		"endFrame": 15
	});
}

function paintedFor(team: string, image: HTMLImageElement): HTMLCanvasElement {
	const canvas = document.createElement("canvas");

	canvas.width = image.width;
	canvas.height = image.height;

	const pen = canvas.getContext("2d");

	pen.drawImage(image, 0, 0);

	const picture = pen.getImageData(0, 0, canvas.width, canvas.height);
	const { data } = picture;

	for (let at = 0; at < data.length; at += 4) {
		const shade = RED.findIndex((red) => red.every((part, index) => data[at + index] === part));

		if (shade !== -1) {
			data.set(COLOURS[team][shade], at);
		}
	}

	pen.putImageData(picture, 0, 0);

	return canvas;
}

export function paintLooks(scene) {
	for (const team of Object.keys(LOOKS)) {
		for (const [name, { sheet, wide }] of looksOf(team)) {
			scene.textures.addSpriteSheet(name, paintedFor(team, scene.textures.get(sheet).getSourceImage()), {
				"frameWidth": wide,
				"frameHeight": wide
			});
		}

		scene.textures.addSpriteSheet(`${team} icons`, paintedFor(team, scene.textures.get(ICONS_SHEET).getSourceImage()), {
			"frameWidth": ICON.width,
			"frameHeight": ICON.height
		});
	}
}

export function drawIcon(canvas: HTMLCanvasElement, scene, team: string, icon: string) {
	const { cutX, cutY, source } = scene.textures.getFrame(`${team} icons`, ICONS[team][icon]);

	canvas.getContext("2d").drawImage(source.image, cutX, cutY, ICON.width, ICON.height, 0, 0, ICON.width, ICON.height);
}

// (as far as it goes before it's said to have turned, and further than any goes in a frame, in pixels)
const [A_LITTLE, FAR] = [1, 64];
// How long after it last moved a unit still walks, in ms, as one that waits a moment for its turn does.
const STILL_AFTER = 100;

// (so it's under what's drawn over them all, at 1, on any map)
const LOWEST = 2 ** 20;

const goings = new WeakMap<object, { "x": number; "y": number; "way": number; "walked": number; "movedAt": number; "from": { "x": number; "y": number } }>();

function goingOf(unit, now: number) {
	const { x, y } = unit;

	if (!goings.has(unit)) {
		goings.set(unit, {
			"x": x,
			"y": y,
			"way": TOWARD,
			"walked": 0,
			"movedAt": -Infinity,
			"from": { "x": x, "y": y }
		});
	}

	const going = goings.get(unit);
	const moved = Math.hypot(x - going.x, y - going.y);
	const [dx, dy] = [x - going.from.x, y - going.from.y];

	if (moved > FAR) {
		going.from = { "x": x, "y": y };
	} else if (moved > 0) {
		going.walked += moved;
		going.movedAt = now;

		if (Math.hypot(dx, dy) >= A_LITTLE) {
			going.way = facing(dx, dy);
			going.from = { "x": x, "y": y };
		}
	}

	return Object.assign(going, { "x": x, "y": y });
}

// (which of the five ways a sheet has, and whether it's the other way round)
const pictured = (way: number) => (way > TOWARD
	? { "column": 8 - way, "isMirrored": true }
	: { "column": way, "isMirrored": false });

// (`by` how many times as big as it's drawn, and `struck` how many ticks ago it last began to strike)
export function showUnit(unit, now: number, struck = -1, by = 1) {
	const kind = unit.getData("kind");
	const { strikes, walk } = LOOKS[unit.name][kind];
	const going = goingOf(unit, now);
	const isStill = now - going.movedAt >= STILL_AFTER;

	// (as its side has it, since it may have turned where nobody saw)
	if (isStill) {
		going.way = unit.getData("faces") ?? going.way;
	}

	const { walked, way } = going;
	// (by how far it's gone, so it keeps step at any speed the match goes)
	const tick = Math.floor(walked / (kinds[kind].speed * TICK / 1000));
	const row = isStill
		? rowAt(strikes, struck) ?? 0
		: walk[tick % walk.length];
	const { column, isMirrored } = pictured(way);

	unit.setTexture(`${unit.name} ${kind}`, row * AWAY_TO_TOWARD + column).setFlipX(isMirrored).setScale(by).setDepth(unit.y / LOWEST);
}

// What each has in the air, by whoever threw it.
const missiles = new WeakMap<object, Map<any, any>>();

export function hideMissiles(scene) {
	const thrown = missiles.get(scene) ?? new Map();

	missiles.set(scene, thrown);

	for (const [unit, missile] of thrown) {
		missile.setVisible(false);

		if (!unit.active) {
			missile.destroy();
			thrown.delete(unit);
		}
	}
}

// (from when it's let go of until it's there)
export function showMissile(scene, unit, { ticks, to }: { "ticks": number; "to"?: { "x": number; "y": number } }) {
	const kind = unit.getData("kind");
	const { missile } = LOOKS[unit.name][kind];
	const flown = ticks - kinds[kind].attack.lands;

	if (missile === undefined || to === undefined || flown < 0) {
		return;
	}

	const [dx, dy] = [to.x - unit.x, to.y - unit.y];
	const part = flown * MISSILE_SPEED / Math.hypot(dx, dy);

	if (part < 1) {
		const thrown = missiles.get(scene);

		if (!thrown.has(unit)) {
			thrown.set(unit, scene.add.image(0, 0, missile.sheet));
		}

		const { column, isMirrored } = pictured(facing(dx, dy));

		thrown.get(unit).setFrame(Math.floor(flown) % missile.rows * AWAY_TO_TOWARD + column).setFlipX(isMirrored).setPosition(unit.x + dx * part, unit.y + dy * part).setDepth(0.4).setVisible(true);
	}
}

// Whoever has fallen, and what's left of them, each a picture of its own from then until it's gone.
interface Fallen { "picture": any; "since": number; "parts": { "sheet": string; "rows": Rows; "column": number }[] }

const fallen = new WeakMap<object, Fallen[]>();

export function fall(scene, thing, ticks: number) {
	const team = thing.name;
	const kind = thing.getData("kind");
	const add = (depth: number, parts: Fallen["parts"], isMirrored = false) => {
		const picture = scene.add.image(thing.x, thing.y, parts[0].sheet, 0).setDepth(depth).setFlipX(isMirrored);

		fallen.set(scene, [
			...fallen.get(scene) ?? [],
			{ "picture": picture, "since": ticks, "parts": parts }
		]);
	};

	if (isBuilding(thing)) {
		add(-0.5, [
			{ "sheet": RUBBLE, "rows": RUINS, "column": 0 }
		]);
		add(0.4, [
			{ "sheet": EXPLOSION, "rows": EXPLODES, "column": 0 }
		]);

		return;
	}

	const { falls } = LOOKS[team][kind];
	const { column, isMirrored } = pictured(goings.get(thing)?.way ?? TOWARD);

	// (under whoever's still standing)
	add(-0.125, [
		{ "sheet": `${team} ${kind}`, "rows": falls, "column": column },
		...falls === FALL_WHOLE
			? []
			: [
					{ "sheet": CORPSES, "rows": BONES[team], "column": column }
				]
	], isMirrored);
}

const lengthOf = (rows: Rows) => rows.reduce((sum, [, ticks]) => sum + ticks, 0);

export function showFallen(scene, ticks: number) {
	const left = (fallen.get(scene) ?? []).filter(function({ parts, picture, since }) {
		let at = ticks - since;

		for (const { column, rows, sheet } of parts) {
			// (one that's been there since before what's drawn was)
			const row = rowAt(rows, Math.max(0, at));

			if (row !== undefined) {
				picture.setTexture(sheet, sheet === EXPLOSION || sheet === RUBBLE
					? row
					: row * AWAY_TO_TOWARD + column);

				return true;
			}

			at -= lengthOf(rows);
		}

		picture.destroy();

		return false;
	});

	fallen.set(scene, left);
}

// A site is cleared, then built on, and is half of what it'll be from halfway.
function showBuilding(building, team: string) {
	const { part } = progressOf(building) ?? { "part": 1 };

	if (part < 0.5) {
		building.setTexture(`${team} site`, part < 0.25
			? 0
			: 1);
	} else {
		building.setTexture(`${team} ${building.getData("kind")}`, part < 1
			? 1
			: 0);
	}

	building.setAlpha(1);
}

export function showLooks(scene) {
	hideMissiles(scene);
	showFallen(scene, ticksOf(scene));

	for (const team of Object.keys(LOOKS)) {
		for (const thing of scene.query(team)) {
			if (isBuilding(thing)) {
				showBuilding(thing, team);
			} else {
				const swing = swingOf(thing);

				showUnit(thing, scene.time.now, swing?.ticks);

				if (swing !== undefined) {
					showMissile(scene, thing, swing);
				}
			}
		}
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const said = { "kind": "footman", "faces": undefined };
	const shown = { "picture": 0, "isMirrored": false };
	const unit = {
		"x": 1000,
		"y": 1000,
		"name": "blue",
		"getData": (what: string) => said[what],
		"setTexture": function(_: string, picture: number) {
			shown.picture = picture;

			return unit;
		},
		"setFlipX": function(isMirrored: boolean) {
			shown.isMirrored = isMirrored;

			return unit;
		},
		"setScale": () => unit,
		"setDepth": () => unit
	};
	let now = 0;

	// so many pixels each of so many frames
	function go(dx: number, dy: number, frames: number) {
		const rows: number[] = [];

		for (let frame = 0; frame < frames; frame += 1) {
			now += 16;
			unit.x += dx;
			unit.y += dy;
			showUnit(unit, now);
			rows.push(Math.floor(shown.picture / AWAY_TO_TOWARD));
		}

		return rows;
	}

	go(0, 0, 1);
	assert.deepEqual(shown, { "picture": TOWARD, "isMirrored": false });

	// it faces each of eight ways as it goes, three of them mirrored
	assert.deepEqual([
		[0, -3],
		[3, -3],
		[3, 0],
		[3, 3],
		[0, 3],
		[-3, 3],
		[-3, 0],
		[-3, -3]
	].map(function([dx, dy]) {
		go(dx, dy, 2);

		return [shown.picture % AWAY_TO_TOWARD, shown.isMirrored];
	}), [
		[0, false],
		[1, false],
		[2, false],
		[3, false],
		[4, false],
		[3, true],
		[2, true],
		[1, true]
	]);

	// it takes the same steps over the same ground at twice the speed, and stands once it's there
	goings.delete(unit);

	const steps = go(3, 0, 64);

	goings.delete(unit);

	const faster = go(6, 0, 32);

	assert.deepEqual(faster.slice(1), steps.filter((_, frame) => frame % 2 === 0).slice(1));
	assert.equal(new Set(steps).size, 5);
	assert.equal(go(0, 0, 10).at(-1), 0);

	// one that turned where it wasn't seen faces the way its side says
	said.faces = 6;
	go(0, 0, 1);
	assert.deepEqual(shown, { "picture": 2, "isMirrored": true });
}
