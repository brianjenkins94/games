import type { Key, Known, Limits } from "./history";
import type { Body, Move, Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { addSeal, CHECK, follow, keyFor, makeKey, seal } from "./history";
import { makeSecret, multiply, pointOf } from "./sight";
import { distance, FP, run, TICK } from "./simulation";
import { Ways } from "./way";

const LOOK_AGAIN = 2000;
// How many checks one message seals, for one who joins a match long begun.
const AT_ONCE = 200;
// How many checks a side may be ahead of the clock, as messages come unevenly.
const AHEAD = 8;
const PADDED_TO = 64;

// The four that cross for each check, a look first.
export interface Look { "have": number; "known": number[] }

export interface Sealed { "first": number; "latest": number; "seals": string[][]; "asked"?: string[] }

export interface Seen { "check": number; "asked": string[]; "lit": string[] }

export interface Shown { "check": number; "units": { "unit": number; "moves": Move[]; "keys": Key[] }[] }

// Every move and key from the start, as any of it may have to be shown. Its way is what's left of where it was sent, and
// each part of it is a move once it's begun.
interface Own { "body": Body; "before": Place; "checked": Place; "moves": Move[]; "keys": Key[]; "way": Place[]; "speed": number }

export interface OwnState { "tick": number; "units": Own[] }

export interface OtherState { "heardAt": number; "latest": number; "ahead": number; "have": number; "units": Known[] }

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
	private readonly asking = new Map<string, { "check": number; "known": number[]; "secret": CryptoKey }>();
	private readonly limits: Limits;
	private readonly units: Own[];
	private readonly ways: Ways;
	private over = 0;
	private sealedTo = 0;
	private tick = 0;

	constructor(starts: Place[], limits: Limits, state?: OwnState) {
		this.limits = limits;
		this.ways = new Ways(limits.ground);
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

	advance(elapsed: number) {
		this.over += elapsed / TICK;

		while (this.over >= 1) {
			this.over -= 1;
			this.tick += 1;

			for (const unit of this.units) {
				unit.before = unit.body;

				if (unit.body.move === undefined && unit.way.length > 0) {
					unit.moves.push({
						"at": this.tick,
						...unit.way.shift(),
						"speed": unit.speed
					});
				}

				unit.body = run(unit.body, unit.moves.slice(-1).filter(({ at }) => at === this.tick), this.tick - 1, this.tick);

				if (this.tick % CHECK === 0) {
					unit.checked = unit.body;
				}
			}
		}
	}

	send(unit: number, place: Place, speed: number) {
		const sent = this.units[unit];
		const { x, y } = sent.body;

		// (it stops what it was doing, to begin on the way at the next tick)
		sent.body = { "x": x, "y": y };
		sent.speed = speed;
		sent.way = this.ways.find(sent.body, place);
	}

	places(): Place[] {
		return this.units.map(({ body }) => body);
	}

	// (a tick behind, on the way from the last to this one)
	drawn(): Place[] {
		return this.units.map(({ before, body }) => ({ "x": before.x + (body.x - before.x) * this.over, "y": before.y + (body.y - before.y) * this.over }));
	}

	async answerLook(who: string, { have, known }: Look): Promise<Sealed> {
		const { latest } = this;
		const last = Math.min(latest, have + AT_ONCE);
		// (before anything's waited for, as they go on moving)
		const tiles = this.units.map(({ checked }) => this.limits.ground.tileAt(checked).join(" "));
		const seals: string[][] = [];

		this.sealedTo = Math.max(this.sealedTo, last);

		for (let check = have + 1; check <= last; check += 1) {
			seals.push(await Promise.all(this.units.map(async ({ keys, moves }) => seal(keyFor(keys, check), check, moves))));
		}

		const answer = { "first": have + 1, "latest": latest, "seals": seals };

		if (last !== latest) {
			return answer;
		}

		const secret = await makeSecret();

		this.asking.set(who, { "check": latest, "known": known, "secret": secret });

		return { ...answer, "asked": await multiply(secret, await Promise.all(tiles.map(pointOf))) };
	}

	async answerSeen(who: string, { check, asked, lit }: Seen, eyes: number): Promise<Shown | undefined> {
		const asking = this.asking.get(who);

		if (asking?.check !== check || asked.length !== this.units.length || lit.length > mostTilesSeen(eyes, this.limits)) {
			return undefined;
		}

		this.asking.delete(who);

		const both = new Set(await multiply(asking.secret, lit));
		const shown: Shown = { "check": check, "units": [] };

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
	private readonly now: () => number;
	private readonly own: OwnSide;
	private readonly units: Known[];
	private asked: { "check": number; "eyes": Place[] } | undefined;
	private ahead = Infinity;
	private have = 0;
	private heardAt: number;
	private latest = 0;
	private lookedAt = -Infinity;
	private shown = {
		"at": 0,
		"units": new Set<number>()
	};

	private waiting = false;

	constructor(starts: Place[], limits: Limits, own: OwnSide, now: () => number, state?: OtherState) {
		this.limits = limits;
		this.now = now;
		this.own = own;
		this.heardAt = state?.heardAt ?? now();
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
		const since = this.now() - this.lookedAt;

		if (since < (this.waiting
			? LOOK_AGAIN
			: CHECK * TICK)) {
			return undefined;
		}

		this.lookedAt = this.now();
		this.waiting = true;
		this.asked = undefined;

		return {
			"have": this.have,
			"known": this.units.map(({ check }) => check)
		};
	}

	async hearSealed({ first, latest, seals, asked }: Sealed): Promise<Seen | undefined> {
		if (first !== this.have + 1 || !Number.isSafeInteger(latest) || latest < this.latest || this.have + seals.length > latest || seals.some((each) => each.length !== this.units.length)) {
			return undefined;
		}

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

		this.asked = { "check": latest, "eyes": eyes };

		// (in an order that says nothing of which tile is which)
		return {
			"check": latest,
			"asked": answered,
			"lit": lit.sort()
		};
	}

	async hearShown({ check, units }: Shown): Promise<{ "came": number[]; "went": number[] } | undefined> {
		if (this.asked?.check !== check) {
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
			"at": this.now(),
			"units": now
		};
		this.waiting = false;

		return {
			"came": [...now].filter((unit) => !before.has(unit)),
			"went": [...before].filter((unit) => !now.has(unit))
		};
	}

	// Where each is now, or nothing for one out of sight.
	places(): (Place | undefined)[] {
		const { at, units } = this.shown;
		const since = Math.min(this.now() - at, LOOK_AGAIN) / TICK;

		return this.units.map(({ body }, unit) => (units.has(unit)
			? run(body, [], 0, Math.floor(since))
			: undefined));
	}

	private keepTime(latest: number) {
		const now = this.now();

		this.ahead = Math.min(this.ahead, AHEAD) + (now - this.heardAt) / (CHECK * TICK);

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
	const seen = new OtherSide(starts, limits, mine, () => time);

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
	theirs.send(0, at(3, 1), 120);

	for (let gone = 0; gone < 100; gone += 1) {
		theirs.advance(1000);
	}

	while (await look() === undefined) {
		assert.deepEqual(seen.places(), [undefined, undefined]);
	}

	assert.deepEqual(seen.places(), [undefined, undefined]);

	// it walks through what's in sight, and its page doesn't say so
	theirs.send(0, at(10, 1), 120);

	for (let check = 0; check < 20; check += 1) {
		await look((shown) => ({ ...shown, "units": [] }));
	}

	assert.equal(seen.fault, undefined);

	// once it's shown, what it did says where it had been
	assert.deepEqual(await look(), { "came": [], "went": [] });
	assert.match(seen.fault, /was in sight before/);
}
