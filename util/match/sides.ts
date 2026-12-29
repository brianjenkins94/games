import type { Key, Known, Limits } from "./history";
import type { Walker } from "./march";
import type { Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { addSeal, CHECK, follow, keyFor, makeKey, seal } from "./history";
import { March } from "./march";
import { makeSecret, multiply, pointOf } from "./sight";
import { distance, FP, run, TICK } from "./simulation";

// How long an answer may take, and how far ahead of what's known of it a unit is drawn, in milliseconds.
const LOOK_AGAIN = 2000;
// How many checks one message seals, for one who joins a match long begun.
const AT_ONCE = 200;
// How many checks a side may be ahead of the clock, as messages come unevenly, at the speed it's made for.
const AHEAD = 8;
const PADDED_TO = 64;

// The four that cross for each check, a look first. Each says which look it's of, or what's shown for one could be taken
// for another's.
export interface Look { "look": string; "have": number; "known": number[] }

export interface Sealed { "look": string; "first": number; "latest": number; "seals": string[][]; "asked"?: string[] }

export interface Seen { "look": string; "check": number; "asked": string[]; "lit": string[] }

export interface Shown { "look": string; "check": number; "units": { "unit": number; "moves": Move[]; "keys": Key[] }[] }

// Every move and key from the start, as any of it may have to be shown.
interface Own extends Walker { "before": Place; "checked": Place; "keys": Key[] }

export interface OwnState { "tick": number; "units": Own[] }

export interface OtherState { "heardAt": number; "latest": number; "ahead": number; "have": number; "units": Known[] }

// The match's time, which goes at its speed, and the time messages take, which doesn't.
export interface Clock { "now": () => number; "real": () => number; "speed": () => number }

function inSight(eye: Place, place: Place, { ground, sight }: Limits): boolean {
	const [eyeColumn, eyeRow] = ground.tileAt(eye);
	const [column, row] = ground.tileAt(place);

	return distance(eyeColumn - column, eyeRow - row) <= sight;
}

function tilesSeen(eyes: Place[], limits: Limits): string[] {
	const seen = new Set<string>();

	for (const eye of eyes) {
		const [column, row] = limits.ground.tileAt(eye);

		for (let dx = -limits.sight; dx <= limits.sight; dx += 1) {
			for (let dy = -limits.sight; dy <= limits.sight; dy += 1) {
				if (distance(dx, dy) <= limits.sight) {
					seen.add(`${String(column + dx)} ${String(row + dy)}`);
				}
			}
		}
	}

	return [...seen];
}

const mostTilesSeen = (units: number, { sight }: Limits) => units * (2 * sight + 1) ** 2 + PADDED_TO;

// This player's units: only this page has where they are.
export class OwnSide {
	private readonly asking = new Map<string, { "look": string; "check": number; "known": number[]; "secret": CryptoKey }>();
	private readonly limits: Limits;
	private readonly march: March;
	private readonly units: Own[];
	private over = 0;
	private sealedTo = 0;
	private tick = 0;

	constructor(starts: Place[], limits: Limits, state?: OwnState) {
		this.limits = limits;
		this.march = new March(limits.ground);
		this.tick = state?.tick ?? 0;
		this.units = state?.units ?? starts.map((start) => ({
			"body": start,
			"before": start,
			"checked": start,
			"moves": [],
			"keys": [
				{
					"from": 1,
					"key": makeKey()
				}
			],
			"way": [],
			"speed": 0
		}));
		this.sealedTo = this.latest;
	}

	get state(): OwnState {
		return { "tick": this.tick, "units": this.units };
	}

	get now(): number {
		return this.tick;
	}

	private get latest(): number {
		return Math.floor(this.tick / CHECK);
	}

	// (past the others' that are in sight and standing still too)
	advance(elapsed: number, others: Place[] = []) {
		this.over += elapsed / TICK;

		while (this.over >= 1) {
			this.over -= 1;
			this.tick += 1;

			for (const unit of this.units) {
				unit.before = unit.body;
			}

			this.march.step(this.units, this.tick, others);

			if (this.tick % CHECK === 0) {
				for (const unit of this.units) {
					unit.checked = unit.body;
				}
			}
		}
	}

	send(units: number[], place: Place, speed: number, others: Place[] = []) {
		this.march.send(this.units, units, place, speed, others);
	}

	places(): Place[] {
		return this.units.map(({ body }) => body);
	}

	// (a tick behind, on the way from the last to this one)
	drawn(): Place[] {
		return this.units.map(({ before, body }) => ({ "x": before.x + (body.x - before.x) * this.over, "y": before.y + (body.y - before.y) * this.over }));
	}

	async answerLook(who: string, { have, known, look }: Look): Promise<Sealed | undefined> {
		// (what's sealed next goes by it, so one that makes no sense would spoil it, and one that comes twice has its answer)
		if (!Number.isSafeInteger(have) || have < 0 || known?.length !== this.units.length || this.asking.get(who)?.look === look) {
			return undefined;
		}

		const { latest } = this;
		const last = Math.min(latest, have + AT_ONCE);
		// (before anything's waited for, as they go on moving)
		const tiles = this.units.map(({ checked }) => this.limits.ground.tileAt(checked).join(" "));
		const seals: string[][] = [];

		this.sealedTo = Math.max(this.sealedTo, last);

		for (let check = have + 1; check <= last; check += 1) {
			seals.push(await Promise.all(this.units.map(async ({ keys, moves }) => seal(keyFor(keys, check), check, moves))));
		}

		const answer = { "look": look, "first": have + 1, "latest": latest, "seals": seals };

		if (last !== latest) {
			return answer;
		}

		const secret = await makeSecret();

		this.asking.set(who, { "look": look, "check": latest, "known": known, "secret": secret });

		return { ...answer, "asked": await multiply(secret, await Promise.all(tiles.map(pointOf))) };
	}

	async answerSeen(who: string, { check, asked, lit, look }: Seen, eyes: number): Promise<Shown | undefined> {
		const asking = this.asking.get(who);

		if (asking === undefined || asking.look !== look || asking.check !== check || asked.length !== this.units.length || lit.length > mostTilesSeen(eyes, this.limits)) {
			return undefined;
		}

		this.asking.delete(who);

		const both = new Set(await multiply(asking.secret, lit));
		const shown: Shown = { "look": look, "check": check, "units": [] };

		for (const [unit, { keys, moves }] of this.units.entries()) {
			if (both.has(asked[unit])) {
				const known = asking.known[unit];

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
}

// Another player's units, as far as this one has been shown them.
export class OtherSide {
	fault: string | undefined;

	private readonly limits: Limits;
	private readonly looked = new Map<number, Place[]>();
	private readonly clock: Clock;
	private readonly own: OwnSide;
	private readonly units: Known[];
	private asked: { "look": string; "check": number; "eyes": Place[] } | undefined;
	private ahead = Infinity;
	private askedAt = -Infinity;
	private have = 0;
	private heardAt: number;
	private latest = 0;
	private lookedAt = -Infinity;
	private looking: string | undefined;
	private shown = {
		"at": 0,
		"units": new Set<number>()
	};

	private waiting = false;

	constructor(starts: Place[], limits: Limits, own: OwnSide, clock: Clock, state?: OtherState) {
		this.limits = limits;
		this.clock = clock;
		this.own = own;
		this.heardAt = state?.heardAt ?? clock.now();
		this.latest = state?.latest ?? 0;
		this.ahead = state?.ahead ?? Infinity;
		this.have = state?.have ?? 0;
		this.units = state?.units ?? starts.map((start) => ({ "check": 0, "body": start, "seals": "" }));
	}

	get state(): OtherState {
		return {
			"heardAt": this.heardAt,
			"latest": this.latest,
			"ahead": this.ahead,
			"have": this.have,
			"units": this.units
		};
	}

	look(): Look | undefined {
		if (this.waiting
			? this.clock.real() - this.askedAt < LOOK_AGAIN
			: this.clock.now() - this.lookedAt < CHECK * TICK) {
			return undefined;
		}

		this.askedAt = this.clock.real();
		this.lookedAt = this.clock.now();
		this.waiting = true;
		this.asked = undefined;
		this.looking = crypto.randomUUID();

		return {
			"look": this.looking,
			"have": this.have,
			"known": this.units.map(({ check }) => check)
		};
	}

	async hearSealed({ asked, first, latest, look, seals }: Sealed): Promise<Seen | undefined> {
		if (look === undefined || look !== this.looking || first !== this.have + 1 || !Number.isSafeInteger(latest) || latest < this.latest || this.have + seals.length > latest || seals.some((each) => each.length !== this.units.length)) {
			return undefined;
		}

		this.looking = undefined;
		this.keepTime(latest);

		for (const each of seals) {
			for (const [unit, known] of this.units.entries()) {
				known.seals = await addSeal(known.seals, each[unit]);
			}
		}

		this.have += seals.length;

		if (asked?.length !== this.units.length || this.have !== latest) {
			// (more to hear before there's anything to look at)
			this.lookedAt = -Infinity;
			this.waiting = false;

			return undefined;
		}

		const eyes = this.own.places();
		const tiles = tilesSeen(eyes, this.limits);
		const secret = await makeSecret();

		// How many tiles are seen says how spread out the units are, so it's rounded up with some that are nowhere.
		while (tiles.length % PADDED_TO !== 0) {
			tiles.push(`nowhere ${String(tiles.length)}`);
		}

		const [answered, lit] = await Promise.all([
			multiply(secret, asked),
			multiply(secret, await Promise.all(tiles.map(pointOf)))
		]);

		this.asked = { "look": look, "check": latest, "eyes": eyes };

		// (in an order that says nothing of which tile is which)
		return {
			"look": look,
			"check": latest,
			"asked": answered,
			"lit": lit.sort()
		};
	}

	async hearShown({ check, look, units }: Shown): Promise<{ "came": number[]; "went": number[] } | undefined> {
		if (this.asked === undefined || this.asked.look !== look || this.asked.check !== check) {
			return undefined;
		}

		const { eyes } = this.asked;
		const before = this.shown.units;
		const now = new Set<number>();

		this.asked = undefined;

		for (const { unit, moves, keys } of units) {
			const known = this.units[unit];

			if (known !== undefined && !now.has(unit)) {
				const { body, fault } = await follow(known, { "moves": moves, "keys": keys }, check, this.limits, (each, place) => (each < check && this.looked.get(each)?.some((eye) => inSight(eye, place, this.limits)) === true
					? "it was in sight before, and wasn't shown"
					: undefined));

				if (fault === undefined) {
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
			"at": this.clock.now(),
			"units": now
		};
		this.waiting = false;

		return {
			"came": [...now].filter((unit) => !before.has(unit)),
			"went": [...before].filter((unit) => !now.has(unit))
		};
	}

	standing(): Place[] {
		return this.units.filter(({ body }, unit) => this.shown.units.has(unit) && body.move === undefined).map(({ body }) => body);
	}

	// Where each is now, or nothing for one out of sight.
	places(): (Place | undefined)[] {
		const { at, units } = this.shown;
		const since = Math.min(this.clock.now() - at, LOOK_AGAIN) / TICK;

		return this.units.map(({ body }, unit) => (units.has(unit)
			? run(body, [], 0, Math.floor(since))
			: undefined));
	}

	private keepTime(latest: number) {
		const now = this.clock.now();

		this.ahead = Math.min(this.ahead, AHEAD * Math.max(1, this.clock.speed())) + (now - this.heardAt) / (CHECK * TICK);

		// (what it did before this one came is taken as it says)
		if (this.latest > 0) {
			this.ahead -= latest - this.latest;

			if (this.ahead < 0) {
				this.fault ??= "its time goes faster than the clock";
			}
		}

		this.heardAt = now;
		this.latest = latest;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { Ground } = await import("./ground");

	const limits = {
		"ground": new Ground({ "height": 1000, "tilewidth": 64, "width": 1000 }, () => false),
		"sight": 4,
		"speed": 120
	};
	const at = (column: number, row: number): Place => ({ "x": (column + 0.5) * 64 * FP, "y": (row + 0.5) * 64 * FP });
	const starts = [
		at(1, 1),
		at(900, 900)
	];
	const theirs = new OwnSide(starts, limits);
	const mine = new OwnSide([
		at(12, 1)
	], limits);
	let time = 0;
	const clock = {
		"now": () => time,
		"real": () => time,
		"speed": () => 1
	};
	const seen = new OtherSide(starts, limits, mine, clock);

	// a check, with what's shown passed through `tell` by one who may leave some out
	async function look(tell = (shown: Shown) => shown) {
		time += CHECK * TICK;
		theirs.advance(CHECK * TICK);
		mine.advance(CHECK * TICK);

		const asked = await seen.hearSealed(await theirs.answerLook("me", seen.look()));

		return asked === undefined
			? undefined
			: seen.hearShown(tell(await theirs.answerSeen("me", asked, 1)));
	}

	// a match long begun is caught up with, and what was done in it is still held to what was sealed
	theirs.send([0], at(3, 1), 120);

	for (let gone = 0; gone < 100; gone += 1) {
		theirs.advance(1000);
	}

	while (await look() === undefined) {
		assert.deepEqual(seen.places(), [undefined, undefined]);
	}

	assert.deepEqual(seen.places(), [undefined, undefined]);

	// one whose time goes twice as fast as the match's is caught, though nothing it does is too fast in its own
	const hurried = new OwnSide([at(900, 1)], limits);
	const watched = new OtherSide([at(900, 1)], limits, mine, clock);

	for (let check = 0; check < 40; check += 1) {
		time += CHECK * TICK;
		hurried.advance((check < 20
			? 1
			: 2) * CHECK * TICK);

		const look = watched.look();

		if (look !== undefined) {
			await watched.hearSealed(await hurried.answerLook("me", look));
		}

		assert.ok(check >= 20 || watched.fault === undefined);
	}

	assert.equal(watched.fault, "its time goes faster than the clock");

	// at 8 times the speed an answer has as long as ever to come, and one that's a second late is no sign of cheating
	const fast = { ...clock, "real": () => time / 8, "speed": () => 8 };
	const honest = new OwnSide([at(900, 1)], limits);
	const waited = new OtherSide([at(900, 1)], limits, mine, fast);

	for (const late of [0, 0, 0, 1000, 0, 0]) {
		time += 2000 * 8;
		honest.advance(2000 * 8);

		const sealed = await honest.answerLook("me", waited.look());

		time += late * 8;
		honest.advance(late * 8);
		assert.equal(waited.look(), undefined);
		await waited.hearSealed(sealed);
	}

	assert.equal(waited.fault, undefined);

	// it walks through what's in sight, and its page doesn't say so
	theirs.send([0], at(10, 1), 120);

	for (let check = 0; check < 20; check += 1) {
		await look((shown) => ({ ...shown, "units": [] }));
	}

	assert.equal(seen.fault, undefined);

	// once it's shown, what it did says where it had been
	assert.deepEqual(await look(), { "came": [], "went": [] });
	assert.match(seen.fault, /was in sight before/);
}
