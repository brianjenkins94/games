import Phaser from "phaser";
import { kinds, Playing, scenes } from "../../util/match/scenes";
import { FP, SPEEDS, TICK } from "../../util/match/simulation";
import { createScene } from "../../util/phaser/scene";
import { control, showControls } from "./controls";
import { teams } from "./game";
import { field } from "./levels/field";

// (as long as this at most is made up at once, for a page that was hidden)
const AT_MOST = 250;

// How war2 draws the scenes' kinds.
const DRAWN = {
	"walker": "footman",
	"rider": "knight",
	"wagon": "knight"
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
let things = [];

function showStatus() {
	const faults = [...playing.faults].map(function([key, fault]) {
		const [side, unit] = key.split(" ").map(Number);

		return `${teams[side]} ${String(unit + 1)}: ${fault}`;
	});

	status.textContent = [`Tick ${String(playing.tick)} of ${String(chosen.ticks)}`, ...faults].join(", ");
	showControls(played, true);
}

function preload(scene) {
	for (const { image, name } of field.tilesets) {
		scene.load.image(name, image);
	}
}

function create(scene) {
	const { across, down } = playing.ground;

	scene.scale.setGameSize(across * wide, down * wide);

	for (const [row, tiles] of chosen.map.entries()) {
		for (const [column, tile] of [...tiles].entries()) {
			scene.add.image((column + 0.5) * wide, (row + 0.5) * wide, tile === "#"
				? "trees"
				: "grass");
		}
	}

	things = playing.units.map((units, side) => units.map(({ kind }) => scene.add.image(0, 0, `${teams[side]} ${DRAWN[kind]}`).setScale(2 * kinds[kind].shape.w / FP / wide)));
	pen = scene.add.graphics();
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

	for (const [side, units] of playing.units.entries()) {
		for (const [unit, { body, kind }] of units.entries()) {
			const before = playing.before[side][unit];
			// (a tick behind, on the way from the last to this one)
			const part = played.paused || playing.over
				? 1
				: since / TICK;
			const [x, y] = (["x", "y"] as const).map((axis) => (before[axis] + (body[axis] - before[axis]) * part) / FP);

			things[side][unit].setPosition(x, y);

			const { d, h, w } = kinds[kind].shape;
			const [across, down] = [d - h, d - w];

			pen.lineStyle(playing.faults.has(`${String(side)} ${String(unit)}`)
				? 5
				: 2, 0xFFFFFF);
			pen.strokePoints([
				[across, -h],
				[w, -down],
				[w, down],
				[across, h],
				[-across, h],
				[-w, down],
				[-w, -down],
				[-across, -h]
			].map(([right, below]) => ({ "x": x + right / FP, "y": y + below / FP })), true);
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
