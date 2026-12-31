import type { Near } from "./border";
import type { Ground } from "./ground";
import type { Life, Limits, Start } from "./history";
import type { Marched } from "./march";
import type { Order } from "./orders";
import type { Body, Move, Place } from "./simulation";
import type { Unit } from "./units";
import type { Eye, Site, Worked } from "./works";
import { isEntry } from "@brianjenkins94/util/env";
import { Explored, isSeen, tilesSeen } from "./explored";
import { CHECK, isThere, lifeAtStart, ticksToMake } from "./history";
import { March } from "./march";
import { FP, run, TICK } from "./simulation";
import { Units } from "./units";
import { nearOf, Works } from "./works";

// How much of the time lost waiting for the other is made up, in ticks.
const MADE_UP = 20;

// How far up a building is, from 0 up to 1, and what it's making, the first of them so far along.
export interface Progress { "part": number; "queue"?: string[]; "made"?: number; "rally"?: Place }

// All that what a side does next goes by, besides what it's told. One brought back from it goes on as it would have.
export interface OwnState {
	"tick": number;
	// Whether it stands still for a turn, as the others don't know of it yet.
	"waits": boolean;
	"units": Unit[];
	"march": Marched;
	"works": Worked;
	"explored": Record<number, string>;
}

// A player's units, as their page plays them, and the referee does too. A turn's played at once, when what's drawn has
// caught up with the last, so there's a turn's time to be told what it sees.
export class OwnSide {
	// As the last turn ended, before anything it has been told to do since.
	text: string;

	private readonly explored: Explored;
	private readonly limits: Limits;
	private readonly march: March;
	private readonly units: Units;
	private readonly works: Works;
	// Where each was as the last turn ended.
	private ended: (Place | undefined)[];
	private inSight: { "tick": number; "tiles": Set<number> } | undefined;
	private tick = 0;
	// What time it should be, in ticks, and where its units were at each of the last turn's.
	private time: number;
	private trail: (Place | undefined)[][];
	private waits: boolean;

	constructor(starts: Start[], limits: Limits, state?: OwnState) {
		this.limits = limits;
		this.tick = state?.tick ?? 0;
		this.waits = state?.waits ?? false;
		this.units = new Units(state?.units ?? starts.map((start) => ({
			"life": lifeAtStart(start, limits.kinds),
			"body": { "x": start.x, "y": start.y },
			"way": [],
			"speed": 0
		})), limits.kinds);
		this.explored = new Explored(limits.ground, state?.explored);

		const known = { ...limits, "ground": this.explored.ground };

		for (const building of [
			...this.units.buildings.filter((each) => this.units.life[each].up !== undefined).map((each) => nearOf(this.units.bodyOf(each), this.units.life[each], limits.kinds)),
			...state?.works.theirs ?? []
		]) {
			known.ground.put(building);
		}

		this.march = new March(known, this.units, state?.march);
		this.works = new Works(known, this.units, this.march, (column, row) => this.seenAt(column, row) === "now", state?.works);
		this.ended = [];
		this.explore();
		this.ended = this.places();
		this.time = this.tick;
		this.trail = [
			this.places()
		];
		this.text = JSON.stringify(this.state);
	}

	get state(): OwnState {
		return {
			"tick": this.tick,
			"waits": this.waits,
			"units": this.units.records(),
			"march": this.march.state,
			"works": this.works.state,
			"explored": this.explored.state
		};
	}

	// As far as this side knows.
	get ground(): Ground {
		return this.explored.ground;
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

	// The tick it's drawn at.
	get drawnAt(): number {
		return Math.min(this.time, this.tick);
	}

	pass(elapsed: number) {
		this.time = Math.min(this.time + elapsed / TICK, this.tick + MADE_UP);
	}

	// One that's kept waiting makes up only some of it each time, or it'd be ahead of whoever it waits for from then on, and
	// be drawn a turn at once and then not at all until the next.
	letGo() {
		this.time = (this.time + this.tick) / 2;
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

	// (one that's held has nobody come out)
	step(isHeld = false) {
		this.tick += 1;
		this.march.step(this.tick);
		this.trail = [
			...this.trail,
			this.places()
		].slice(-CHECK - 1);

		if (this.tick % CHECK === 0) {
			this.end(isHeld);
		}
	}

	playTurn(others?: Near[], buildings?: Near[], isHeld = false) {
		if (this.waits) {
			this.comeTo(this.latest + 1);

			return;
		}

		this.startTurn(others, buildings);

		for (let tick = 0; tick < CHECK; tick += 1) {
			this.step(isHeld);
		}
	}

	// To the end of a turn that it did nothing in, nor in any before it since its last.
	comeTo(turn: number, waits = false) {
		this.tick = turn * CHECK;
		this.waits = waits;
		this.text = JSON.stringify(this.state);
	}

	// Whether there was anything to it.
	obey(order: Order): boolean {
		if ("build" in order) {
			return this.build(order.build, order.to);
		} else if ("send" in order) {
			this.send(order.send, order.to, { "isNext": order.isNext, "speed": order.speed });
		} else if ("stop" in order) {
			this.stop(order.stop);
		} else if ("train" in order) {
			this.train(order.train, order.kind);
		} else {
			this.cancel(order.cancel, order.index);
		}

		return true;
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

	// How many places one is still to go to, once it's where it's going.
	stepsLeft(number: number): number {
		return this.units.order.next[this.units.numbered[number]].length;
	}

	// Everyone it has had, by number, as they are, and where they were sent on in the last turn.
	all(): { "life": Life; "body": Body; "faces": number; "moves": Move[] }[] {
		const { faces, life, moves, numbered } = this.units;

		return numbered.map((entity) => ({
			"life": life[entity],
			"body": this.units.bodyOf(entity),
			"faces": faces[entity],
			"moves": moves[entity]
		}));
	}

	// Whoever's there now, by number.
	whoIs(number: number): { "at": number; "kind": string } | undefined {
		const life = this.units.life[this.units.numbered[number]];

		return isThere(life)
			? { "at": life.at, "kind": life.kind }
			: undefined;
	}

	facingOf(number: number): number {
		return this.units.faces[this.units.numbered[number]];
	}

	near(): Near[] {
		return this.units.numbered.filter((entity) => isThere(this.units.life[entity])).map((entity) => this.works.near(entity));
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
				"tiles": tilesSeen(this.eyes(), this.limits)
			};
		}

		return this.inSight.tiles.has(row * this.limits.ground.across + column)
			? "now"
			: this.explored.has(column, row)
				? "before"
				: undefined;
	}

	// (once a turn, as it's seen further off than anyone goes in one)
	private explore() {
		const { ground, kinds } = this.limits;
		const { kind, life, numbered } = this.units;
		const blocks = this.places().flatMap((place, number) => {
			const was = this.ended[number];

			return place === undefined || (was !== undefined && life[numbered[number]].at < this.tick - CHECK && ground.tileAt(place).join(" ") === ground.tileAt(was).join(" "))
				? []
				: this.explored.see(ground.tileAt(place), kinds[kind[numbered[number]]].sight);
		});

		if (blocks.length > 0) {
			this.march.learn(blocks);
		}
	}

	private end(isHeld: boolean) {
		this.explore();
		this.works.endTurn(this.tick, isHeld);
		this.inSight = undefined;
		this.explore();
		this.ended = this.places();
		this.text = JSON.stringify(this.state);
	}
}

const partOf = ({ kind, up = Infinity }: Life, { kinds }: Limits, tick: number) => Math.min(1, Math.max(0, tick - up + 1) / Math.max(1, ticksToMake(kinds[kind])));

interface Known { "life": Life; "body": Body; "faces"?: number; "isInSight": boolean; "wasSeen": boolean; "path": Place[] }

type OtherState = [number: number, known: Omit<Known, "path">][];

// Another's, by a number that's only for those who see it, or it'd say how many there are. One that was in sight as the turn
// began comes with where it was sent on in it.
export interface Shown { "unit": number; "life": Pick<Life, "at" | "kind" | "up">; "body": Body; "faces": number; "moves"?: Move[] }

// (their numbers are the referee's, so what a side does can't go by their order)
const byPlace = (one: Place, other: Place) => one.x - other.x || one.y - other.y;

// Another player's units and buildings, as far as this one has been told of them, each by its number.
export class OtherSide {
	private readonly limits: Limits;
	private readonly own: OwnSide;
	// The last turn it was told of.
	private toldAt = 0;
	private readonly units = new Map<number, Known>();

	constructor(starts: Start[], limits: Limits, own: OwnSide, state?: OtherState) {
		this.limits = limits;
		this.own = own;

		if (state !== undefined) {
			this.toldAt = own.latest;
			this.units = new Map(state.map(([number, known]) => [
				number,
				{ ...known, "path": [] }
			]));

			return;
		}

		for (const [number, start] of starts.entries()) {
			this.units.set(number, {
				"life": lifeAtStart(start, limits.kinds),
				"body": { "x": start.x, "y": start.y },
				"isInSight": false,
				"wasSeen": false,
				"path": []
			});
		}
	}

	get state(): OtherState {
		return [...this.units].map(([number, { path, ...known }]) => [number, known]);
	}

	isInSight(number: number): boolean {
		return this.units.get(number)?.isInSight === true;
	}

	// Its buildings that have been in sight, and weren't gone when last looked at.
	get buildings(): Near[] {
		return [
			...this.units.values()
		].filter(({ life, wasSeen }) => wasSeen && life.up !== undefined && this.limits.kinds[life.kind].size !== undefined).map(({ body, life }) => nearOf(body, life, this.limits.kinds)).sort(byPlace);
	}

	get numbers(): number[] {
		return [
			...this.units.keys()
		];
	}

	whoIs(number: number): { "at": number; "kind": string } | undefined {
		const { life } = this.units.get(number) ?? {};

		return life === undefined
			? undefined
			: { "at": life.at, "kind": life.kind };
	}

	facingOf(number: number): number | undefined {
		return this.units.get(number)?.faces;
	}

	// (what a building makes is its own side's to know)
	progressOf(number: number): Progress | undefined {
		const { life } = this.units.get(number) ?? {};

		return life !== undefined && this.limits.kinds[life.kind].size !== undefined
			? {
					"part": partOf(life, this.limits, this.own.drawnAt)
				}
			: undefined;
	}

	// All that's in sight as the turn that this side played last ended.
	hear(units: Shown[]): { "came": number[]; "went": number[] } {
		const wereInSight = this.inSight;
		const { latest } = this.own;
		const { ground, kinds } = this.limits;
		const seen = tilesSeen(this.own.eyes(), this.limits);

		this.toldAt = latest;

		for (const [number, known] of this.units) {
			known.isInSight = false;

			// (a building where it now sees none isn't there)
			if (known.wasSeen && kinds[known.life.kind].size !== undefined && isSeen(seen, nearOf(known.body, known.life, kinds), { "ground": ground })) {
				this.units.delete(number);
			}
		}

		for (const { body, faces, life, moves, unit } of units) {
			const path: Place[] = [];
			const before = this.units.get(unit)?.body;

			if (moves !== undefined && before !== undefined) {
				path.push(before);
				run(before, moves, (latest - 1) * CHECK, latest * CHECK, (_, { x, y }) => { path.push({ "x": x, "y": y }); });
			}

			this.units.set(unit, {
				// (where it was made is its own side's to know)
				"life": { ...life, "x": body.x, "y": body.y },
				"body": body,
				"faces": faces,
				"isInSight": true,
				"wasSeen": true,
				"path": path
			});
		}

		const { inSight } = this;

		return {
			"came": inSight.filter((number) => !wereInSight.includes(number)),
			"went": wereInSight.filter((number) => !inSight.includes(number))
		};
	}

	private get inSight(): number[] {
		return [...this.units].filter(([, { isInSight }]) => isInSight).map(([number]) => number);
	}

	// Those in sight, as the last turn ended.
	near(): Near[] {
		return this.inSight.map((number) => {
			const { body, life } = this.units.get(number);

			return nearOf(body, life, this.limits.kinds);
		}).sort(byPlace);
	}

	// Where one is at the tick this side is drawn at, or nothing for one out of sight. (until what it did next is told, it's
	// taken to go on as it was)
	placeOf(number: number): Place | undefined {
		const { body, isInSight, path } = this.units.get(number) ?? {};

		if (isInSight !== true) {
			return undefined;
		}

		// (as told, it's the turn's end that this side has just come to)
		const since = Math.floor(this.own.drawnAt) - this.toldAt * CHECK;

		return since <= 0
			? path[Math.max(0, path.length - 1 + since)] ?? body
			: run(body, [], 0, Math.min(CHECK, since));
	}
}

// One player's part of a match: their own side, and what they know of the others'. Their page plays it, and so does the
// referee. Given the same orders and told the same, the two are always the same.
export class Side {
	readonly own: OwnSide;
	readonly others = new Map<string, OtherSide>();
	// As the last turn that it was told what it saw in ended.
	text: string;

	constructor(team: string, starts: Record<string, Start[]>, limits: Limits, text?: string) {
		const { others, own }: { "own"?: OwnState; "others"?: Record<string, OtherState> } = JSON.parse(text ?? "{}");

		this.own = new OwnSide(starts[team], limits, own);

		for (const [each, start] of Object.entries(starts)) {
			if (each !== team) {
				this.others.set(each, new OtherSide(start, limits, this.own, others?.[each]));
			}
		}

		this.text = text ?? this.write();
	}

	// With what it was told as the last ended.
	startTurn() {
		this.own.startTurn(this.near(), this.buildings());
	}

	playTurn(isHeld = false) {
		this.own.playTurn(this.near(), this.buildings(), isHeld);
	}

	// What it sees of each, as the turn ended.
	hear(seen: Record<string, Shown[]>) {
		const changes = [...this.others].map(([team, other]) => ({
			"team": team,
			...other.hear(seen[team] ?? [])
		}));

		this.text = this.write();

		return changes;
	}

	comeTo(turn: number, waits: boolean) {
		this.own.comeTo(turn, waits);
		this.text = this.write();
	}

	near(): Near[] {
		return [
			...this.others.values()
		].flatMap((other) => other.near());
	}

	private buildings(): Near[] {
		return [
			...this.others.values()
		].flatMap((other) => other.buildings);
	}

	private write(): string {
		return `{"own":${this.own.text},"others":${JSON.stringify(Object.fromEntries([...this.others].map(([team, { state }]) => [team, state])))}}`;
	}
}

// What one player is to be told of another's side: what they see of it and no more, each by a name of its own.
export function shownTo({ others, own }: Side, team: string, theirs: OwnSide, limits: Limits, nameOf = (number: number) => number): Shown[] {
	const seen = tilesSeen(own.eyes(), limits);

	return [
		...theirs.all().entries()
	].filter(([, { body, life }]) => isThere(life) && isSeen(seen, nearOf(body, life, limits.kinds), limits)).map(([number, { body, faces, "life": { at, kind, up }, moves }]) => {
		const unit = nameOf(number);

		return {
			"unit": unit,
			"life": {
				"at": at,
				"kind": kind,
				"up": up
			},
			"body": body,
			"faces": faces,
			"moves": others.get(team).isInSight(unit)
				? moves
				: undefined
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Ground } = await import("./ground");
	const { octagon } = await import("./shape");

	const limits = {
		"ground": new Ground({ "height": 1000, "tilewidth": 32, "width": 1000 }, () => false),
		"kinds": {
			"walker": {
				"speed": 60,
				"sight": 4,
				"shape": octagon(32)
			}
		}
	};
	const starts = [
		{ "x": 5.5 * 32 * FP, "y": 5.5 * 32 * FP, "kind": "walker" }
	];
	const walked = new OwnSide(starts, limits);

	walked.send([0], { "x": 25.5 * 32 * FP, "y": 5.5 * 32 * FP });

	for (let turn = 0; turn < 50; turn += 1) {
		walked.playTurn();
	}

	// it remembers where it's been, and so does one brought back
	for (const side of [
		walked,
		new OwnSide(starts, limits, JSON.parse(JSON.stringify(walked.state)))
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
}
