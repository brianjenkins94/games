import { isEntry } from "@brianjenkins94/util/env";
import { keepMoving, marksOf, progressOf } from "../../util/match";
import { Ground } from "../../util/match/ground";
import { showFog } from "../../util/phaser/fog";
import { load } from "../../util/phaser/Tilemap";
import { followPointer, isAiming, pressKey, siteUnderPointer } from "./card";
import { isDrawn, level } from "./levels";
import { EDGES, loadLooks, paintLooks, showLooks, TOWARD } from "./looks";
import { drawPathing, togglePathing } from "./pathing";
import { darknessAt, dragged, isBuilding, kinds, LEFT, lookAtUnits, moveView, roomOf, thingsAtStart } from "./rules";

const { tilemap } = level;

// (each map's matches are its own)
export const name = isDrawn
	? "war2"
	: `war2 on ${level.name}`;

export const teams = ["blue", "red"];

// What a player's units are held to by the others'.
export const limits = {
	"ground": new Ground(tilemap, (column, row) => tilemap.blocks(column, row)),
	"kinds": kinds
};

const [FREE, TAKEN, MARKED, CHOSEN] = [0x63D471, 0xE0604F, 0xF7F3E8, 0x00FF00];

// (a line a pixel wide isn't drawn at all where it falls between two)
const THIN = 1.5;

const pens = new WeakMap<object>();

// One that's built or trained, which goes where the match has it.
export function make(scene, team: string, kind: string) {
	return scene.add.image(0, 0, `${team} ${kind}`, kinds[kind].size === undefined
		? TOWARD
		: undefined)
		.setName(team)
		.setData("kind", kind)
		// (whoever's behind a building is still over it, as nobody can be on its ground)
		.setDepth(kinds[kind].size === undefined
			? 0
			: -0.25);
}

function drawSite(scene, { kind, x, y }, colour: number) {
	const wide = kinds[kind].size * tilemap.tilewidth;

	pens.get(scene).fillStyle(colour, 0.35).fillRect(x - wide / 2, y - wide / 2, wide, wide).lineStyle(2, colour).strokeRect(x - wide / 2, y - wide / 2, wide, wide);
}

function drawPart(scene, { x, y }, wide: number, part: number) {
	pens.get(scene).fillStyle(0x1F2A24).fillRect(x - wide / 2, y, wide, 5).fillStyle(FREE).fillRect(x - wide / 2 + 1, y + 1, (wide - 2) * part, 3);
}

function drawBuildings(scene) {
	for (const building of teams.flatMap((team) => scene.query(team)).filter(isBuilding)) {
		const { made, part, queue = [] } = progressOf(building) ?? { "part": 1 };
		const { bottom, width } = roomOf(building);
		const at = { "x": building.x, "y": bottom - 12 };

		if (part < 1) {
			drawPart(scene, at, width / 2, part);
		} else if (queue.length > 0) {
			drawPart(scene, at, width / 2, made);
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

const isFromField = (scene, pointer) => pointer.downElement === scene.game.canvas;

function drawChosen(scene) {
	const pen = pens.get(scene);
	const pointer = scene.input.activePointer;

	for (const unit of teams.flatMap((team) => scene.query(team)).filter((each) => each.getData("chosen"))) {
		const { rally } = progressOf(unit) ?? {};

		pen.lineStyle(THIN, CHOSEN).strokeRectShape(roomOf(unit));

		if (rally !== undefined) {
			pen.lineBetween(unit.x, unit.y, rally.x, rally.y).strokeCircle(rally.x, rally.y, 6);
		}
	}

	if (pointer.primaryDown && isFromField(scene, pointer) && !isAiming(scene)) {
		pen.lineStyle(THIN, CHOSEN).strokeRectShape(dragged(scene, pointer));
	}
}

const systems = [
	moveView,
	keepMoving,
	(scene) => { pens.get(scene).clear(); },
	drawBuildings,
	showLooks,
	drawChosen,
	(scene) => { drawPathing(scene, teams.flatMap((team) => scene.query(team)), pens.get(scene)); }
];

export function preload(scene) {
	load(scene, level.name, tilemap);
	loadLooks(scene);
}

export function create(scene) {
	scene.cameras.main.setBounds(0, 0, tilemap.width * tilemap.tilewidth, tilemap.height * tilemap.tileheight);
	paintLooks(scene);

	for (const [index, team] of teams.entries()) {
		for (const { kind, x, y } of thingsAtStart(level, level.starts[index])) {
			make(scene, team, kind).setPosition(x, y);
		}
	}

	scene.events.on("joined", () => { lookAtUnits(scene); });
	showFog(scene, tilemap, (column, row) => darknessAt(scene, column, row), EDGES);
	// (over whoever's made later)
	pens.set(scene, scene.add.graphics().setDepth(1));
	scene.input.mouse.disableContextMenu();
	// (a drag from the panel can be let go over the field, and one from the field over the panel)
	scene.input.on("pointerup", function(pointer) {
		if (isFromField(scene, pointer)) {
			followPointer(scene, pointer);
		}
	});
	scene.input.on("pointerupoutside", function(pointer) {
		if (isFromField(scene, pointer) && pointer.button === LEFT && !isAiming(scene)) {
			followPointer(scene, pointer);
		}
	});
	// (by where it is, as it's another character on other keyboards)
	scene.input.keyboard.on("keydown", ({ code, repeat }) => {
		if (code === "Backquote" && !repeat) {
			togglePathing(scene);
		}
	});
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
	const { Referee } = await import("../../util/match/referee");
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
		const closes = new Set<() => void>();
		const match = new Match(scene, {
			"hub": hub,
			"keep": {
				"read": async () => (pages.has(player)
					? JSON.parse(pages.get(player))
					: undefined),
				"write": async (kept) => { pages.set(player, JSON.stringify(kept)); }
			},
			"limits": limits,
			"make": make,
			"name": name,
			"player": player,
			"startReferee": function(options) {
				const referee = new Referee(options);
				const beats = setInterval(() => { referee.beat(); }, 5);

				closes.add(() => { clearInterval(beats); });

				return {
					"isHere": true,
					"connect": (transport, isHost) => referee.connect(transport, isHost)
				};
			},
			"teams": teams
		});
		const beats = setInterval(() => { match.beat(); }, 5);

		await match.remember();

		return {
			"match": match,
			"scene": scene,
			"linkTo": function(host) {
				const ends = pipe();

				for (const end of ends) {
					const { send } = end;

					end.send = function(message) {
						crossed.push(JSON.stringify(message) ?? "");
						send(message);
					};
				}

				closes.add(match.reachThrough(ends[0]));
				closes.add(host.match.bring(ends[1]));

				return ends[0];
			},
			"close": function() {
				match.save();
				clearInterval(beats);

				for (const close of closes) {
					close();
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

	const link = second.linkTo(first);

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
		{ "here": null },
		{
			"here": { "player": 1 }
		},
		{ "orders": null },
		{
			"orders": { "id": first.match["player"].state.id, "turn": 1, "orders": 1 }
		},
		{
			"side": { "id": first.match["player"].state.id, "turn": 0 }
		},
		// (and only the host sets the speed)
		{
			"set": { "speed": 1 }
		}
	]) {
		link.send(message);
	}

	const [scout] = places(first, "blue");
	const [post] = places(second, "red");
	const aside = [scout[0] + 8, scout[1] - 24];
	const near = [post[0] - 136, post[1] + 8];
	const behind = [scout[0] - 64, scout[1] + 10 * 32];

	// a unit goes somewhere out of sight: no rule of the other's finds it, and nothing that crosses says where it is
	tap(first, scout);
	tap(first, aside);
	await there(first, "blue", aside);
	await setTimeout(200);
	assert.equal(places(first, "blue").length, 7);
	assert.deepEqual([
		places(second, "blue"),
		places(first, "red")
	], [[], []]);
	assert.equal(told(aside) || told(scout), false);

	// it goes around the trees that are in its way
	const [from, to] = [aside, behind].map(([x, y]) => ({ "x": x * FP, "y": y * FP }));

	assert.equal(limits.ground.canGo(from, to), false);
	tap(first, behind);
	await there(first, "blue", behind);

	// one of the other's goes down and back up, so it stands facing away, which nobody sees yet
	const below = [post[0], post[1] + 96];

	tap(second, post);
	tap(second, below);
	await there(second, "red", below);
	tap(second, post);
	await there(second, "red", post);

	// it comes near the other's: both see it, and where it is, and nothing says where it was before. At the host's speed
	const began = performance.now();

	tap(first, near);
	await there(first, "blue", near);
	await there(second, "blue", near);
	assert.ok(performance.now() - began < 1000 * Math.hypot(near[0] - behind[0], near[1] - behind[1]) / kinds.footman.speed / 2);
	assert.equal(places(second, "blue").length, 1);
	await until("the first to see the other's", () => places(first, "red").some((place) => place[0] === post[0] && place[1] === post[1]));
	assert.equal(first.scene.query("red").find(({ x, y }) => x === post[0] && y === post[1]).getData("faces"), 0);
	assert.equal(told(near), true);
	assert.equal(told(aside) || told(scout), false);
	assert.equal(second.match.speed, FASTER);

	// sent to where the other's stands, it stands beside it
	const beside = [post[0], post[1] - 32];

	tap(first, post);
	await there(first, "blue", beside);
	await there(second, "blue", beside);
	tap(first, near);
	await there(first, "blue", near);
	await there(second, "blue", near);

	// paused, nothing moves but by the step, on both pages alike
	const halfway = [near[0] - 240, near[1]];

	first.match.pause();
	await until("the second to pause", () => second.match.paused);
	tap(first, halfway);
	await setTimeout(200);
	assert.equal(places(first, "blue").some(([x, y]) => x === near[0] && y === near[1]), true);
	first.match.step(15);
	await setTimeout(300);

	// (3 pixels a tick, once the turn that was already played is over, which is 5 of them at most)
	const stepped = () => near[0] - Math.min(...places(first, "blue").map(([x]) => (Math.abs(x - near[0]) < 64
		? x
		: Infinity)));

	// (the other's page is at most a turn from it, and each draws some part of its own, so they're under two apart)
	await until("both pages to step", () => stepped() >= 27 && places(second, "blue").some(([x]) => Math.abs(near[0] - x - stepped()) < 30));
	assert.ok(stepped() <= 45, String(stepped()));
	first.match.pause(false);
	await there(first, "blue", halfway);
	tap(first, near);
	await there(second, "blue", near);

	// nobody orders the other's
	moveTo(second.scene.query("blue")[0], post[0], post[1]);

	// its page reloads while the other's plays on: its side is as it was, and does what it's told
	first.close();
	second.match.takeTurn();
	await until("the second to say who it's waiting for", () => second.match.waitingFor === "blue");
	first = await opened("first");
	first.linkTo(second);
	await there(first, "blue", near);
	await until("the second to go on", () => second.match.waitingFor === undefined);
	assert.deepEqual(second.match.gone, []);

	// a farm goes up where the other sees it, and is called off as it does, for both
	const site = [near[0] - 16, near[1] - 88];
	const farms = ({ scene }) => scene.query("blue").filter((thing) => thing.getData("kind") === "farm");
	const both = [first, second];
	const chooseAPeasant = () => {
		const { x, y } = first.scene.query("blue").find((thing) => thing.getData("kind") === "peasant");

		tap(first, [x, y]);
	};

	second.match.pause();
	await until("the first to pause", () => first.match.paused);
	chooseAPeasant();
	pressKey(first.scene, "b");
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
		[scout[0] + 128, scout[1]],
		[scout[0] + 128, scout[1] + 128]
	];
	const barracks = () => first.scene.query("blue").find((thing) => thing.getData("kind") === "barracks");

	chooseAPeasant();
	pressKey(first.scene, "b");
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
	assert.equal(places(first, "blue").length, 9);

	// and it goes out of sight again
	tap(first, near);
	tap(first, scout);
	await until("the second to lose sight of it", () => places(second, "blue").length === 0);
	await there(first, "blue", scout);
	assert.equal(second.match.fault, undefined);

	process.exit();
}
