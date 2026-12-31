import type { Unit } from "../../util/match/units";
import Phaser from "phaser";
import { isThere } from "../../util/match/history";
import { kinds, Playing, scenes } from "../../util/match/scenes";
import { outlineOf } from "../../util/match/shape";
import { FP, SPEEDS, TICK } from "../../util/match/simulation";
import { createScene } from "../../util/phaser/scene";
import { control, showControls } from "./controls";
import { make, teams } from "./game";
import { field } from "./levels/field";
import { fall, hideMissiles, loadLooks, paintLooks, showFallen, showMissile, showUnit } from "./looks";

// (as long as this at most is made up at once, for a page that was hidden)
const AT_MOST = 250;

// How war2 draws the scenes' kinds.
const DRAWN = {
	"walker": "footman",
	"rider": "knight",
	"wagon": "knight",
	"fighter": "footman",
	"shooter": "archer",
	"worker": "peasant",
	"hut": "farm"
};

const here = new URL(location.href);
const status = document.querySelector<HTMLElement>("#status");
const choice = document.querySelector<HTMLSelectElement>("#scene");
const chosen = scenes.find(({ name }) => name === here.searchParams.get("scene")) ?? scenes[0];
const playing = new Playing(chosen);
const { "tile": wide } = playing.ground;

const played = {
	"paused": false,
	"speed": SPEEDS.find((speed) => String(speed) === here.searchParams.get("speed")) ?? 1,
	"pause": (paused: boolean) => { played.paused = paused; },
	"setSpeed": function(speed: number) {
		played.speed = speed;
		here.searchParams.set("speed", String(speed));
		history.replaceState(null, "", here);
	},
	"step": function() {
		played.paused = true;
		playing.step();
	}
};

let since = 0;
let pen;
// Each side's by its number, and who it's of.
const things = teams.map((): { "who": string; "thing": any }[] => []);

function thingOf(scene, side: number, number: number, { hurt, life }: Unit) {
	const { at, kind } = life;
	const who = isThere(life)
		? `${kind} ${String(at)}`
		: "nobody";
	const before = things[side][number];

	if (before?.who !== who) {
		if (life.gone !== undefined && hurt > 0 && before?.thing !== undefined) {
			fall(scene, before.thing, playing.tick);
		}

		before?.thing?.destroy();
		things[side][number] = {
			"who": who,
			"thing": isThere(life)
				? make(scene, teams[side], DRAWN[kind] ?? kind)
				: undefined
		};
	}

	return things[side][number].thing;
}

function showStatus() {
	const faults = [...playing.faults].map(function([key, fault]) {
		const [side, unit] = key.split(" ").map(Number);

		return `${teams[side]} ${String(unit + 1)}: ${fault}`;
	});

	status.textContent = [`Tick ${String(playing.tick)} of ${String(chosen.ticks)}`, ...faults].join(", ");
	showControls(played, true);
}

function preload(scene) {
	for (const { image, name } of field.tilemap.tilesets) {
		scene.load.image(name, image);
	}

	loadLooks(scene);
}

function create(scene) {
	const { across, down } = playing.ground;

	scene.scale.setGameSize(across * wide, down * wide);

	for (const [row, tiles] of chosen.map.entries()) {
		for (const [column, tile] of [...tiles].entries()) {
			scene.add.image((column + 0.5) * wide, (row + 0.5) * wide, tile === "#"
				? "trees"
				: "grass").setDepth(-1);
		}
	}

	paintLooks(scene);
	pen = scene.add.graphics().setDepth(1);
	control(played);
	setInterval(showStatus, 100);
}

function update(scene, time: number, delta: number) {
	if (!played.paused && !playing.over) {
		since += Math.min(delta, AT_MOST) * played.speed;

		while (since >= TICK && !playing.over) {
			since -= TICK;
			playing.step();
		}
	}

	pen.clear();
	hideMissiles(scene);

	// (a tick behind, on the way from the last to this one)
	const part = played.paused || playing.over
		? 1
		: since / TICK;
	const ticks = playing.tick - 1 + part;

	showFallen(scene, ticks);

	for (const [side, units] of playing.units.entries()) {
		for (const [unit, each] of units.entries()) {
			const { body, "life": { kind } } = each;
			const thing = thingOf(scene, side, unit, each);

			if (thing === undefined) {
				continue;
			}

			// (one that's just been made is where it is)
			const before = playing.before[side][unit] ?? body;
			const [x, y] = (["x", "y"] as const).map((axis) => (before[axis] + (body[axis] - before[axis]) * part) / FP);

			thing.setPosition(x, y).setAlpha(0.35 + 0.65 * Math.floor(playing.progressOf(side, unit)?.part ?? 1));

			if (kinds[kind].size === undefined) {
				const swing = each.fight?.swing;
				const struck = swing === undefined
					? undefined
					: ticks - swing.at;

				showUnit(thing.setData("faces", each.faces), scene.time.now, struck, 2 * kinds[kind].shape.w / FP / wide);

				if (swing !== undefined) {
					showMissile(scene, thing, { "ticks": struck, "to": { "x": swing.to.x / FP, "y": swing.to.y / FP } });
				}
			}

			pen.lineStyle(playing.faults.has(`${String(side)} ${String(unit)}`)
				? 5
				: 2, 0xFFFFFF);
			pen.strokePoints(outlineOf(kinds[kind].shape, { "x": x, "y": y }), true);
		}
	}
}

choice.append(...scenes.map(({ name }) => new Option(name)));
choice.value = chosen.name;
choice.addEventListener("change", function() {
	here.searchParams.set("scene", choice.value);
	location.assign(here);
});

// eslint-disable-next-line no-new -- a Phaser game starts as it's made
new Phaser.Game({
	"type": Phaser.AUTO,
	"parent": "game-container",
	"physics": { "default": "arcade" },
	"fps": { "smoothStep": false },
	"pixelArt": true,
	"scale": {
		"mode": Phaser.Scale.FIT,
		"autoCenter": Phaser.Scale.CENTER_BOTH
	},
	"scene": createScene({
		"name": "scenes",
		"preload": preload,
		"create": create,
		"update": update
	})
});
