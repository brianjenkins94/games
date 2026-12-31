import type { Transport } from "@brianjenkins94/hub";
import type { Losses } from "./fight";
import type { Near } from "./border";
import type { Limits, Start } from "./history";
import type { Order } from "./orders";
import type { Shown } from "./sides";
import { isEntry } from "@brianjenkins94/util/env";
import { TOUCHING } from "./border";
import { digestOf } from "./digest";
import { lossesOf } from "./fight";
import { CHECK } from "./history";
import { readOrder } from "./orders";
import { gap } from "./shape";
import { Side, shownTo } from "./sides";
import { SPEEDS, TICK } from "./simulation";
import { nearOf } from "./works";

// Who's held the match up this long is named, and the others go on without one that isn't heard from for so long.
const HELD_UP = 1000;
const GONE_AFTER = 5000;
const SAY_EVERY = 1000;
// How many turns a page may be ahead of a referee that has just begun.
const AHEAD = 4;
// How many of the last turns' fingerprints are given to one that comes, who may be the next to host.
const LAST = 3;
// (as many letters as a whole number has room for)
const NAMED_BY = 12;

// Who a player is, which only the referee is told, which match they were in, and the last turn they've been told of.
export interface Here { "player": string; "id"?: string; "team"?: string; "heard": number; "code"?: string }

// (only whoever hosts sets these)
export interface Settings { "speed"?: number; "paused"?: boolean; "steps"?: number }

// A side as a turn ended, written out, and what its fingerprint is made with, which nobody but its player has, or the others
// could try what it may be until one fits.
export interface Written { "id": string; "turn": number; "salt": string; "text": string }

// Every side's fingerprint as a turn ended.
export type Digests = Record<string, string>;

// What a player has their side do in a turn, all of it at once, and what they have of it for a referee that doesn't.
export type ToReferee = { "here": Here } | { "orders": { "id": string; "turn": number; "orders": Order[] } } | { "set": Settings } | { "side": Written };

// How the match is, for one player: which team is theirs, and up to which turn the referee has its orders. One that hasn't
// its side goes on from a turn, and is to be brought it as that ended.
export interface State {
	"by": string;
	"id": string;
	"team"?: string;
	"from": number;
	"have"?: number;
	"teams": string[];
	"gone": string[];
	// Those with nothing left.
	"lost": string[];
	"late"?: string;
	"fault"?: string;
	"speed": number;
	"paused": boolean;
	"stepped": number;
	"code"?: string;
}

// What a side sees as a turn ends, of each other, and what its own lost in it. (one who only watches sees nothing yet)
export interface Seen { "id": string; "turn": number; "others": Record<string, Shown[]>; "losses": Losses; "digests": Digests }

export type FromReferee = { "match": State } | { "seen": Seen } | { "yours": Written & { "digests": [turn: number, Digests][] } };

// What a page has of a match whose referee went with another's page.
export interface Kept { "id": string; "teams": string[]; "from": number; "digests": [turn: number, Digests][]; "speed": number; "paused": boolean; "stepped": number; "code"?: string }

export interface RefereeOptions { "limits": Limits; "starts": Record<string, Start[]>; "kept"?: Kept; "now"?: () => number }

interface Team {
	"name": string;
	"player"?: string;
	"heardAt": number;
	// Whether its page is to bring it.
	"isExpected": boolean;
	// (there's none until someone plays it)
	"side"?: Side;
	"salt": string;
	// Up to which turn there's what it's to do.
	"have": number;
	"orders": Map<number, Order[]>;
	// What each of its is called by the others.
	"names": Map<number, number>;
}

interface Connection {
	"transport": Transport;
	"isHost": boolean;
	"here"?: Here;
	"team"?: Team;
	"said"?: string;
	"saidAt": number;
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && value as number >= 0;

// The whole of a match, which only it has. It's told what each player has their side do in a turn, and once it has everyone's
// it plays them all, and tells each what they see. It knows nothing of where it runs, so it can be beside a page or on a
// server.
export class Referee {
	private readonly connections = new Set<Connection>();
	// The last turns'.
	private readonly digests: Map<number, Digests>;
	private readonly from: number;
	private readonly id: string;
	private readonly limits: Limits;
	private readonly me: string = crypto.randomUUID();
	private readonly now: () => number;
	private readonly starts: Record<string, Start[]>;
	private readonly teams: Team[];
	private code: string | undefined;
	private fault: string | undefined;
	private late: { "team": string; "since": number } | undefined;
	private latest: number;
	// What each was told as the last turn ended.
	private readonly told = new Map<Team, Seen>();
	// The last turn anyone was told of.
	private toldAt = -1;
	private paused: boolean;
	private speed: number;
	// How many ticks it has been stepped by, ever, and how many are to come.
	private stepped: number;
	private steps = 0;
	// Those it has given that aren't played yet.
	private given = 0;

	constructor({ kept, limits, now = () => performance.now(), starts }: RefereeOptions) {
		this.limits = limits;
		this.now = now;
		this.starts = starts;
		this.id = kept?.id ?? crypto.randomUUID();
		this.from = kept?.from ?? 0;
		this.latest = this.from;
		this.digests = new Map(kept?.digests);
		this.code = kept?.code;
		this.paused = kept?.paused ?? false;
		this.speed = kept?.speed ?? 1;
		this.stepped = kept?.stepped ?? 0;
		this.teams = Object.keys(starts).map((name) => ({
			"name": name,
			"heardAt": now(),
			"isExpected": kept?.teams.includes(name) === true,
			"salt": crypto.randomUUID(),
			"have": this.from,
			"orders": new Map(),
			"names": new Map()
		}));
	}

	// A player's, or someone's who may become one.
	connect(transport: Transport, isHost = false): () => void {
		const connection: Connection = {
			"transport": transport,
			"isHost": isHost,
			"saidAt": -Infinity
		};
		const stop = transport.listen((message) => { this.hear(connection, message); });

		this.connections.add(connection);

		return () => {
			stop();
			this.connections.delete(connection);
		};
	}

	beat() {
		this.playOn();
		this.sayAll();
	}

	private sayAll() {
		for (const connection of this.connections) {
			this.say(connection);
		}
	}

	// (a turn or two ahead of the pages at most, so none is lost as they wait for each other)
	private giveSteps() {
		while (this.steps > 0 && this.given <= 2 * CHECK) {
			const ticks = Math.min(this.steps, CHECK);

			this.steps -= ticks;
			this.stepped += ticks;
			this.given += ticks;
		}
	}

	private hear(connection: Connection, message: unknown) {
		const { here, orders, set, side } = (message ?? {}) as Partial<Record<string, any>>;
		const { team } = connection;
		const isTheirs = team !== undefined && team.player === connection.here.player;

		if (isTheirs) {
			team.heardAt = this.now();
		}

		if (typeof here?.player === "string" && Number.isSafeInteger(here.heard)) {
			this.hearHere(connection, here);
		} else if (orders?.id === this.id && isTheirs) {
			this.hearOrders(team, orders);
		} else if (side?.id === this.id && isTheirs) {
			this.hearSide(connection, side);
		} else if (set !== undefined && set !== null && connection.isHost) {
			this.hearSet(set);
		}
	}

	private hearSet({ paused, speed, steps }: Settings) {
		if (SPEEDS.includes(speed)) {
			this.speed = speed;
		}

		if (typeof paused === "boolean") {
			this.paused = paused;
			this.steps = 0;
			this.given = 0;
			this.late = undefined;
		}

		if (isCount(steps)) {
			this.paused = true;
			this.steps += steps;
			this.giveSteps();
		}

		this.sayAll();
	}

	private hearHere(connection: Connection, here: Here) {
		connection.here = here;
		this.code ??= typeof here.code === "string"
			? here.code
			: undefined;
		connection.team = this.seat(here);

		const { team, transport } = connection;
		const isBack = here.id === this.id && here.team === team?.name && here.heard >= 0;

		if (team !== undefined) {
			team.heardAt = this.now();

			if (team.side === undefined && isBack) {
				team.isExpected = true;
			} else if (team.side === undefined) {
				this.arrive(team);
			}
		}

		this.say(connection);

		if (team?.side !== undefined && !(isBack && here.heard >= this.latest)) {
			if (isBack && here.heard === this.latest - 1 && this.told.has(team)) {
				transport.send({ "seen": this.told.get(team) } satisfies FromReferee);
			} else {
				this.tellYours(connection);
			}
		}

		this.playOn();
	}

	// The one they had, or one that's free, or whose player hasn't been heard from.
	private seat({ id, player, team }: Here): Team | undefined {
		const isFree = (each: Team) => (each.player === undefined && !each.isExpected) || this.isGone(each);
		const seat = this.teams.find((each) => each.player === player)
			?? this.teams.find((each) => id === this.id && each.name === team && each.player === undefined)
			?? this.teams.find(isFree);

		if (seat !== undefined) {
			seat.player = player;
		}

		return seat;
	}

	// (what's said of a turn is said once, or one could wait to see what the others do)
	private hearOrders(team: Team, { orders, turn }: { "orders": unknown; "turn": unknown }) {
		if (team.side !== undefined && turn === team.have + 1 && turn <= this.latest + AHEAD && Array.isArray(orders)) {
			team.orders.set(turn, orders.map((order) => readOrder(order, this.limits)).filter((order) => order !== undefined));
			team.have = turn;
			this.playOn();
		}
	}

	// One another referee had is taken as it was then, if that's what everyone was told it was. One that isn't, or that nobody
	// was told of, starts over.
	private hearSide(connection: Connection, { salt, text, turn }: Partial<Record<string, unknown>>) {
		const { team } = connection;

		if (team.side !== undefined || typeof salt !== "string" || typeof text !== "string" || !isCount(turn)) {
			return;
		}

		const told = this.digests.get(turn)?.[team.name];
		const isAsTold = told !== undefined && told === digestOf(salt, text);

		if (told !== undefined && !isAsTold) {
			this.fault ??= `${team.name}'s side isn't what it was`;
		}

		if (isAsTold) {
			team.salt = salt;
		}

		this.arrive(team, isAsTold
			? text
			: undefined);

		if (!isAsTold || turn !== this.latest) {
			this.tellYours(connection);
		}

		connection.saidAt = -Infinity;
		this.say(connection);
		this.playOn();
	}

	private isGone({ heardAt }: Team): boolean {
		return this.now() - heardAt > GONE_AFTER;
	}

	// (it stands still for a turn if the others have begun one that it wasn't in as far as they knew)
	private arrive(team: Team, text?: string) {
		const isLate = this.toldAt === this.latest;

		team.side = new Side(team.name, this.starts, this.limits, text);
		team.isExpected = false;
		team.have = this.latest;

		if (isLate || team.side.own.latest !== this.latest) {
			team.side.comeTo(this.latest, isLate);
		}

		if (text === undefined) {
			team.side.hear(this.seenBy(team));
		}

		this.digests.set(this.latest, {
			...this.digests.get(this.latest),
			[team.name]: digestOf(team.salt, team.side.text)
		});
	}

	// Each turn once everyone has said what they do in it, or without one that's gone, whose side goes on with what it was told.
	private playOn() {
		for (;;) {
			const turn = this.latest + 1;
			const awaited = this.teams.find((team) => !this.isGone(team) && (team.isExpected || (team.side !== undefined && team.have < turn)));

			if (!this.teams.some(({ have, side }) => side !== undefined && have >= turn)) {
				this.late = undefined;

				return;
			}

			if (awaited !== undefined) {
				if (this.late?.team !== awaited.name) {
					this.late = {
						"team": awaited.name,
						"since": this.now()
					};
				}

				return;
			}

			this.late = undefined;
			this.play(turn);

			for (const connection of this.connections) {
				this.tellSeen(connection);
			}

			if (this.steps > 0) {
				this.giveSteps();
				this.sayAll();
			}
		}
	}

	private play(turn: number) {
		const teams = this.teams.filter(({ side }) => side !== undefined);
		const made: Near[] = [];

		for (const team of teams) {
			const before = team.side.text;

			this.playSide(team, turn);

			// (two sides' that come out on the same ground at once can't have known, so one comes out later, and its page hears so)
			if (this.madeBy(team, turn).some((near) => made.some((other) => gap(other, near) < -TOUCHING))) {
				team.side = new Side(team.name, this.starts, this.limits, before);
				this.playSide(team, turn, true);
			}

			made.push(...this.madeBy(team, turn));
			team.orders.delete(turn);
			team.have = Math.max(team.have, turn);
		}

		this.latest = turn;
		this.given = Math.max(0, this.given - CHECK);

		const losses = lossesOf(teams.map((team) => ({
			"name": team.name,
			"strikes": team.side.own.strikes,
			"lives": team.side.own.all().map(({ life }) => life),
			"numberOf": (unit) => team.side.own.all().findIndex((_, number) => this.nameOf(team, number) === unit)
		})), this.limits.kinds);

		for (const { name, side } of teams) {
			side.lose(losses[name]);
		}

		const seen = teams.map((team) => this.seenBy(team));

		for (const [index, { side }] of teams.entries()) {
			side.hear(seen[index]);
		}

		const digests = Object.fromEntries(teams.map(({ name, salt, side }) => [name, digestOf(salt, side.text)]));

		this.digests.set(turn, digests);

		for (const each of [
			...this.digests.keys()
		].filter((key) => key <= turn - LAST)) {
			this.digests.delete(each);
		}

		for (const [index, team] of teams.entries()) {
			this.told.set(team, {
				"id": this.id,
				"turn": turn,
				"others": seen[index],
				"losses": losses[team.name],
				"digests": digests
			});
		}
	}

	private playSide({ orders, side }: Team, turn: number, isHeld = false) {
		for (const order of orders.get(turn) ?? []) {
			side.own.obey(order);
		}

		side.playTurn(isHeld);
	}

	private madeBy({ side }: Team, turn: number): Near[] {
		const { kinds } = this.limits;

		return side.own.all().filter(({ life }) => life.at === turn * CHECK && kinds[life.kind].size === undefined).map(({ body, life }) => nearOf(body, life, kinds));
	}

	private seenBy({ side }: Team): Record<string, Shown[]> {
		return Object.fromEntries(this.teams.filter((each) => each.side !== undefined && each.side !== side).map((each) => [
			each.name,
			shownTo(side, each.name, each.side, this.limits, (number) => this.nameOf(each, number))
		]));
	}

	// Those there at the start are known by their place in the level. The rest go by a name that doesn't say how many there are,
	// and that the next referee comes to too.
	private nameOf({ name, names, salt }: Team, number: number): number {
		if (number < this.starts[name].length) {
			return number;
		}

		if (!names.has(number)) {
			names.set(number, Number.parseInt(digestOf(salt, String(number)).slice(0, NAMED_BY), 16));
		}

		return names.get(number);
	}

	private tellSeen({ here, team, transport }: Connection) {
		if (here === undefined) {
			return;
		}

		this.toldAt = this.latest;
		transport.send({
			"seen": team?.player === here.player && this.told.has(team)
				? this.told.get(team)
				: {
						"id": this.id,
						"turn": this.latest,
						"others": {},
						"losses": {},
						"digests": this.digests.get(this.latest)
					}
		} satisfies FromReferee);
	}

	private tellYours({ team, transport }: Connection) {
		this.toldAt = this.latest;
		transport.send({
			"yours": {
				"id": this.id,
				"turn": this.latest,
				"salt": team.salt,
				"text": team.side.text,
				"digests": [...this.digests]
			}
		} satisfies FromReferee);
	}

	private say(connection: Connection) {
		const { here, saidAt, team, transport } = connection;
		const now = this.now();

		if (here === undefined) {
			return;
		}

		const isTheirs = team?.player === here.player;
		const state: Omit<State, "have"> = {
			"by": this.me,
			"id": this.id,
			"team": isTheirs
				? team?.name
				: undefined,
			"from": this.from,
			"teams": this.teams.filter(({ isExpected, player }) => player !== undefined || isExpected).map(({ name }) => name),
			"gone": this.teams.filter((each) => (each.player !== undefined || each.isExpected) && this.isGone(each)).map(({ name }) => name),
			"lost": this.teams.filter(({ side }) => side?.isOver === true).map(({ name }) => name),
			// (a page may be as much as a turn after another by its own clock)
			"late": this.late !== undefined && !this.paused && now - this.late.since >= HELD_UP + CHECK * TICK / this.speed
				? this.late.team
				: undefined,
			"fault": this.fault,
			"speed": this.speed,
			"paused": this.paused,
			"stepped": this.stepped,
			"code": this.code
		};
		const said = JSON.stringify(state);

		if (said !== connection.said || now - saidAt >= SAY_EVERY) {
			connection.said = said;
			connection.saidAt = now;
			transport.send({
				"match": {
					...state,
					"have": isTheirs && team?.side !== undefined
						? team.have
						: undefined
				}
			} satisfies FromReferee);
		}
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Ground, shapeOfBuilding } = await import("./ground");
	const { octagon } = await import("./shape");
	const { FP } = await import("./simulation");

	const limits: Limits = {
		"ground": new Ground({ "height": 100, "tilewidth": 32, "width": 100 }, () => false),
		"kinds": {
			"walker": {
				"speed": 60,
				"sight": 4,
				"shape": octagon(32),
				"time": 1
			},
			"barracks": {
				"speed": 0,
				"sight": 4,
				"size": 3,
				"shape": shapeOfBuilding(3),
				"time": 1,
				"trains": ["walker"]
			}
		}
	};
	const at = (column: number, row: number) => ({ "x": (column + 0.5) * 32 * FP, "y": (row + 0.5) * 32 * FP });
	const starts = {
		"blue": [
			{
				...at(5, 5),
				"kind": "walker"
			},
			{
				...at(5, 9),
				"kind": "barracks"
			}
		],
		"red": [
			{
				...at(7, 5),
				"kind": "walker"
			},
			{
				...at(60, 60),
				"kind": "walker"
			}
		]
	};

	// two pages that say what they like, turn after turn, neither of them the host's
	function refereed(turns: { "blue"?: unknown[]; "red"?: unknown[] }[], kept?: Kept, first?: (id: string) => unknown) {
		const referee = new Referee({
			"kept": kept,
			"limits": limits,
			"starts": starts,
			"now": () => 0
		});
		const told: Record<string, any[]> = { "blue": [], "red": [] };
		const says = Object.keys(told).map(function(player) {
			let say: (message: unknown) => void;

			referee.connect({
				"send": (message) => { told[player].push(JSON.parse(JSON.stringify(message))); },
				"listen": (listener) => {
					say = listener;

					return () => undefined;
				}
			});
			say({
				"here": {
					"player": player,
					"id": kept?.id,
					"team": player,
					"heard": kept?.from ?? -1
				}
			});

			return [player, say] as const;
		});
		const last = (player: string, what: string) => told[player].findLast((message) => what in message)?.[what];
		const { id } = last("blue", "match") as State;

		for (const [player, say] of says) {
			if (first !== undefined) {
				say(first(player));
			}
		}

		for (const [index, given] of turns.entries()) {
			for (const [player, say] of says) {
				say({
					"orders": {
						"id": id,
						"turn": (kept?.from ?? 0) + index + 1,
						"orders": given[player] ?? []
					}
				});
			}
		}

		return { "last": last, "told": told };
	}

	const placesIn = (shown: Shown[]) => shown.map(({ body, unit }) => [unit, body.y]);
	const north = { "send": [0], "to": at(5, 4) };

	// a side does what its own player says, and is seen where it is by who can see it. What isn't seen, or that there's more
	// of it, isn't told
	const honest = refereed([
		{
			"blue": [north]
		},
		{},
		{},
		{}
	]);

	assert.equal(honest.last("red", "seen").turn, 4);
	assert.deepEqual(placesIn(honest.last("red", "seen").others["blue"]), [
		[0, at(5, 4).y],
		[1, at(5, 9).y]
	]);
	assert.ok(honest.told["blue"].filter(({ seen }) => seen !== undefined).every(({ seen }) => seen.others["red"].every(({ unit }) => unit === 0)));

	// one that's made goes by a name that doesn't say it's the third
	const made = refereed([
		{
			"blue": [
				{ "train": [1], "kind": "walker" },
				{ "send": [1], "to": at(5, 6) }
			]
		},
		...Array.from({ "length": 12 }, () => ({}))
	]).last("red", "seen").others["blue"].map(({ unit }) => unit);

	assert.deepEqual(made.slice(0, 2), [0, 1]);
	assert.ok(made.length === 3 && made[2] > 1000, String(made));

	// nobody has another's do anything, what makes no sense isn't done, one goes no faster than it can, and a guest doesn't
	// set the speed
	const nonsense = refereed([
		{
			"red": [
				{ "send": [1, 2, 99], "to": at(60, 61) },
				{ "send": "all", "to": at(1, 1) },
				null,
				{ "build": "castle", "to": at(6, 7) },
				{ "send": [0], "to": at(7, 1), "speed": 100_000 }
			]
		},
		// (it came second, so it stood still for a turn)
		{}
	]);

	assert.deepEqual(placesIn(nonsense.last("red", "seen").others["blue"]), [
		[0, at(5, 5).y],
		[1, at(5, 9).y]
	]);
	assert.deepEqual(placesIn(nonsense.last("blue", "seen").others["red"]), [
		[0, at(7, 5).y - CHECK * 3 * FP]
	]);

	// the next referee takes a side as its page has it if that's what everyone was told it was, and has it start over if not
	const { digests, id, salt, text, turn } = refereed([
		{
			"blue": [north]
		}
	]).told["blue"].findLast(({ yours }) => yours !== undefined).yours;
	const next = (texts: string) => refereed([{}], {
		"id": id,
		"teams": ["blue"],
		"from": turn,
		"digests": digests,
		"speed": 1,
		"paused": false,
		"stepped": 0
	}, () => ({
		"side": {
			"id": id,
			"turn": turn,
			"salt": salt,
			"text": texts
		}
	}));

	assert.equal(next(text).last("blue", "match").fault, undefined);
	assert.equal(next(text.replace(`"y":${String(at(5, 5).y)}`, `"y":${String(at(5, 1).y)}`)).last("red", "match").fault, "blue's side isn't what it was");
}
