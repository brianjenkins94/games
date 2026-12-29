import { isEntry } from "@brianjenkins94/util/env";
import { keepMoving } from "../../util/match";
import { load } from "../../util/phaser/Tilemap";
import { field } from "./levels/field";
import { followPointer } from "./rules";

export const name = "rts";

export const teams = ["blue", "red"];

const pens = new WeakMap<object>();

function drawChosen(scene) {
	const pen = pens.get(scene);
	const pointer = scene.input.activePointer;

	pen.clear().lineStyle(4, 0xFFFFFF);

	for (const unit of teams.flatMap((team) => scene.query(team))) {
		if (unit.getData("chosen")) {
			pen.strokeEllipse(unit.x, unit.y + 20, 48, 20);
		}
	}

	if (pointer.isDown) {
		pen.strokeRect(pointer.downX, pointer.downY, pointer.x - pointer.downX, pointer.y - pointer.downY);
	}
}

const systems = [
	keepMoving,
	drawChosen
];

export function preload(scene) {
	load(scene, "field", field);
}

export function create(scene) {
	const [ground] = scene.query("ground");

	scene.scale.setGameSize(ground.width, ground.height);
	pens.set(scene, scene.add.graphics());
	scene.input.on("pointerup", (pointer) => { followPointer(scene, pointer); });
}

export function update(scene) {
	for (const system of systems) {
		system(scene);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, pipe } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const { Match } = await import("../../util/match");
	const { play } = await import("../../util/phaser/headless");

	// an instance of the game, whose links to the others are WebRTC's in a browser
	async function opened(player: string) {
		const { scene } = await play({ "name": name, "preload": preload, "create": create });
		const match = new Match(scene, createHub({ "id": player }), name, teams, player);
		const links = new Set<{ "close": () => void }>();
		const beats = setInterval(() => { match.beat(); }, 10);

		return {
			"match": match,
			"scene": scene,
			"linkTo": function(host) {
				const [here, there] = pipe();

				match.link(here);
				host.match.link(there);
				host.links.add(there);
			},
			"links": links,
			"close": function() {
				clearInterval(beats);

				for (const link of links) {
					link.close();
				}
			}
		};
	}

	const places = ({ scene }) => teams.map((team) => scene.query(team).map(({ x, y }) => [
		Math.round(x),
		Math.round(y)
	]));
	const tap = ({ scene }, x: number, y: number) => {
		followPointer(scene, {
			"downX": x,
			"downY": y,
			"x": x,
			"y": y
		});
	};

	const first = await opened("first");
	const [[blue], [red]] = places(first);

	first.match.takeTurn();
	await until("the first to have a team", () => first.match.team === "blue");

	const second = await opened("second");

	second.linkTo(first);

	await until("the second to have the other", () => second.match.team === "red");

	// each sends its own unit, and both see both go
	tap(first, blue[0], blue[1]);
	tap(first, blue[0], blue[1] - 60);
	tap(second, red[0], red[1]);
	tap(second, red[0], red[1] - 60);
	await until("both to have moved, in both", () => [first, second].every(function(instance) {
		const [[ours], [theirs]] = places(instance);

		return ours[1] === blue[1] - 60 && theirs[1] === red[1] - 60;
	}));
	assert.deepEqual(places(first), places(second));

	// nobody orders the other's
	tap(second, blue[0], blue[1] - 60);
	tap(second, blue[0], blue[1] + 200);
	assert.deepEqual(places(first)[0][0], [blue[0], blue[1] - 60]);

	// the one that hosts goes while a unit is on its way: the other hosts, and it gets there
	tap(second, red[0], red[1] - 60);
	tap(second, red[0], red[1]);
	await until("it to have set out", () => places(second)[1][0][1] > red[1] - 60);
	first.close();
	second.match.takeTurn();
	await until("it to be there", () => places(second)[1][0][1] === red[1]);

	// and one that comes back finds the match as it is, not as it starts
	const third = await opened("third");

	third.linkTo(second);

	await until("it to be shown as it is", () => places(third)[0][0][1] === blue[1] - 60);

	process.exit();
}
