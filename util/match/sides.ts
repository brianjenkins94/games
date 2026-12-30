import type { Near } from "./border";
import type { Deed, Key, Known, Life, Limits, Made } from "./history";
import type { Body, Move, Place } from "./simulation";
import type { Unit } from "./units";
import type { Eye, Site } from "./works";
import { isEntry } from "@brianjenkins94/util/env";
import { bordersOf, isWithin, TOUCHING } from "./border";
import { eachTileSeen, Explored } from "./explored";
import { addSeal, CHECK, checkOf, finishedAt, follow, isThere, keyFor, lifeAtStart, livesOf, makeKey, named, seal, ticksToMake } from "./history";
import { March } from "./march";
import { gap } from "./shape";
import { makeCover, makeSecret, multiply, pointOf } from "./sight";
import { distance, FP, run, SPEEDS, TICK } from "./simulation";
import { Units } from "./units";
import { isClear, nearOf, OUT, overlap, tilesOut, Works } from "./works";

// How long an answer may take, in milliseconds.
const LOOK_AGAIN = 2000;
// How much of the time lost waiting for the other is made up, in ticks.
const MADE_UP = 20;
// How many checks one message seals, for one who joins a match long begun.
const AT_ONCE = 200;

// How far up a building is, from 0 up to 1, and what it's making, the first of them so far along.
export interface Progress { "part": number; "queue"?: string[]; "made"?: number; "rally"?: Place }

const PADDED_TO = 64;
// How many a side has isn't said: its numbers are sealed and asked about with some that nobody has, 16 in all, or twice as
// many, and so on.
const FEWEST = 16;
// (and as many as this, at most)
const MOST_NUMBERS = 1024;

// The four that cross for each check, a look first. Each says which look it's of, or what's shown for one could be taken
// for another's.
export interface Look { "look": string; "check": number; "have": number; "known": number[] }

export interface Sealed { "look": string; "check": number; "first": number; "latest": number; "seals": string[][]; "asked"?: string[] }

export interface Seen { "look": string; "check": number; "asked": string[]; "lit": string[] }

// One that isn't in sight is told of for one that is, which it made.
export interface Shown { "look": string; "check": number; "units": { "unit": number; "deeds": Deed[]; "keys": Key[]; "isBehind"?: boolean }[] }

// (its units as each of the last two turns ended, by its check, and the keys of numbers nobody has had)
export interface OwnState { "tick": number; "units": Unit[]; "ended": [check: number, units: (Near | null)[]][]; "spare": string[] }

export interface OtherState { "heardAt": number; "have": number; "units": Known[] }

// Where one was when the match began, and what it is, which everyone knows.
export interface Start extends Place { "kind": string }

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

const mostTilesSeen = (count: number, { kinds }: Limits) => count * Math.max(...Object.values(kinds).map(({ sight }) => (2 * sight + 1) ** 2)) + PADDED_TO;

const padded = (count: number) => Math.max(FEWEST, 2 ** Math.ceil(Math.log2(Math.max(1, count))));

// This player's units: only this page has where they are. It plays a turn at once, when what's drawn has caught up with the
// last, so there's a turn's time to be shown what the others have in sight.
export class OwnSide {
	// (who asked about a check it hasn't come to)
	readonly early = new Map<string, Look>();

	private readonly asking = new Map<string, { "look": string; "check": number; "known": number[]; "uncover": CryptoKey }>();
	private readonly explored: Explored;
	private readonly limits: Limits;
	private readonly march: March;
	private readonly spare: string[];
	private readonly starts: Life[];
	private readonly units: Units;
	private readonly works: Works;
	private readonly ended: Map<number, (Near | undefined)[]>;
	private inSight: { "tick": number; "tiles": Set<string> } | undefined;
	private sealedTo = 0;
	private tick = 0;
	// What time it should be, in ticks, and where its units were at each of the last turn's.
	private time: number;
	private trail: (Place | undefined)[][];

	constructor(starts: Start[], limits: Limits, state?: OwnState) {
		this.limits = limits;
		this.tick = state?.tick ?? 0;
		this.spare = state?.spare ?? [];
		this.starts = starts.map((start) => lifeAtStart(start, limits.kinds));
		this.units = new Units(state?.units ?? this.starts.map((life, number) => ({
			"life": { ...life },
			"body": { "x": life.x, "y": life.y },
			"deeds": [],
			"keys": [
				{
					"from": 1,
					"key": this.spareKey(number)
				}
			],
			"way": [],
			"speed": 0
		})), limits.kinds);
		this.explored = new Explored(limits.ground);

		for (const { life, moves } of this.lives.flat()) {
			this.explored.seeAlong(life, moves, life.at, life.gone ?? this.tick, limits.kinds[life.kind].sight);
		}

		const known = { ...limits, "ground": this.explored.ground };

		this.march = new March(known, this.units);
		this.works = new Works(known, this.units, this.march, (column, row) => this.seenAt(column, row) === "now", (number) => this.spareKey(number));
		this.sealedTo = this.latest;
		this.ended = new Map(state?.ended.map(([check, units]) => [
			check,
			units.map((unit) => unit ?? undefined)
		]) ?? [
			[
				0,
				this.byNumber()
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
			"ended": [...this.ended].map(([check, units]) => [
				check,
				units.map((unit) => unit ?? null)
			]),
			"spare": this.spare
		};
	}

	// Everyone who has been in each number, and where they went.
	get lives(): ReturnType<typeof livesOf>[] {
		return this.units.records().map(({ deeds }, number) => livesOf(deeds, this.starts[number]));
	}

	// What's to be marked out as the next turn ends.
	get marks(): Site[] {
		return this.works.marks;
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

	// With who's in sight of the others', and their buildings that have been.
	startTurn(others: Near[] = [], buildings: Near[] = others.filter(({ site }) => site?.up !== undefined)) {
		this.works.startTurn(this.tick + 1, others, buildings, this.eyes());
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

	playTurn(others?: Near[], buildings?: Near[]) {
		this.startTurn(others, buildings);

		for (let tick = 0; tick < CHECK; tick += 1) {
			this.step();
		}
	}

	// The others went on without it, so it stood still until the turn they're at.
	catchUp(latest: number) {
		for (const unit of this.units.entities) {
			const { x, y, move } = this.units.bodyOf(unit);

			if (move !== undefined) {
				this.units.history.deeds[unit].push({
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
	//
	// A building sends those it makes there.
	send(units: number[], place: Place, how: { "isNext"?: boolean; "speed"?: number } = {}) {
		const { buildings, entities, numbered, training } = this.units;
		const sent = units.map((unit) => numbered[unit]);

		for (const building of sent.filter((each) => buildings.includes(each))) {
			training[building].rally = place;
		}

		this.march.send(sent.filter((each) => entities.includes(each)), place, how);
	}

	stop(units: number[]) {
		this.march.stop(units.map((unit) => this.units.numbered[unit]).filter((each) => this.units.entities.includes(each)));
	}

	siteAt(kind: string, place: Place) {
		return this.works.siteAt(kind, place);
	}

	build(kind: string, place: Place): boolean {
		return this.works.build(kind, place);
	}

	train(buildings: number[], kind: string) {
		for (const building of this.buildingsOf(buildings)) {
			this.works.train(building, kind, this.tick);
		}
	}

	cancel(buildings: number[], index?: number) {
		for (const building of this.buildingsOf(buildings)) {
			this.works.cancel(building, this.tick, index);
		}
	}

	private buildingsOf(numbers: number[]): number[] {
		return numbers.map((number) => this.units.numbered[number]).filter((each) => this.units.buildings.includes(each));
	}

	// How far along each is, from 0 up to 1, with what it's making and how far along that is.
	progressOf(number: number): Progress | undefined {
		const entity = this.units.numbered[number];

		if (!this.units.buildings.includes(entity)) {
			return undefined;
		}

		const { kinds } = this.limits;
		const { queue, rally, spent } = this.units.training[entity];

		return {
			"part": partOf(this.units.life[entity], this.limits, this.drawnAt),
			"queue": queue,
			"made": queue.length === 0
				? 0
				: spent / Math.max(1, ticksToMake(kinds[queue[0]])),
			"rally": rally
		};
	}

	// Whoever's there now, by number, and when they were made, as another may have the number after them.
	whoIs(number: number): { "at": number; "kind": string } | undefined {
		const life = this.units.life[this.units.numbered[number]];

		return isThere(life)
			? { "at": life.at, "kind": life.kind }
			: undefined;
	}

	near(): Near[] {
		return this.byNumber().filter((unit) => unit !== undefined);
	}

	private byNumber(): (Near | undefined)[] {
		return this.units.numbered.map((entity) => (isThere(this.units.life[entity])
			? this.works.near(entity)
			: undefined));
	}

	nearAt(check: number): Near[] {
		return (this.ended.get(check) ?? []).filter((unit) => unit !== undefined);
	}

	// Where each is, by its number.
	places(): (Place | undefined)[] {
		return this.units.numbered.map((entity) => (isThere(this.units.life[entity])
			? this.units.placeOf(entity)
			: undefined));
	}

	eyes(): Eye[] {
		return [
			...this.units.entities,
			...this.units.buildings
		].map((unit) => ({
			...this.units.placeOf(unit),
			"sight": this.limits.kinds[this.units.kind[unit]].sight
		}));
	}

	drawn(): (Place | undefined)[] {
		const at = Math.max(0, this.trail.length - 1 - (this.tick - this.drawnAt));
		const [from, to] = [
			Math.floor(at),
			Math.ceil(at)
		].map((index) => this.trail[index]);

		// (one that's just come to be is where it is)
		return to.map(function(there, unit) {
			const { x, y } = from[unit] ?? there ?? {};

			return there === undefined
				? undefined
				: { "x": x + (there.x - x) * (at % 1), "y": y + (there.y - y) * (at % 1) };
		});
	}

	// Whether it sees a tile, or has before.
	seenAt(column: number, row: number): "before" | "now" | undefined {
		if (this.inSight?.tick !== this.tick) {
			this.inSight = {
				"tick": this.tick,
				"tiles": new Set(tilesSeen(this.eyes(), this.limits))
			};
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
		if (!Number.isSafeInteger(check) || !Number.isSafeInteger(have) || have < 0 || !Array.isArray(known) || known.length > padded(this.units.numbered.length) || this.asking.get(who)?.look === look) {
			return undefined;
		}

		const { latest } = this;

		if (check > latest) {
			this.early.set(who, asked);

			return undefined;
		}

		const last = Math.min(check, have + AT_ONCE);
		// (before anything's waited for, as they go on moving. None, for one so far behind that they went on without it)
		const tiles = this.tilesAt(check, who, known);
		const seals: string[][] = [];
		const { deeds, keys } = this.units.history;
		const { numbered } = this.units;
		// (as they were, as another may come to have a number meanwhile)
		const entities = [...numbered];

		this.sealedTo = Math.max(this.sealedTo, last);

		for (let each = have + 1; each <= last; each += 1) {
			const count = padded(this.countAt(each));

			seals.push(await Promise.all(Array.from({ "length": count }, async (_, number) => (entities[number] === undefined
				? seal(this.spareKey(number), each, [])
				: seal(keyFor(keys[entities[number]], each), each, deeds[entities[number]])))));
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

	// (`count` is how many numbers the other side has, nobody's among them)
	async answerSeen(who: string, { check, asked, lit, look }: Seen, count: number): Promise<Shown | undefined> {
		const asking = this.asking.get(who);

		if (asking === undefined || asking.look !== look || asking.check !== check || asked.length !== padded(this.countAt(check)) || lit.length > mostTilesSeen(count, this.limits)) {
			return undefined;
		}

		this.asking.delete(who);

		const both = new Set(lit);
		const uncovered = await multiply(asking.uncover, asked);
		const shown: Shown = { "look": look, "check": check, "units": [] };

		const { history, life, numbered, seenBy } = this.units;
		const seen = numbered.map((_, number) => number).filter((number) => both.has(uncovered[number]));
		const isTold = (number: number, at: number) => (asking.known[number] ?? 0) >= checkOf(at);
		// Whoever made one that's new to them is shown to have been there.
		const behind = seen.map((number) => life[numbered[number]]).filter(({ by, at }) => by !== undefined && !isTold(by, at)).map(({ by }) => by);

		for (const number of new Set([
			...behind,
			...seen
		])) {
			const entity = numbered[number];
			const known = asking.known[number] ?? 0;
			const keys = history.keys[entity];

			shown.units.push({
				"unit": number,
				"deeds": history.deeds[entity].filter(({ at }) => at > known * CHECK && at <= check * CHECK),
				"keys": keys.filter(({ from }, index) => from <= check && (keys[index + 1]?.from ?? Infinity) > known + 1),
				"isBehind": !seen.includes(number)
			});

			// What it does from here on is sealed with a key it hasn't given.
			keys.push({
				"from": Math.max(check, this.sealedTo) + 1,
				"key": makeKey()
			});

			if (!seenBy[entity].includes(who)) {
				seenBy[entity].push(who);
			}
		}

		return shown;
	}

	// The tile each number was in as a turn ended. One that's gone is where it was, for whoever was shown it and hasn't been
	// told, and nobody's is nowhere.
	private tilesAt(check: number, who: string, known: number[]): string[] | undefined {
		const { life, numbered, seenBy } = this.units;
		const ended = this.ended.get(check);

		for (const [number, entity] of numbered.entries()) {
			if (life[entity].gone <= (known[number] ?? 0) * CHECK) {
				seenBy[entity] = seenBy[entity].filter((each) => each !== who);
			}
		}

		return ended === undefined
			? undefined
			: Array.from({
					"length": padded(this.countAt(check))
				}, (_, number) => {
					const entity = numbered[number];
					const place = ended[number] ?? (seenBy[entity]?.includes(who)
						? this.units.placeOf(entity)
						: undefined);

					return place === undefined
						? `nobody ${String(number)}`
						: this.limits.ground.tileAt(place).join(" ");
				});
	}

	// How many numbers had been anyone's by then.
	private countAt(check: number): number {
		return this.units.numbered.filter((entity, number) => this.starts[number] !== undefined || this.units.history.deeds[entity][0].at <= check * CHECK).length;
	}

	private spareKey(number: number): string {
		while (this.spare.length <= number) {
			this.spare.push(makeKey());
		}

		return this.spare[number];
	}

	// (once a turn, as it's seen further off than anyone goes in one)
	private explore() {
		const { ground, kinds } = this.limits;
		const { kind, life, numbered } = this.units;
		const before = this.ended.get(this.latest - 1);
		const blocks = this.places().flatMap((place, number) => {
			const was = before?.[number];

			return place === undefined || (was !== undefined && life[numbered[number]].at < this.tick - CHECK && ground.tileAt(place).join(" ") === ground.tileAt(was).join(" "))
				? []
				: this.explored.see(ground.tileAt(place), kinds[kind[numbered[number]]].sight);
		});

		if (blocks.length > 0) {
			this.march.learn(blocks);
		}
	}

	private end() {
		this.explore();
		this.works.endTurn(this.tick);
		this.inSight = undefined;
		this.explore();
		this.ended.set(this.latest, this.byNumber());

		for (const check of this.ended.keys()) {
			if (check < this.latest - 1) {
				this.ended.delete(check);
			}
		}
	}
}

const partOf = ({ kind, up = Infinity }: Life, { kinds }: Limits, tick: number) => Math.min(1, Math.max(0, tick - up + 1) / Math.max(1, ticksToMake(kinds[kind])));

// Another player's units and buildings, as far as this one has been shown them, each by its number.
export class OtherSide {
	fault: string | undefined;

	private readonly limits: Limits;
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
		this.limits = limits;
		this.now = now;
		this.own = own;
		this.heardAt = state?.heardAt ?? now();
		this.have = state?.have ?? 0;
		this.units = state?.units ?? Array.from({
			"length": padded(starts.length)
		}, (_, number) => (starts[number] === undefined
			? { "check": 0, "seals": "" }
			: {
					"check": 0,
					"seals": "",
					"life": lifeAtStart(starts[number], limits.kinds),
					"body": { "x": starts[number].x, "y": starts[number].y }
				}));
	}

	// How many numbers it has, nobody's among them.
	get count(): number {
		return this.units.length;
	}

	// Its buildings that have been in sight, and weren't gone when last looked at.
	get buildings(): Near[] {
		return this.units.filter(({ isSeen, life }) => isSeen === true && isThere(life) && life.up !== undefined && this.limits.kinds[life.kind].size !== undefined).map(({ body, life }) => nearOf(body, life, this.limits.kinds));
	}

	whoIs(number: number): { "at": number; "kind": string } | undefined {
		const { life } = this.units[number];

		return isThere(life)
			? { "at": life.at, "kind": life.kind }
			: undefined;
	}

	// (what a building makes is its own side's to know)
	progressOf(number: number): Progress | undefined {
		const { life } = this.units[number];

		return isThere(life) && this.limits.kinds[life.kind].size !== undefined
			? {
					"part": partOf(life, this.limits, this.own.drawnAt)
				}
			: undefined;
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
		if (look === undefined || look !== this.looking?.look || check !== this.looking.check || check !== this.own.latest || first !== this.have + 1 || !Number.isSafeInteger(latest) || latest < check || this.have + seals.length > check || seals.some((each, index) => each.length < (seals[index - 1]?.length ?? this.units.length) || each.length > MOST_NUMBERS)) {
			return undefined;
		}

		// (so one that comes twice is let by)
		this.looking = { "look": "", "check": check };

		const isLeft = this.isLeftBehind(latest);

		this.heardAt = this.now();

		for (const [index, each] of seals.entries()) {
			while (this.units.length < each.length) {
				this.units.push({ "check": this.have + index, "seals": "" });
			}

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

		const told = new Set<number>();

		for (const { deeds, isBehind, keys, unit } of units) {
			const known = this.units[unit];

			if (known !== undefined && !told.has(unit)) {
				const from = known.body;
				const wasInSight = isInStep && before.units.has(unit);
				const { body, life, "fault": lie } = await follow(known, { "deeds": deeds, "keys": keys }, check, this.limits, {
					"onCheck": (each, place) => (each < check && this.looked.get(each)?.some((eye) => inSight(eye, place, this.limits)) === true
						? "it was in sight before, and wasn't shown"
						: undefined),
					"onMade": (made) => this.faultOfMade(made)
				});
				const path = lie === undefined && wasInSight && isThere(life)
					? this.pathOf(from, livesOf(deeds, known.life).at(-1).moves, check)
					: undefined;
				const fault = lie ?? (path === undefined || this.keepsToItsPart(known.life, from, path, check)
					? this.faultOfPlace(life, body, check)
					: "it went onto ground that wasn't its own");

				told.add(unit);

				if (fault === undefined) {
					this.paths.set(unit, path === undefined
						? {
								"from": check * CHECK,
								"places": [body]
							}
						: { "from": (check - 1) * CHECK, "places": path });
					known.body = body;
					known.life = life;
					known.check = check;
					known.seals = "";
					known.isSeen = isThere(life) && (isBehind !== true || (known.isSeen === true && known.life.at === life.at));

					if (isThere(life) && isBehind !== true) {
						now.add(unit);
					}
				} else {
					this.fault ??= `unit ${String(unit + 1)}: ${fault}`;
				}
			}
		}

		// (a building doesn't move, so it's still there to be shown, or to be shown gone)
		for (const [unit, { body, isSeen, life }] of this.units.entries()) {
			if (isSeen === true && !told.has(unit) && this.limits.kinds[life.kind].size !== undefined && eyes.some((eye) => inSight(eye, body, this.limits))) {
				this.fault ??= `unit ${String(unit + 1)}: it's in sight, and wasn't shown`;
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
			const { body, life } = this.units[unit];

			return nearOf({
				"x": body.x,
				"y": body.y,
				"move": isGone
					? undefined
					: body.move
			}, life, this.limits.kinds);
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
	private keepsToItsPart(life: Life, from: Body, path: Place[], check: number): boolean {
		const borders = bordersOf(nearOf(from, life, this.limits.kinds), this.own.nearAt(check - 1));

		return path.every(({ x, y }) => isWithin(borders, x - from.x, y - from.y));
	}

	// One that's made comes out by a building that was finished in time to make it, after the last it's known to have made.
	private faultOfMade({ at, by, kind, x, y }: Made): string | undefined {
		const { ground, kinds } = this.limits;

		if (kinds[kind].size !== undefined) {
			return undefined;
		}

		const { body, life } = this.units[by] ?? {};

		if (!isThere(life) || kinds[life.kind].trains?.includes(kind) !== true) {
			return `nothing there makes ${named(kind)}`;
		}

		// (each has its time to itself, whichever of two is told of first)
		const isInTime = at - finishedAt(life, kinds[life.kind]) >= ticksToMake(kinds[kind]) && this.units.filter((each) => each.life?.by === by).every(({ "life": other }) => (other.at < at
			? at - other.at >= ticksToMake(kinds[kind])
			: other.at - at >= ticksToMake(kinds[other.kind])));

		return !isInTime
			? `it was made in less time than ${named(kind)} takes`
			: tilesOut(ground, body, kinds[life.kind].size, { "x": x, "y": y }) > OUT
				? "it came out too far from where it was made"
				: undefined;
	}

	// Whether it's where this side's own were. (they'd have seen it as it was made, so only the last turn is to be looked at)
	private faultOfPlace(life: Life | undefined, body: Body, check: number): string | undefined {
		const { ground, kinds } = this.limits;

		if (!isThere(life)) {
			return undefined;
		}

		const it = nearOf(body, life, kinds);

		if (it.site === undefined) {
			return life.at === check * CHECK && life.at > 0 && this.own.nearAt(check).some((each) => gap(each, it) < -TOUCHING)
				? "it was made where another stood"
				: undefined;
		}

		if (life.up === (check - 1) * CHECK + 1 && !isClear(it, this.own.nearAt(check - 1))) {
			return "it went up with someone on its ground";
		}

		return life.at <= (check - 1) * CHECK && this.own.nearAt(check - 1).some((each) => each.site !== undefined && each.site.at <= life.at && overlap(each, it, ground.tile))
			? "it's where another's was first"
			: undefined;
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
	const { shapeOfBuilding } = await import("./ground");

	const limits = {
		"ground": new Ground({ "height": 1000, "tilewidth": 64, "width": 1000 }, () => false),
		"kinds": {
			"walker": {
				"speed": 120,
				"sight": 4,
				"shape": octagon(64),
				"time": 2
			},
			"lookout": {
				"speed": 120,
				"sight": 9,
				"shape": octagon(64)
			},
			"farm": {
				"speed": 0,
				"sight": 4,
				"size": 2,
				"shape": shapeOfBuilding(2),
				"time": 1
			},
			"barracks": {
				"speed": 0,
				"sight": 5,
				"size": 3,
				"shape": shapeOfBuilding(3),
				"time": 2,
				"trains": ["walker"]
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
			: seen.hearShown(tell(await theirs.answerSeen("me", asked, 16)));
	}

	// one who comes to a match long begun starts from where it is, and what was done in it is still held to what was sealed
	theirs.send([0], at(3, 1), { "speed": 120 });

	for (let turn = 0; turn < 400; turn += 1) {
		theirs.playTurn();
	}

	while (await ask() === undefined) {
		assert.ok(seen.places().every((place) => place === undefined));
	}

	assert.equal(mine.latest, 400);
	assert.ok(seen.places().every((place) => place === undefined));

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
		await taken.hearShown(await takes.answerSeen("me", await taken.hearSealed(await takes.answerLook("me", taken.look())), 16));
		time += CHECK * TICK;
		takes.playTurn();
		holds.playTurn(taken.near());
	}

	await taken.hearShown(await takes.answerSeen("me", await taken.hearSealed(await takes.answerLook("me", taken.look())), 16));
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

		assert.deepEqual((await found.hearShown(await post.answerSeen("me", asked, 16))).came, came);
	}

	// what's built and trained in sight of another is held to how long it takes, where it can be and who was first
	const held = async (kinds: object, orders: (side: OwnSide, turn: number) => void, { building, tell = (shown) => shown }: { "building"?: Start; "tell"?: (shown: Shown, turn: number) => Shown } = {}) => {
		const made = [
			at(8, 5, "barracks"),
			at(8, 9)
		];
		const own = [
			at(11, 5, "lookout"),
			...building === undefined
				? []
				: [building]
		];
		const builder = new OwnSide(made, {
			...limits,
			"kinds": {
				...limits.kinds,
				...kinds
			}
		});
		const guard = new OwnSide(own, limits);
		const [guarded, watching] = [
			new OtherSide(own, limits, builder, now),
			new OtherSide(made, limits, guard, now)
		];

		for (let turn = 0; turn < 40; turn += 1) {
			for (const [asker, teller] of [
				[guarded, guard],
				[watching, builder]
			] as const) {
				const asked = await asker.hearSealed(await teller.answerLook("me", asker.look()));
				const shown = await teller.answerSeen("me", asked, asker.count);

				await asker.hearShown(asker === watching
					? tell(shown, turn)
					: shown);
			}

			time += CHECK * TICK;
			orders(builder, turn);
			builder.playTurn(kinds["blind"] === undefined
				? guarded.near()
				: []);
			guard.playTurn(watching.near());
		}

		return { "fault": watching.fault, "builder": builder, "watching": watching };
	};

	const { barracks, farm, walker } = limits.kinds;
	const farmAt = (column: number, row: number, on = 1) => function(side: OwnSide, turn: number) {
		if (turn === on) {
			side.build("farm", at(column, row));
		}
	};

	const trains = (side: OwnSide, turn: number) => {
		if (turn === 1) {
			side.train([0], "walker");
			side.train([0], "walker");
		}
	};

	const honest = await held({}, function(side, turn) {
		farmAt(11, 8)(side, turn);
		farmAt(11, 2)(side, turn);
		trains(side, turn);

		// (one called off as it goes up, and one of two that are trained)
		if (turn === 4) {
			side.cancel([3]);
			side.cancel([0], 1);
		}
	});

	assert.equal(honest.fault, undefined);
	assert.deepEqual([honest.builder.near().length, honest.watching.near().length], [4, 4]);
	assert.deepEqual(honest.builder.progressOf(0).queue, []);

	for (const [fault, cheats] of [
		[
			/unit 3: it was made in less time than a walker takes/,
			held({
				"walker": { ...walker, "time": 1 }
			}, trains)
		],
		[
			/unit 4: nothing there makes a walker/,
			held({
				"farm": {
					...farm,
					"trains": ["walker"]
				}
			}, function(side, turn) {
				farmAt(11, 8)(side, turn);
				side.train([2], "walker");
			})
		],
		[
			/unit 3: it went up with someone on its ground/,
			held({ "blind": barracks }, farmAt(11, 5))
		],
		[
			/unit 3: it's where another's was first/,
			held({ "blind": barracks }, farmAt(10, 8), {
				"building": at(11, 9, "farm")
			})
		],
		[
			/unit 1: it's in sight, and wasn't shown/,
			held({}, () => undefined, {
				"tell": (shown, turn) => (turn < 5
					? shown
					: {
							...shown,
							"units": shown.units.filter(({ unit }) => unit !== 0)
						})
			})
		]
	] as const) {
		assert.match((await cheats).fault ?? "nothing", fault);
	}
}
