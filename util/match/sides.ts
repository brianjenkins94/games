import type { Near } from "./border";
import type { Key, Known, Limits } from "./history";
import type { Body, Move, Place } from "./simulation";
import type { Unit } from "./units";
import { isEntry } from "@brianjenkins94/util/env";
import { bordersOf, isWithin } from "./border";
import { eachTileSeen, Explored } from "./explored";
import { addSeal, CHECK, follow, keyFor, makeKey, seal } from "./history";
import { March } from "./march";
import { makeCover, makeSecret, multiply, pointOf } from "./sight";
import { distance, FP, isStill, run, SPEEDS, TICK } from "./simulation";
import { Units } from "./units";

// How long an answer may take, in milliseconds.
const LOOK_AGAIN = 2000;
// How much of the time lost waiting for the other is made up, in ticks.
const MADE_UP = 20;
// How many checks one message seals, for one who joins a match long begun.
const AT_ONCE = 200;
const PADDED_TO = 64;

// The four that cross for each check, a look first. Each says which look it's of, or what's shown for one could be taken
// for another's.
export interface Look { "look": string; "check": number; "have": number; "known": number[] }

export interface Sealed { "look": string; "check": number; "first": number; "latest": number; "seals": string[][]; "asked"?: string[] }

export interface Seen { "look": string; "check": number; "asked": string[]; "lit": string[] }

export interface Shown { "look": string; "check": number; "units": { "unit": number; "moves": Move[]; "keys": Key[] }[] }

// (its units as each of the last two turns ended, by its check)
export interface OwnState { "tick": number; "units": Unit[]; "ended": [check: number, units: Near[]][] }

export interface OtherState { "heardAt": number; "have": number; "units": Known[] }

// Where one was when the match began, and what it is, which everyone knows.
export interface Start extends Place { "kind": string }

interface Eye extends Place { "sight": number }

function inSight(eye: Eye, place: Place, { ground }: Limits): boolean {
	const [eyeColumn, eyeRow] = ground.tileAt(eye);
	const [column, row] = ground.tileAt(place);

	return distance(eyeColumn - column, eyeRow - row) <= eye.sight;
}

function tilesSeen(eyes: Eye[], { ground }: Limits): string[] {
	const seen = new Set<string>();

	for (const eye of eyes) {
		eachTileSeen(ground.tileAt(eye), eye.sight, (column, row) => { seen.add(`${String(column)} ${String(row)}`); });
	}

	return [...seen];
}

const mostTilesSeen = (kinds: string[], limits: Limits) => kinds.reduce((sum, kind) => sum + (2 * limits.kinds[kind].sight + 1) ** 2, PADDED_TO);

// This player's units: only this page has where they are. It plays a turn at once, when what's drawn has caught up with the
// last, so there's a turn's time to be shown what the others have in sight.
export class OwnSide {
	// (who asked about a check it hasn't come to)
	readonly early = new Map<string, Look>();

	private readonly asking = new Map<string, { "look": string; "check": number; "known": number[]; "uncover": CryptoKey }>();
	private readonly explored: Explored;
	private readonly limits: Limits;
	private readonly march: March;
	private readonly units: Units;
	private readonly ended: Map<number, Near[]>;
	private inSight: { "tick": number; "tiles": Set<string> } | undefined;
	private sealedTo = 0;
	private tick = 0;
	// What time it should be, in ticks, and where its units were at each of the last turn's.
	private time: number;
	private trail: Place[][];

	constructor(starts: Start[], limits: Limits, state?: OwnState) {
		this.limits = limits;
		this.tick = state?.tick ?? 0;
		this.units = new Units(state?.units ?? starts.map(({ kind, ...start }) => ({
			"kind": kind,
			"body": start,
			"moves": [],
			"keys": [
				{
					"from": 1,
					"key": makeKey()
				}
			],
			"way": [],
			"speed": 0
		})));
		this.explored = new Explored(limits.ground);

		for (const [unit, { kind, moves }] of this.units.records().entries()) {
			this.explored.seeAlong(starts[unit], moves, this.latest, limits.kinds[kind].sight);
		}

		this.march = new March({ ...limits, "ground": this.explored.ground }, this.units);
		this.sealedTo = this.latest;
		this.ended = new Map(state?.ended ?? [
			[
				0,
				this.near()
			]
		]);
		this.time = this.tick;
		this.trail = [
			this.places()
		];
	}

	get state(): OwnState {
		return {
			"tick": this.tick,
			"units": this.units.records(),
			"ended": [...this.ended]
		};
	}

	// The last turn it has played.
	get latest(): number {
		return Math.floor(this.tick / CHECK);
	}

	get isDue(): boolean {
		return this.time >= this.tick;
	}

	// Whether it's held up, with time gone by that it hasn't played.
	get isBehind(): boolean {
		return this.time > this.tick;
	}

	// The tick it's drawn at.
	get drawnAt(): number {
		return Math.min(this.time, this.tick);
	}

	pass(elapsed: number) {
		this.time = Math.min(this.time + elapsed / TICK, this.tick + MADE_UP);
	}

	// (what it's behind isn't made up)
	pause() {
		this.time = this.drawnAt;
	}

	startTurn(others: Near[] = []) {
		this.march.startTurn(others);
	}

	step() {
		this.tick += 1;
		this.march.step(this.tick);
		this.trail = [
			...this.trail,
			this.places()
		].slice(-CHECK - 1);

		if (this.tick % CHECK === 0) {
			this.end();
		}
	}

	playTurn(others: Near[] = []) {
		this.startTurn(others);

		for (let tick = 0; tick < CHECK; tick += 1) {
			this.step();
		}
	}

	// The others went on without it, so it stood still until the turn they're at.
	catchUp(latest: number) {
		for (const unit of this.units.entities) {
			const { x, y, move } = this.units.bodyOf(unit);

			if (move !== undefined) {
				this.units.history.moves[unit].push({
					"at": this.tick + 1,
					"x": x,
					"y": y,
					"speed": move.speed
				});
				this.units.setBody(unit, { "x": x, "y": y });
			}
		}

		this.tick = latest * CHECK;
		this.time = this.tick;
		this.trail = [
			this.places()
		];
		this.end();
	}

	// (at their kinds' speeds, if it isn't said)
	send(units: number[], place: Place, how: { "isNext"?: boolean; "speed"?: number } = {}) {
		this.march.send(units.map((unit) => this.units.entities[unit]), place, how);
	}

	stop(units: number[]) {
		this.march.stop(units.map((unit) => this.units.entities[unit]));
	}

	near(): Near[] {
		return this.units.entities.map((unit) => {
			const { shape, speed } = this.limits.kinds[this.units.kind[unit]];

			return { ...this.units.bodyOf(unit), "shape": shape, "speed": speed };
		});
	}

	nearAt(check: number): Near[] {
		return this.ended.get(check) ?? [];
	}

	places(): Place[] {
		return this.units.entities.map((unit) => this.units.placeOf(unit));
	}

	eyes(): Eye[] {
		return this.units.entities.map((unit) => ({ ...this.units.placeOf(unit), "sight": this.limits.kinds[this.units.kind[unit]].sight }));
	}

	drawn(): Place[] {
		const at = Math.max(0, this.trail.length - 1 - (this.tick - this.drawnAt));
		const [from, to] = [
			Math.floor(at),
			Math.ceil(at)
		].map((index) => this.trail[index]);

		return from.map(({ x, y }, unit) => ({ "x": x + (to[unit].x - x) * (at % 1), "y": y + (to[unit].y - y) * (at % 1) }));
	}

	// Whether it sees a tile, or has before.
	seenAt(column: number, row: number): "before" | "now" | undefined {
		if (this.inSight?.tick !== this.tick) {
			this.inSight = { "tick": this.tick, "tiles": new Set(tilesSeen(this.eyes(), this.limits)) };
		}

		return this.inSight.tiles.has(`${String(column)} ${String(row)}`)
			? "now"
			: this.explored.has(column, row)
				? "before"
				: undefined;
	}

	async answerLook(who: string, asked: Look): Promise<Sealed | undefined> {
		const { check, have, known, look } = asked;

		// (what's sealed next goes by it, so one that makes no sense would spoil it, and one that comes twice has its answer)
		if (!Number.isSafeInteger(check) || !Number.isSafeInteger(have) || have < 0 || known?.length !== this.units.entities.length || this.asking.get(who)?.look === look) {
			return undefined;
		}

		const { latest } = this;

		if (check > latest) {
			this.early.set(who, asked);

			return undefined;
		}

		const last = Math.min(check, have + AT_ONCE);
		// (before anything's waited for, as they go on moving. None, for one so far behind that they went on without it)
		const tiles = this.ended.get(check)?.map((unit) => this.limits.ground.tileAt(unit).join(" "));
		const seals: string[][] = [];
		const { keys, moves } = this.units.history;

		this.sealedTo = Math.max(this.sealedTo, last);

		for (let each = have + 1; each <= last; each += 1) {
			seals.push(await Promise.all(this.units.entities.map(async (unit) => seal(keyFor(keys[unit], each), each, moves[unit]))));
		}

		const answer = {
			"look": look,
			"check": check,
			"first": have + 1,
			"latest": latest,
			"seals": seals
		};

		if (last !== check || tiles === undefined) {
			return answer;
		}

		const { cover, uncover } = await makeCover();

		this.asking.set(who, {
			"look": look,
			"check": check,
			"known": known,
			"uncover": uncover
		});

		return { ...answer, "asked": await multiply(cover, await Promise.all(tiles.map(pointOf))) };
	}

	async answerSeen(who: string, { check, asked, lit, look }: Seen, eyes: string[]): Promise<Shown | undefined> {
		const asking = this.asking.get(who);

		if (asking === undefined || asking.look !== look || asking.check !== check || asked.length !== this.units.entities.length || lit.length > mostTilesSeen(eyes, this.limits)) {
			return undefined;
		}

		this.asking.delete(who);

		const both = new Set(lit);
		const uncovered = await multiply(asking.uncover, asked);
		const shown: Shown = { "look": look, "check": check, "units": [] };

		for (const [unit, entity] of this.units.entities.entries()) {
			if (both.has(uncovered[unit])) {
				const known = asking.known[unit];
				const keys = this.units.history.keys[entity];
				const moves = this.units.history.moves[entity];

				shown.units.push({
					"unit": unit,
					"moves": moves.filter(({ at }) => at > known * CHECK && at <= check * CHECK),
					"keys": keys.filter(({ from }, index) => from <= check && (keys[index + 1]?.from ?? Infinity) > known + 1)
				});

				// What it does from here on is sealed with a key it hasn't given.
				keys.push({
					"from": Math.max(check, this.sealedTo) + 1,
					"key": makeKey()
				});
			}
		}

		return shown;
	}

	// (once a turn, as it's seen further off than anyone goes in one)
	private explore() {
		const { ground } = this.limits;
		const before = this.ended.get(this.latest - 1);
		const blocks = this.eyes().flatMap((eye, unit) => {
			const tile = ground.tileAt(eye);

			return before !== undefined && tile.join(" ") === ground.tileAt(before[unit]).join(" ")
				? []
				: this.explored.see(tile, eye.sight);
		});

		if (blocks.length > 0) {
			this.march.learn(blocks);
		}
	}

	private end() {
		this.explore();
		this.ended.set(this.latest, this.near());

		for (const check of this.ended.keys()) {
			if (check < this.latest - 1) {
				this.ended.delete(check);
			}
		}
	}
}

// Another player's units, as far as this one has been shown them.
export class OtherSide {
	fault: string | undefined;

	private readonly limits: Limits;
	private readonly kinds: string[];
	private readonly looked = new Map<number, Eye[]>();
	// (messages take as long whatever speed the match goes at)
	private readonly now: () => number;
	private readonly own: OwnSide;
	private readonly units: Known[];
	// Where each in sight went in the turn it was last shown for, from which tick.
	private readonly paths = new Map<number, { "from": number; "places": Place[] }>();
	private asked: { "look": string; "check": number; "eyes": Eye[] } | undefined;
	private lit: Promise<{ "eyes": Eye[]; "lit": string[]; "secret": CryptoKey }> | undefined;
	private askedAt = -Infinity;
	private have = 0;
	private heardAt: number;
	private looking: { "look": string; "check": number } | undefined;
	private shown = {
		"at": -Infinity,
		"check": -1,
		"units": new Set<number>()
	};

	constructor(starts: Start[], limits: Limits, own: OwnSide, now: () => number, state?: OtherState) {
		this.kinds = starts.map(({ kind }) => kind);
		this.limits = limits;
		this.now = now;
		this.own = own;
		this.heardAt = state?.heardAt ?? now();
		this.have = state?.have ?? 0;
		this.units = state?.units ?? starts.map(({ kind, ...start }) => ({ "check": 0, "body": start, "seals": "" }));
	}

	get state(): OtherState {
		return {
			"heardAt": this.heardAt,
			"have": this.have,
			"units": this.units
		};
	}

	// Whether what it has in sight is known as this side's last turn ended, which the next goes by.
	get isShown(): boolean {
		return this.shown.check === this.own.latest;
	}

	look(): Look | undefined {
		const check = this.own.latest;

		if (this.isShown || (this.looking?.check === check && this.now() - this.askedAt < LOOK_AGAIN)) {
			return undefined;
		}

		this.askedAt = this.now();
		this.asked = undefined;
		this.looking = {
			"look": crypto.randomUUID(),
			"check": check
		};
		// (it takes the longest, so it's begun while the other's asked)
		this.lit = this.light();

		return {
			...this.looking,
			"have": this.have,
			"known": this.units.map(({ check }) => check)
		};
	}

	async hearSealed({ asked, check, first, latest, look, seals }: Sealed): Promise<Seen | undefined> {
		if (look === undefined || look !== this.looking?.look || check !== this.looking.check || check !== this.own.latest || first !== this.have + 1 || !Number.isSafeInteger(latest) || latest < check || this.have + seals.length > check || seals.some((each) => each.length !== this.units.length)) {
			return undefined;
		}

		// (so one that comes twice is let by)
		this.looking = { "look": "", "check": check };

		const isLeft = this.isLeftBehind(latest);

		this.heardAt = this.now();

		for (const each of seals) {
			for (const [unit, known] of this.units.entries()) {
				known.seals = await addSeal(known.seals, each[unit]);
			}
		}

		this.have += seals.length;

		if (isLeft) {
			this.own.catchUp(latest);
		}

		if (isLeft || asked?.length !== this.units.length || this.have !== check) {
			// (more to hear before there's anything to look at)
			this.looking = undefined;

			return undefined;
		}

		const { eyes, lit, secret } = await this.lit;
		const answered = await multiply(secret, asked);

		this.asked = { "look": look, "check": check, "eyes": eyes };

		// (in an order that says nothing of which tile is which)
		return {
			"look": look,
			"check": check,
			"asked": answered,
			"lit": lit.sort()
		};
	}

	async hearShown({ check, look, units }: Shown): Promise<{ "came": number[]; "went": number[] } | undefined> {
		if (this.asked === undefined || this.asked.look !== look || this.asked.check !== check || check !== this.own.latest) {
			return undefined;
		}

		const { eyes } = this.asked;
		const before = this.shown;
		const now = new Set<number>();
		// (one that took the other for gone went on without it, and had nothing to keep to)
		const isInStep = before.check === check - 1 && this.now() - before.at < LOOK_AGAIN;

		this.asked = undefined;

		for (const { unit, moves, keys } of units) {
			const known = this.units[unit];

			if (known !== undefined && !now.has(unit)) {
				const from = known.body;
				const wasInSight = isInStep && before.units.has(unit);
				const { body, "fault": lie } = await follow(known, { "moves": moves, "keys": keys }, check, this.limits, this.kinds[unit], (each, place) => (each < check && this.looked.get(each)?.some((eye) => inSight(eye, place, this.limits)) === true
					? "it was in sight before, and wasn't shown"
					: undefined));
				const path = lie === undefined && wasInSight
					? this.pathOf(from, moves, check)
					: undefined;
				const fault = lie ?? (path === undefined || this.keepsToItsPart(unit, from, path, check)
					? undefined
					: "it went onto ground that wasn't its own");

				if (fault === undefined) {
					this.paths.set(unit, path === undefined
						? {
								"from": check * CHECK,
								"places": [body]
							}
						: { "from": (check - 1) * CHECK, "places": path });
					known.body = body;
					known.check = check;
					known.seals = "";
					now.add(unit);
				} else {
					this.fault ??= `unit ${String(unit + 1)}: ${fault}`;
				}
			}
		}

		this.looked.set(check, eyes);

		for (const each of this.looked.keys()) {
			if (this.units.every((known) => known.check >= each)) {
				this.looked.delete(each);
			}
		}

		this.shown = {
			"at": this.now(),
			"check": check,
			"units": now
		};

		return {
			"came": [...now].filter((unit) => !before.units.has(unit)),
			"went": [...before.units].filter((unit) => !now.has(unit))
		};
	}

	// Those in sight, as the last turn ended. One that's gone stands where it was last seen.
	near(isGone = false): Near[] {
		return [...this.shown.units].map((unit) => {
			const { body } = this.units[unit];

			return {
				"x": body.x,
				"y": body.y,
				"move": isGone
					? undefined
					: body.move,
				...this.limits.kinds[this.kinds[unit]]
			};
		});
	}

	// Where each is at the tick this side is drawn at, or nothing for one out of sight. (if that isn't shown yet, it's taken
	// to go on as it was)
	places(): (Place | undefined)[] {
		return this.units.map(({ body }, unit) => {
			if (!this.shown.units.has(unit)) {
				return undefined;
			}

			const { from, places } = this.paths.get(unit);
			const since = Math.max(0, Math.floor(this.own.drawnAt) - from);

			return places[since] ?? run(body, [], 0, Math.min(CHECK, since - places.length + 1));
		});
	}

	private async light() {
		const eyes = this.own.eyes();
		const tiles = tilesSeen(eyes, this.limits);
		const secret = await makeSecret();

		// How many tiles are seen says how spread out the units are, so it's rounded up with some that are nowhere.
		while (tiles.length % PADDED_TO !== 0) {
			tiles.push(`nowhere ${String(tiles.length)}`);
		}

		return { "eyes": eyes, "lit": await multiply(secret, await Promise.all(tiles.map(pointOf))), "secret": secret };
	}

	private pathOf(from: Place, moves: Move[], check: number): Place[] {
		const places = [from];

		run(from, moves, (check - 1) * CHECK, check * CHECK, (_, { x, y }) => { places.push({ "x": x, "y": y }); });

		return places;
	}

	// (its page was shown this side's near it, so it knew what was its own)
	private keepsToItsPart(unit: number, from: Body, path: Place[], check: number): boolean {
		const borders = bordersOf({
			...from,
			...this.limits.kinds[this.kinds[unit]]
		}, this.own.nearAt(check - 1));

		return path.every(({ x, y }) => isWithin(borders, x - from.x, y - from.y));
	}

	// Neither plays more than a turn past the other, unless it took it for gone, and then by no more than there was time for.
	// One that's just come to the match starts wherever that is.
	private isLeftBehind(latest: number): boolean {
		const { "latest": mine } = this.own;
		const silent = this.now() - this.heardAt;

		if (latest <= mine + 1) {
			return false;
		}

		if (mine > 0 && (silent < LOOK_AGAIN || (latest - mine) * CHECK * TICK > (silent + LOOK_AGAIN) * SPEEDS.at(-1))) {
			this.fault ??= "it went on without waiting";
		}

		return true;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { Ground } = await import("./ground");
	const { octagon } = await import("./shape");

	const limits = {
		"ground": new Ground({ "height": 1000, "tilewidth": 64, "width": 1000 }, () => false),
		"kinds": {
			"walker": {
				"speed": 120,
				"sight": 4,
				"shape": octagon(64)
			},
			"lookout": {
				"speed": 120,
				"sight": 9,
				"shape": octagon(64)
			}
		}
	};
	const at = (column: number, row: number, kind = "walker"): Start => ({ "x": (column + 0.5) * 64 * FP, "y": (row + 0.5) * 64 * FP, "kind": kind });
	const starts = [
		at(1, 1),
		at(900, 900)
	];
	const theirs = new OwnSide(starts, limits);
	const mine = new OwnSide([
		at(12, 1)
	], limits);
	let time = 0;
	const now = () => time;
	const seen = new OtherSide(starts, limits, mine, now);

	// a turn of each, with what's shown passed through `tell` by one who may leave some out
	async function look(tell = (shown: Shown) => shown) {
		time += CHECK * TICK;
		theirs.playTurn();
		mine.playTurn();

		return ask(tell);
	}

	async function ask(tell = (shown: Shown) => shown) {
		const asked = await seen.hearSealed(await theirs.answerLook("me", seen.look()));

		return asked === undefined
			? undefined
			: seen.hearShown(tell(await theirs.answerSeen("me", asked, ["walker"])));
	}

	// one who comes to a match long begun starts from where it is, and what was done in it is still held to what was sealed
	theirs.send([0], at(3, 1), { "speed": 120 });

	for (let turn = 0; turn < 400; turn += 1) {
		theirs.playTurn();
	}

	while (await ask() === undefined) {
		assert.deepEqual(seen.places(), [undefined, undefined]);
	}

	assert.equal(mine.latest, 400);
	assert.deepEqual(seen.places(), [undefined, undefined]);

	// a question about a turn it hasn't played is kept until it has
	mine.playTurn();

	const early = seen.look();

	assert.equal(await theirs.answerLook("me", early), undefined);
	theirs.playTurn();
	assert.equal(theirs.early.get("me"), early);
	assert.equal((await theirs.answerLook("me", early)).check, 401);
	time += 5000;
	await ask();

	// one that plays on without being shown anything is caught
	const hurried = new OwnSide([
		at(900, 1)
	], limits);
	const waits = new OwnSide([
		at(1, 900)
	], limits);
	const watched = new OtherSide([
		at(900, 1)
	], limits, waits, now);

	for (let turn = 1; turn < 20; turn += 1) {
		time += CHECK * TICK;
		hurried.playTurn();
		waits.playTurn();

		if (turn >= 10) {
			hurried.playTurn();
		}

		await watched.hearSealed(await hurried.answerLook("me", watched.look()));
		assert.equal(watched.fault, turn > 10
			? "it went on without waiting"
			: undefined);
	}

	// and one that did as this side was gone for a while isn't, as this one stood still until then
	const back = new OtherSide([
		at(900, 1)
	], limits, waits, now);

	time += 10000;
	waits.send([0], at(10, 900));
	waits.playTurn();

	const [stood] = waits.places();

	for (let turn = 0; turn < 40; turn += 1) {
		hurried.playTurn();
	}

	while (waits.latest !== hurried.latest) {
		time += 10000;
		await back.hearSealed(await hurried.answerLook("me", back.look()));
	}

	assert.equal(back.fault, undefined);
	assert.deepEqual(waits.places().map(({ x, y }) => [x, y]), [
		[stood.x, stood.y]
	]);

	// it remembers where it's been, which its page knows from what it did, when that's all it has kept
	const walks = [
		at(5, 5)
	];
	const walked = new OwnSide(walks, limits);

	walked.send([0], at(25, 5));

	for (let turn = 0; turn < 50; turn += 1) {
		walked.playTurn();
	}

	for (const side of [
		walked,
		new OwnSide(walks, limits, JSON.parse(JSON.stringify(walked.state)))
	]) {
		assert.deepEqual([
			[25, 5],
			[29, 5],
			[5, 5],
			[15, 9],
			[15, 11],
			[31, 5]
		].map(([column, row]) => side.seenAt(column, row)), [
			"now",
			"now",
			"before",
			"before",
			undefined,
			undefined
		]);
	}

	// it goes onto the ground that's another's, which it was shown
	const [holds, takes] = [
		new OwnSide([
			at(5, 5)
		], limits),
		new OwnSide([
			at(7, 5)
		], limits)
	];
	const taken = new OtherSide([
		at(7, 5)
	], limits, holds, now);

	takes.send([0], at(5, 5));

	for (let turn = 0; turn < 4; turn += 1) {
		await taken.hearShown(await takes.answerSeen("me", await taken.hearSealed(await takes.answerLook("me", taken.look())), ["walker"]));
		time += CHECK * TICK;
		takes.playTurn();
		holds.playTurn(taken.near());
	}

	await taken.hearShown(await takes.answerSeen("me", await taken.hearSealed(await takes.answerLook("me", taken.look())), ["walker"]));
	assert.equal(taken.fault, "unit 1: it went onto ground that wasn't its own");

	// it walks through what's in sight, and its page doesn't say so
	theirs.send([0], at(10, 1), { "speed": 120 });

	for (let check = 0; check < 20; check += 1) {
		await look((shown) => ({ ...shown, "units": [] }));
	}

	assert.equal(seen.fault, undefined);

	// once it's shown, what it did says where it had been
	assert.deepEqual(await look(), { "came": [], "went": [] });
	assert.match(seen.fault, /was in sight before/);

	// one that sees far is shown what another there isn't
	for (const [kind, came] of [
		["walker", []],
		[
			"lookout",
			[0]
		]
	] as const) {
		const scout = new OwnSide([
			at(12, 1, kind)
		], limits);
		const post = new OwnSide([
			at(20, 1)
		], limits);
		const found = new OtherSide([
			at(20, 1)
		], limits, scout, now);

		const asked = await found.hearSealed(await post.answerLook("me", found.look()));

		assert.deepEqual((await found.hearShown(await post.answerSeen("me", asked, [kind]))).came, came);
	}
}
