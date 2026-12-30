import { isEntry } from "@brianjenkins94/util/env";
import { keepMoving, marksOf, progressOf } from "../../util/match";
import { Ground } from "../../util/match/ground";
import { showFog } from "../../util/phaser/fog";
import { load } from "../../util/phaser/Tilemap";
import { buildings, field } from "./levels/field";
import { darknessAt, dragged, followPointer, isBuilding, kinds, lookAtUnits, moveView, pressKey, siteUnderPointer, stopUnits } from "./rules";

export const name = "war2";

export const teams = ["blue", "red"];

// What a player's units are held to by the others'.
export const limits = {
	"ground": new Ground(field, (column, row) => field.blocks(column, row)),
	"kinds": kinds
};

const VIEW = { "width": 1280, "height": 704 };

const [FREE, TAKEN, MARKED] = [0x63D471, 0xE0604F, 0xF7F3E8];

const pens = new WeakMap<object>();

// One that's built or trained, which goes where the match has it.
export function make(scene, team: string, kind: string) {
	return scene.add.image(0, 0, `${team} ${kind}`)
		.setName(team)
		.setData("kind", kind)
		// (whoever's behind a building is still over it, as nobody can be on its ground)
		.setDepth(kinds[kind].size === undefined
			? 0
			: -0.25);
}

function drawSite(scene, { kind, x, y }, colour: number) {
	const wide = kinds[kind].size * field.tilewidth;

	pens.get(scene).fillStyle(colour, 0.35).fillRect(x - wide / 2, y - wide / 2, wide, wide).lineStyle(4, colour).strokeRect(x - wide / 2, y - wide / 2, wide, wide);
}

function drawPart(scene, { x, y }, wide: number, part: number) {
	pens.get(scene).fillStyle(0x1F2A24).fillRect(x - wide / 2, y, wide, 10).fillStyle(FREE).fillRect(x - wide / 2 + 2, y + 2, (wide - 4) * part, 6);
}

function drawBuildings(scene) {
	for (const building of teams.flatMap((team) => scene.query(team)).filter(isBuilding)) {
		const { made, part, queue = [] } = progressOf(building) ?? { "part": 1 };
		const { height, width, x, y } = building;

		building.setAlpha(part < 1
			? 0.35 + 0.35 * part
			: 1);

		if (part < 1) {
			drawPart(scene, { "x": x, "y": y + height / 2 - 24 }, width / 2, part);
		} else if (queue.length > 0) {
			drawPart(scene, { "x": x, "y": y + height / 2 - 24 }, width / 2, made);
		}
	}

	for (const mark of marksOf(scene)) {
		drawSite(scene, mark, MARKED);
	}

	const site = siteUnderPointer(scene);

	if (site !== undefined) {
		drawSite(scene, site, site.isFree
			? FREE
			: TAKEN);
	}
}

function drawChosen(scene) {
	const pen = pens.get(scene);
	const pointer = scene.input.activePointer;

	pen.lineStyle(4, 0xFFFFFF);

	for (const unit of teams.flatMap((team) => scene.query(team)).filter((each) => each.getData("chosen"))) {
		if (isBuilding(unit)) {
			const { rally } = progressOf(unit) ?? {};

			pen.strokeRect(unit.x - unit.width / 2 + 8, unit.y - unit.height / 2 + 8, unit.width - 16, unit.height - 16);

			if (rally !== undefined) {
				pen.lineBetween(unit.x, unit.y, rally.x, rally.y).strokeCircle(rally.x, rally.y, 12);
			}
		} else {
			pen.strokeEllipse(unit.x, unit.y + 20, 48, 20);
		}
	}

	if (pointer.primaryDown && siteUnderPointer(scene) === undefined) {
		pen.strokeRectShape(dragged(scene, pointer));
	}
}

const systems = [
	moveView,
	keepMoving,
	(scene) => { pens.get(scene).clear(); },
	drawBuildings,
	drawChosen
];

export function preload(scene) {
	load(scene, "field", field);

	for (const [name, image] of Object.entries(buildings)) {
		scene.load.image(name, image);
	}
}

export function create(scene) {
	scene.scale.setGameSize(VIEW.width, VIEW.height);
	scene.cameras.main.setBounds(0, 0, field.width * field.tilewidth, field.height * field.tileheight);
	scene.events.on("joined", () => { lookAtUnits(scene); });
	showFog(scene, field, (column, row) => darknessAt(scene, column, row));
	// (over whoever's made later)
	pens.set(scene, scene.add.graphics().setDepth(1));
	scene.input.mouse.disableContextMenu();
	scene.input.on("pointerup", (pointer) => { followPointer(scene, pointer); });
	scene.input.keyboard.on("keydown-S", () => { stopUnits(scene); });
	scene.input.keyboard.on("keydown", ({ key }) => { pressKey(scene, key); });
}

export function update(scene, time, delta) {
	for (const system of systems) {
		system(scene, delta);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { setTimeout } = await import("node:timers/promises");
	const { createHub, pipe } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const { Match } = await import("../../util/match");
	const { FP } = await import("../../util/match/simulation");
	const { play } = await import("../../util/phaser/headless");
	const { moveTo } = await import("../../util/phaser/things");

	const FASTER = 8;
	const pages = new Map<string, string>();
	const crossed: string[] = [];

	// an instance of the game, whose links to the others are WebRTC's in a browser
	async function opened(player: string) {
		const { scene } = await play({ "name": name, "preload": preload, "create": create });
		const hub = createHub({ "id": player });
		const match = new Match(scene, {
			"hub": hub,
			"keep": {
				"read": () => pages.get(player) ?? null,
				"write": (text) => { pages.set(player, text); }
			},
			"limits": limits,
			"make": make,
			"name": name,
			"player": player,
			"teams": teams
		});
		const links = new Set<{ "close": () => void }>();
		const beats = setInterval(() => { match.beat(); }, 5);

		return {
			"hub": hub,
			"match": match,
			"scene": scene,
			"linkTo": function(host) {
				const ends = pipe();

				for (const end of ends) {
					const { send } = end;

					end.send = function(message) {
						crossed.push(JSON.stringify(message));
						send(message);
					};
				}

				match.link(ends[0]);
				host.match.link(ends[1]);
				host.links.add(ends[1]);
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

	const places = ({ scene }, team: string) => scene.query(team).map(({ x, y }) => [
		Math.round(x),
		Math.round(y)
	]);
	const tap = ({ scene }, [x, y]: number[], button = 0) => {
		followPointer(scene, {
			"button": button,
			"wasTouch": button === 0,
			"downX": x,
			"downY": y,
			"x": x,
			"y": y
		});
	};

	const told = ([x, y]: number[]) => crossed.some((message) => message.includes(`"x":${String(x * FP)},"y":${String(y * FP)}`));
	const there = async (instance, team: string, [x, y]: number[]) => until(`${team} to be at ${String(x)}, ${String(y)}`, () => places(instance, team).some((place) => place[0] === x && place[1] === y));

	let first = await opened("first");

	first.match.takeTurn();
	await until("the first to have a team", () => first.match.team === "blue");
	first.match.setSpeed(FASTER);

	const second = await opened("second");

	second.linkTo(first);
	await until("the second to have the other", () => second.match.team === "red");
	assert.equal(second.match.speed, FASTER);
	assert.throws(() => { second.match.setSpeed(1); });

	// a third is turned away, and sees nothing
	const third = await opened("third");

	third.linkTo(first);
	await until("the third to be told", () => third.match.full);
	assert.equal(third.match.team, undefined);
	assert.deepEqual(teams.map((team) => places(third, team)), [[], []]);
	third.close();

	// what makes no sense is let by
	for (const message of [
		undefined,
		null,
		42,
		"x",
		{},
		{ "from": "second", "to": "first" },
		{
			"from": "second",
			"to": "first",
			"message": { "seals": 1 }
		},
		{
			"from": "second",
			"to": "first",
			"message": { "look": "x" }
		}
	]) {
		for (const topic of [
			"here",
			"look",
			"sealed",
			"seats",
			"seen",
			"shown"
		]) {
			second.hub.publish(`app.${name}.${topic}`, message);
		}
	}

	const [scout] = places(first, "blue");
	const [post] = places(second, "red");
	const aside = [scout[0] + 16, scout[1] - 48];
	const near = [post[0] - 144, post[1] + 16];
	const behind = [scout[0] - 64, scout[1] + 17 * 64];

	// a unit goes somewhere out of sight: no rule of the other's finds it, and nothing that crosses says where it is
	tap(first, scout);
	tap(first, aside);
	await there(first, "blue", aside);
	await setTimeout(200);
	assert.equal(places(first, "blue").length, 4);
	assert.deepEqual([
		places(second, "blue"),
		places(first, "red")
	], [[], []]);
	assert.equal(told(aside) || told(scout), false);

	// it goes around the trees that are in its way, which the other is to believe
	const [from, to] = [aside, behind].map(([x, y]) => ({ "x": x * FP, "y": y * FP }));

	assert.equal(limits.ground.canGo(from, to), false);
	tap(first, behind);
	await there(first, "blue", behind);

	// it comes near the other's: both see it, where it is, and what it did before is told with it. At the host's speed
	const began = performance.now();

	tap(first, near);
	await there(first, "blue", near);
	await there(second, "blue", near);
	assert.ok(performance.now() - began < 1000 * Math.hypot(near[0] - behind[0], near[1] - behind[1]) / kinds.footman.speed / 2);
	assert.equal(places(second, "blue").length, 1);
	await until("the first to see the other's", () => places(first, "red").some((place) => place[0] === post[0] && place[1] === post[1]));
	assert.equal(told(aside), true);

	// sent to where the other's stands, it stands beside it
	const beside = [post[0], post[1] - 64];

	tap(first, post);
	await there(first, "blue", beside);
	await there(second, "blue", beside);
	tap(first, near);
	await there(first, "blue", near);
	await there(second, "blue", near);

	// paused, nothing moves but by the step, on both pages alike
	const halfway = [near[0] - 480, near[1]];

	first.match.pause();
	await until("the second to pause", () => second.match.paused);
	tap(first, halfway);
	await setTimeout(200);
	assert.equal(places(first, "blue").some(([x, y]) => x === near[0] && y === near[1]), true);
	first.match.step(15);
	await setTimeout(300);

	// (6 pixels a tick, once the turn that was already played is over, which is 5 of them at most)
	const stepped = near[0] - Math.min(...places(first, "blue").map(([x]) => (Math.abs(x - near[0]) < 128
		? x
		: Infinity)));

	assert.ok(stepped >= 54 && stepped <= 90, String(stepped));
	// (the other's page is at most a turn from it)
	assert.ok(places(second, "blue").some(([x]) => Math.abs(near[0] - x - stepped) <= 30), String(places(second, "blue")));
	first.match.pause(false);
	await there(first, "blue", halfway);
	tap(first, near);
	await there(second, "blue", near);

	// nobody orders the other's
	moveTo(second.scene.query("blue")[0], post[0], post[1]);

	// its page reloads while the other's plays on: its side is as it was, and the other's still believes it
	first.close();
	second.match.takeTurn();
	await until("the second to say who it's waiting for", () => second.match.waitingFor === "blue");
	first = await opened("first");
	first.linkTo(second);
	await there(first, "blue", near);
	await until("the second to go on", () => second.match.waitingFor === undefined);
	assert.deepEqual(second.match.gone, []);

	// a farm goes up where the other sees it, and is called off as it does, for both
	const site = [near[0] - 32, near[1] - 176];
	const farms = ({ scene }) => scene.query("blue").filter((thing) => thing.getData("kind") === "farm");
	const both = [first, second];

	second.match.pause();
	await until("the first to pause", () => first.match.paused);
	pressKey(first.scene, "f");
	tap(first, site);
	second.match.step(20);
	await until("both to see a farm", () => both.every((each) => farms(each).length === 1));
	await until("it to be going up", () => both.every((each) => progressOf(farms(each)[0]).part > 0));
	assert.ok(both.every((each) => progressOf(farms(each)[0]).part < 0.25));
	tap(first, site);
	pressKey(first.scene, "Escape");
	assert.equal(farms(first).length, 0);
	second.match.step(10);
	await until("the second to see it gone", () => farms(second).length === 0);
	second.match.pause(false);

	// a barracks trains one of the three it was told to, as the others are called off, and sends it where it was told to
	const [camp, rally] = [
		[scout[0] + 256, scout[1]],
		[scout[0] + 256, scout[1] + 256]
	];
	const barracks = () => first.scene.query("blue").find((thing) => thing.getData("kind") === "barracks");

	pressKey(first.scene, "b");
	tap(first, camp);
	await until("a barracks to be built", () => barracks() !== undefined && progressOf(barracks()).part === 1);
	tap(first, camp);

	for (const key of ["f", "k", "a", "Escape", "Escape"]) {
		pressKey(first.scene, key);
	}

	assert.deepEqual(progressOf(barracks()).queue, ["footman"]);
	tap(first, rally, 2);
	await there(first, "blue", rally);
	assert.deepEqual(progressOf(barracks()).queue, []);
	assert.equal(places(first, "blue").length, 6);

	// and it goes out of sight again
	tap(first, near);
	tap(first, scout);
	await until("the second to lose sight of it", () => places(second, "blue").length === 0);
	await there(first, "blue", scout);
	assert.equal(second.match.fault, undefined);

	// a footman that goes as fast as a knight is caught as soon as it's seen
	assert.equal(first.scene.query("blue")[0].getData("kind"), "footman");
	moveTo(first.scene.query("blue")[0], near[0], near[1], kinds.knight.speed);
	await until("the second to catch it", () => second.match.fault !== undefined);
	assert.match(second.match.fault, /blue's unit 1: it went at 160, and 120 is as fast as a footman goes/);
	assert.deepEqual(places(second, "blue"), []);
	assert.equal(first.match.fault, undefined);

	process.exit();
}
