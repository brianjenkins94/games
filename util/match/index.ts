import type { Hub, RtcLink, Transport } from "@brianjenkins94/hub";
import type { Orders } from "../phaser/things";
import type { Limits } from "./history";
import type { Look, OtherState, OwnState, Progress, Sealed, Seen, Shown, Start } from "./sides";
import type { Place } from "./simulation";
import { createHub, dataChannelTransport, joinLobby } from "@brianjenkins94/hub";
import { linkPreviewHost, relayLoggerToHub, reportMetrics, watchPeerConnection } from "@brianjenkins94/observability";
import { sendOrders, setInSight } from "../phaser/things";
import { CHECK, named } from "./history";
import { OtherSide, OwnSide } from "./sides";
import { FP, SPEEDS, TICK } from "./simulation";

const BEAT = 50;
const HERE_EVERY = 1000;
const GONE_AFTER = 5000;
const HELD_UP = 1000;
const RETRY = 5000;
// A page that comes back sooner goes on with the match it was in.
const KEPT_FOR = 60000;
// (as long as this at most is made up at once, so a machine that slept doesn't play on alone)
const AT_MOST = 1000;
// How far from where it's drawn a unit can be to go there, not be put there.
const CLOSE = 128;

const TOPICS = [
	"here",
	"seats",
	"look",
	"sealed",
	"seen",
	"shown"
] as const;

interface Here { "player": string; "code"?: string }

// Who hosts brings players together, and has nothing of the match but this. Everyone keeps the last one it said, so
// whoever hosts next goes on from it.
interface Seats { "id": string; "seats": Record<string, string>; "speed": number; "paused": boolean; "stepped": number; "code"?: string }

// (between two players, and each says who it's for)
interface Between { "from": string; "to": string; "message": unknown }

interface Kept extends Seats { "at": number; "time": number; "team"?: string; "own"?: OwnState; "others": Record<string, OtherState> }

export interface MatchOptions {
	"hub": Hub;
	"limits": Limits;
	// One that's built or trained as the match goes on, on the scene.
	"make": (scene, team: string, kind: string) => any;
	"name": string;
	"player": string;
	"teams": string[];
	// Where this page keeps its side, which no other has, for when it reloads.
	"keep"?: { "read": () => string | null; "write": (text: string) => void };
}

const matches = new WeakMap<object, Match>();

export class Match {
	code: string | undefined;
	hosting = false;
	readonly name: string;

	private readonly heard = new Map<string, number>();
	private readonly hub: Hub;
	private readonly player: string;
	private readonly keep: MatchOptions["keep"];
	private readonly limits: Limits;
	private readonly others = new Map<string, { "team": string; "side": OtherSide }>();
	private readonly teams: string[];
	private readonly scene;
	private readonly make: MatchOptions["make"];
	private readonly starts: Record<string, Start[]>;
	// Each team's by its number, and who that is.
	private readonly things: Record<string, ({ "thing": any; "at": number; "kind": string } | undefined)[]>;
	private readonly watching;
	private advancedAt: number;
	// (what's said of this side, and of the others')
	private readonly busy = {
		"own": Promise.resolve(),
		"others": Promise.resolve()
	};

	private drawnAt = Date.now();
	// The match's own time, which goes as its host says.
	private clock = {
		"at": Date.now(),
		"time": 0,
		"speed": 1,
		"paused": false
	};

	// Who the next turn is waiting for, and since when.
	private late: { "team": string; "since": number } | undefined;
	private guests = 0;
	private id: string | undefined;
	private kept: Kept | undefined;
	private online = false;
	private own: { "team": string; "id": string; "side": OwnSide } | undefined;
	private saidHereAt = -Infinity;
	private seats: Record<string, string> = {};
	// How many ticks its host has stepped it, ever, and how many are to come.
	private stepped: number | undefined;
	private steps = 0;
	private turn = false;

	constructor(scene, { hub, keep, limits, make, name, player, teams }: MatchOptions) {
		this.hub = hub;
		this.keep = keep;
		this.limits = limits;
		this.make = make;
		this.name = name;
		this.player = player;
		this.scene = scene;
		this.teams = teams;
		this.kept = JSON.parse(keep?.read() ?? "null") ?? undefined;

		// (it went on while this page was gone)
		if (this.kept !== undefined) {
			const { at, paused, speed, stepped, time } = this.kept;

			this.clock = {
				"at": at,
				"time": time,
				"speed": speed,
				"paused": paused
			};
			this.stepped = stepped;
		}

		this.advancedAt = this.now();
		this.watching = {
			"log": relayLoggerToHub(hub, name),
			"metrics": reportMetrics(hub, { "source": name })
		};
		// (each is known by its place in the level, which every page has, and so is its kind)
		this.things = Object.fromEntries(teams.map((team) => [
			team,
			scene.query(team).map((thing) => ({
				"thing": thing,
				"at": 0,
				"kind": kindOf(thing, limits)
			}))
		]));
		this.starts = Object.fromEntries(teams.map((team) => [
			team,
			this.things[team].map(({ kind, thing }) => ({
				"x": Math.round(thing.x * FP),
				"y": Math.round(thing.y * FP),
				"kind": kind
			}))
		]));

		for (const { thing } of Object.values(this.things).flat()) {
			setInSight(thing, false);
		}

		sendOrders(scene, {
			"send": (sent, x, y, how) => { this.send(sent, x, y, how); },
			"stop": (told) => { this.stop(told); },
			"build": (kind, x, y) => this.build(kind, x, y),
			"train": (told, kind) => { this.train(told, kind); },
			"cancel": (told, index) => { this.cancel(told, index); }
		});
		hub.subscribe(this.subject("here"), (data) => {
			if (typeof (data as Here)?.player === "string") {
				this.seat(data as Here);
			}
		});
		hub.subscribe(this.subject("seats"), (data) => {
			const { id, seats } = (data ?? {}) as Partial<Seats>;

			if (typeof id === "string" && typeof seats === "object" && seats !== null) {
				this.follow(data as Seats);
			}
		});
		this.hear("look", "own", async (from, look) => { await this.answerLook(from, look as Look); });
		this.hear("sealed", "others", async (from, sealed) => { await this.hearSealed(from, sealed as Sealed); });
		this.hear("seen", "own", async (from, seen) => { await this.answerSeen(from, seen as Seen); });
		this.hear("shown", "others", async (from, shown) => { await this.hearShown(from, shown as Shown); });
		matches.set(scene, this);
	}

	get team(): string | undefined {
		return this.teams.find((team) => this.seats[team] === this.player);
	}

	// What another player did that can't be done, if anything.
	get fault(): string | undefined {
		return [
			...this.others.values()
		].map(({ side, team }) => (side.fault === undefined
			? undefined
			: `${team}'s ${side.fault}`)).find((fault) => fault !== undefined);
	}

	// Who's held the match up for a while, if anyone. In a few seconds more it goes on without them.
	get waitingFor(): string | undefined {
		return this.late !== undefined && performance.now() - this.late.since >= HELD_UP
			? this.late.team
			: undefined;
	}

	get gone(): string[] {
		return [...this.others].filter(([player]) => this.isGone(player)).map(([, { team }]) => team);
	}

	get speed(): number {
		return this.clock.speed;
	}

	get paused(): boolean {
		return this.clock.paused;
	}

	get full(): boolean {
		return this.teams.every((team) => this.seats[team] !== undefined);
	}

	seenAt(column: number, row: number): "before" | "now" | undefined {
		return this.own?.side.seenAt(column, row);
	}

	// How far along a building is.
	progressOf(thing): Progress | undefined {
		for (const { side, team } of [
			...this.own === undefined
				? []
				: [this.own],
			...this.others.values()
		]) {
			const number = this.things[team].findIndex((each) => each?.thing === thing);

			if (number !== -1) {
				const progress = side.progressOf(number);

				return progress?.rally === undefined
					? progress
					: {
							...progress,
							"rally": { "x": progress.rally.x / FP, "y": progress.rally.y / FP }
						};
			}
		}

		return undefined;
	}

	// Where a building would go, and whether there's room for it, as far as this player knows.
	siteAt(kind: string, x: number, y: number): { "x": number; "y": number; "isFree": boolean } | undefined {
		const site = this.own?.side.siteAt(kind, this.placeAt(x, y));

		return site === undefined
			? undefined
			: { "x": site.x / FP, "y": site.y / FP, "isFree": site.isFree };
	}

	// What's to be marked out as this turn ends.
	get marks(): { "kind": string; "x": number; "y": number }[] {
		return (this.own?.side.marks ?? []).map(({ kind, x, y }) => ({ "kind": kind, "x": x / FP, "y": y / FP }));
	}

	// For everyone in the match, so only its host sets it.
	setSpeed(speed: number) {
		if (!this.hosting || !SPEEDS.includes(speed)) {
			throw new Error(`Unable to play at ${String(speed)} times the speed.`);
		}

		this.goAt(speed, this.paused);
		this.watching.log.info(`played at ${String(speed)} times the speed`);
	}

	pause(paused = true) {
		if (!this.hosting) {
			throw new Error("Only a match's host pauses it.");
		}

		this.steps = 0;
		this.goAt(this.speed, paused);
		this.watching.log.info(paused
			? "paused"
			: "goes on");
	}

	// By this many ticks and no more, and it's paused then.
	step(ticks = 1) {
		if (!this.paused) {
			this.pause();
		}

		this.steps += ticks;
	}

	// Another's page carries the match over its link, and nothing else of this page's or its editor's.
	link(transport: Transport) {
		return this.hub.link(transport, {
			"requests": [],
			"topics": TOPICS.map((topic) => this.subject(topic))
		});
	}

	// An editor hears how each link is doing.
	linkHere({ channel, closed, connection }: RtcLink, to: "guest" | "host") {
		const unlink = this.link(dataChannelTransport(channel));
		const stop = watchPeerConnection(connection, {
			"name": this.nameLink(to),
			"channel": () => channel,
			...this.watching
		});

		void closed.then(function(error) {
			unlink();
			stop(error);
		});
	}

	// One page in a browser has the turn. It hosts, unless the match has a host elsewhere, which it then reaches for the rest.
	takeTurn() {
		this.turn = true;
		this.host();
		this.goOnline();
	}

	beat() {
		const now = performance.now();

		if (now - this.saidHereAt >= HERE_EVERY) {
			this.saidHereAt = now;
			this.hub.publish(this.subject("here"), { "player": this.player, "code": this.code } satisfies Here);
		}

		// (a turn's worth at a time, once the last is played, so none is lost waiting for the others)
		if (this.hosting && this.steps > 0 && this.own?.side.isBehind !== true) {
			const ticks = Math.min(this.steps, CHECK);

			this.steps -= ticks;
			this.stepTo((this.stepped ?? 0) + ticks);
		}

		this.advance();

		if (this.hosting) {
			this.hub.publish(this.subject("seats"), {
				"id": this.id,
				"seats": this.seats,
				"speed": this.speed,
				"paused": this.paused,
				"stepped": this.stepped,
				"code": this.code
			} satisfies Seats);
		}

		this.ask();
	}

	// A side is simulated here as time passes, with a page hidden too, and drawn as it is.
	advance() {
		const now = this.now();
		const elapsed = Math.min(now - this.advancedAt, AT_MOST * Math.max(1, this.speed));

		// (drawn units catch up while it's paused too)
		const sinceDrawn = Date.now() - this.drawnAt;

		this.advancedAt = now;
		this.drawnAt += sinceDrawn;

		if (this.own !== undefined) {
			this.own.side.pass(elapsed);
			this.playTurns();
			this.draw();
		}

		for (const { side, team } of this.others.values()) {
			for (const [index, place] of side.places().entries()) {
				const { kind, thing } = this.things[team][index] ?? {};

				if (place !== undefined && thing !== undefined) {
					this.approach(thing, place, this.limits.kinds[kind].speed, sinceDrawn * Math.max(1, this.speed));
				}
			}
		}
	}

	// Every page plays the same turn, each its own side, once each has shown the others what they have in sight. Nobody
	// waits for one that's gone.
	private playTurns() {
		const { side } = this.own;
		const others = [...this.others].map(([player, { "side": theirs, team }]) => ({
			"team": team,
			"side": theirs,
			"isGone": this.isGone(player)
		}));
		let hasPlayed = false;

		while (side.isDue && others.every((other) => other.isGone || other.side.isShown)) {
			side.playTurn(others.flatMap((other) => other.side.near(other.isGone)), others.flatMap((other) => other.side.buildings));
			hasPlayed = true;
		}

		if (hasPlayed) {
			this.ask();
		}

		const late = side.isDue
			? others.find((other) => !other.isGone && !other.side.isShown)?.team
			: undefined;

		if (hasPlayed || late !== this.late?.team) {
			this.late = late === undefined
				? undefined
				: {
						"team": late,
						"since": performance.now()
					};
		}

		for (const [player, look] of side.early) {
			if (look.check <= side.latest) {
				side.early.delete(player);
				void this.answerLook(player, look);
			}
		}
	}

	private isGone(player: string): boolean {
		return performance.now() - this.heard.get(player) > GONE_AFTER;
	}

	private ask() {
		for (const [player, { side }] of this.others) {
			this.tell("look", player, side.look());
		}
	}

	private now(): number {
		const { at, paused, speed, time } = this.clock;

		return paused
			? time
			: time + (Date.now() - at) * speed;
	}

	private goAt(speed: number, paused: boolean) {
		if (speed !== this.speed || paused !== this.paused) {
			if (paused) {
				this.advance();
				this.own?.side.pause();
			}

			this.clock = {
				"at": Date.now(),
				"time": this.now(),
				"speed": speed,
				"paused": paused
			};
		}
	}

	private stepTo(stepped: number) {
		this.clock.time += (stepped - (this.stepped ?? stepped)) * TICK;
		this.stepped = stepped;
	}

	private draw() {
		const { side, team } = this.own;

		for (const [number, place] of side.drawn().entries()) {
			const thing = this.thingOf(team, number, side.whoIs(number));

			if (thing !== undefined && place !== undefined) {
				Object.assign(thing, { "x": place.x / FP, "y": place.y / FP });
			}
		}
	}

	// Made as it's first drawn, and gone once nobody has its number, or another has.
	private thingOf(team: string, number: number, who: { "at": number; "kind": string } | undefined) {
		const things = this.things[team];
		const before = things[number];

		if (before?.at !== who?.at || before?.kind !== who?.kind) {
			before?.thing.destroy();
			things[number] = who === undefined
				? undefined
				: {
						...who,
						"thing": this.make(this.scene, team, who.kind)
					};
		}

		return things[number]?.thing;
	}

	invite(): string {
		this.code ??= crypto.randomUUID().slice(0, 8);
		this.saidHereAt = -Infinity;

		return this.code;
	}

	private subject(what: typeof TOPICS[number]) {
		return `app.${this.name}.${what}`;
	}

	private nameLink(to: "guest" | "host"): string {
		if (to === "host") {
			return to;
		}

		this.guests += 1;

		return `guest ${String(this.guests)}`;
	}

	private host() {
		this.hosting = true;
		this.stepped ??= 0;

		// (a save reloads every page of a match at once, and the first back has only what it kept)
		if (this.id === undefined && this.kept !== undefined && Date.now() - this.kept.at < KEPT_FOR) {
			this.id = this.kept.id;
			this.seats = this.kept.seats;
		}

		this.id ??= crypto.randomUUID();
		this.watching.log.info("hosting");

		for (const player of Object.values(this.seats)) {
			this.heard.set(player, performance.now());
		}

		this.sit();
	}

	private seat({ player, code }: Here) {
		const now = performance.now();

		this.heard.set(player, now);
		this.code ??= code;
		this.goOnline();

		if (this.hosting && !Object.values(this.seats).includes(player)) {
			const free = this.teams.find((team) => this.seats[team] === undefined || now - (this.heard.get(this.seats[team]) ?? -Infinity) > GONE_AFTER);

			if (free !== undefined) {
				this.seats = { ...this.seats, [free]: player };
				this.watching.log.info(`${player} plays ${free}`);
				this.sit();
			}
		}
	}

	private follow({ id, seats, speed, paused, stepped, code }: Seats) {
		if (!this.hosting) {
			// (whoever hosts may be a stranger, and one with no end to its speed would hold this page up)
			if (SPEEDS.includes(speed)) {
				this.goAt(speed, paused);
			}

			if (Number.isSafeInteger(stepped)) {
				this.stepTo(stepped);
			}

			this.id = id;
			this.seats = seats;
			this.code = code ?? this.code;
			this.sit();
		}
	}

	// Each player's side is as this page has it, from the level's start or from what it kept.
	private sit() {
		const { team } = this;

		if (team !== undefined && (this.own?.team !== team || this.own.id !== this.id)) {
			const kept = this.kept?.id === this.id && this.kept.team === team
				? this.kept
				: undefined;

			this.kept = kept;
			this.others.clear();
			this.own = {
				"team": team,
				"id": this.id,
				"side": new OwnSide(this.starts[team], this.limits, kept?.own)
			};

			for (const each of this.teams) {
				this.startAgain(each, each === team);
			}

			this.draw();
			this.scene.events.emit("joined");
		}

		for (const [each, player] of Object.entries(this.seats)) {
			if (this.own !== undefined && player !== this.player && this.others.get(player)?.team !== each) {
				for (const [gone, { "team": theirs }] of this.others) {
					if (theirs === each) {
						this.others.delete(gone);
					}
				}

				this.startAgain(each, false);

				this.others.set(player, {
					"team": each,
					"side": new OtherSide(this.starts[each], this.limits, this.own.side, Date.now, this.kept?.others[player])
				});

				if (!this.heard.has(player)) {
					this.heard.set(player, performance.now());
				}
			}
		}
	}

	// With those a team began with, and nobody it made in another match.
	private startAgain(team: string, isInSight: boolean) {
		for (const number of this.things[team].keys()) {
			const start = this.starts[team][number];
			const thing = this.thingOf(team, number, start === undefined
				? undefined
				: { "at": 0, "kind": start.kind });

			if (thing !== undefined) {
				setInSight(thing, isInSight);
			}
		}
	}

	// (none of another's, as nobody orders those)
	private ownOf(things: any[]): number[] {
		return things.map((thing) => this.things[this.own?.team]?.findIndex((each) => each?.thing === thing) ?? -1).filter((unit) => unit !== -1);
	}

	private placeAt(x: number, y: number): Place {
		const { across, down, tile } = this.limits.ground;

		return {
			"x": Math.round(Math.min(Math.max(x, 0), across * tile) * FP),
			"y": Math.round(Math.min(Math.max(y, 0), down * tile) * FP)
		};
	}

	private build(kind: string, x: number, y: number): boolean {
		if (this.limits.kinds[kind]?.size === undefined) {
			throw new Error(`Unable to build ${named(kind)}.`);
		}

		const isBuilt = this.own?.side.build(kind, this.placeAt(x, y)) === true;

		if (isBuilt) {
			this.watching.log.debug(`${this.own.team} builds ${named(kind)} at ${String(Math.round(x))}, ${String(Math.round(y))}`);
		}

		return isBuilt;
	}

	private train(told: any[], kind: string) {
		const buildings = this.ownOf(told);

		if (buildings.length > 0) {
			this.own.side.train(buildings, kind);
			this.watching.log.debug(`${this.own.team}'s ${buildings.map((unit) => unit + 1).join(", ")} trains ${named(kind)}`);
		}
	}

	private cancel(told: any[], index?: number) {
		const buildings = this.ownOf(told);

		if (buildings.length > 0) {
			this.own.side.cancel(buildings, index);
			this.draw();
			this.watching.log.debug(`${this.own.team} calls off ${buildings.map((unit) => unit + 1).join(", ")}${index === undefined
				? ""
				: `'s ${String(index + 1)}`}`);
		}
	}

	private stop(told: any[]) {
		const units = this.ownOf(told);

		if (units.length > 0) {
			this.own.side.stop(units);
			this.watching.log.debug(`${this.own.team} stops ${units.map((unit) => unit + 1).join(", ")}`);
		}
	}

	private send(sent: any[], x: number, y: number, how: Parameters<Orders["send"]>[3]) {
		const units = this.ownOf(sent);

		if (units.length > 0) {
			this.own.side.send(units, this.placeAt(x, y), how);
			this.watching.log.debug(`${this.own.team} sends ${units.map((unit) => unit + 1).join(", ")}${how.isNext === true
				? " next"
				: ""} to ${String(Math.round(x))}, ${String(Math.round(y))}`);
		}
	}

	// One at a time, in the order they came, as each goes on from the last.
	private hear(topic: typeof TOPICS[number], whose: "others" | "own", listener: (from: string, message: unknown) => Promise<void>) {
		this.hub.subscribe(this.subject(topic), (data) => {
			const { from, message, to } = (data ?? {}) as Partial<Between>;

			if (to === this.player && message !== undefined && message !== null && this.others.has(from)) {
				this.busy[whose] = this.busy[whose].then(async () => listener(from, message)).catch((error: unknown) => {
					this.watching.log.warn(`Unable to read what ${from} sent: ${String(error)}`);
				});
			}
		});
	}

	private tell(topic: typeof TOPICS[number], to: string, message: unknown) {
		if (message !== undefined) {
			this.hub.publish(this.subject(topic), {
				"from": this.player,
				"to": to,
				"message": message
			} satisfies Between);
		}
	}

	private async answerLook(from: string, look: Look) {
		const answer = await this.own?.side.answerLook(from, look);

		// (kept before it's told, as what's sealed can't be taken back)
		this.save();
		this.tell("sealed", from, answer);
	}

	private async hearSealed(from: string, sealed: Sealed) {
		const answer = await this.others.get(from)?.side.hearSealed(sealed);

		this.save();
		this.tell("seen", from, answer);
	}

	private async answerSeen(from: string, seen: Seen) {
		this.tell("shown", from, await this.own?.side.answerSeen(from, seen, this.others.get(from).side.count));
	}

	private async hearShown(from: string, shown: Shown) {
		const { side, team } = this.others.get(from);
		const before = side.fault;
		const changed = await side.hearShown(shown);

		for (const unit of changed?.went ?? []) {
			setInSight(this.things[team][unit].thing, false);
			this.watching.log.debug(`${team}'s ${String(unit + 1)} goes out of sight`);
		}

		if (changed !== undefined) {
			for (const [unit, place] of side.places().entries()) {
				const before = this.things[team][unit]?.thing;
				const thing = this.thingOf(team, unit, side.whoIs(unit));

				if (thing !== undefined && (thing !== before || changed.came.includes(unit))) {
					Object.assign(thing, place === undefined
						? {}
						: { "x": place.x / FP, "y": place.y / FP });
					setInSight(thing, place !== undefined);
				}
			}

			for (const unit of changed.came) {
				this.watching.log.debug(`${team}'s ${String(unit + 1)} comes into sight`);
			}
		}

		if (side.fault !== before) {
			this.watching.log.warn(`${from} cheats: ${this.fault}`);
		}

		this.save();
		// (the next turn may be waiting for it)
		this.advance();
	}

	private approach(thing, place: Place, speed: number, elapsed: number) {
		const dx = place.x / FP - thing.x;
		const dy = place.y / FP - thing.y;
		const left = Math.hypot(dx, dy);
		// (twice as fast as one goes, to catch up with where it's just been said to be)
		const part = left > CLOSE || left === 0
			? 1
			: Math.min(1, 2 * speed * elapsed / 1000 / left);

		Object.assign(thing, { "x": thing.x + dx * part, "y": thing.y + dy * part });
	}

	save() {
		if (this.keep !== undefined && this.own !== undefined) {
			this.keep.write(JSON.stringify({
				"at": Date.now(),
				"id": this.id,
				"time": this.now(),
				"seats": this.seats,
				"speed": this.speed,
				"paused": this.paused,
				"stepped": this.stepped ?? 0,
				"code": this.code,
				"team": this.own.team,
				"own": this.own.side.state,
				"others": Object.fromEntries([...this.others].map(([player, { side }]) => [player, side.state]))
			} satisfies Kept));
		}
	}

	private goOnline() {
		if (this.turn && this.code !== undefined && !this.online) {
			this.online = true;
			void this.meet();
		}
	}

	private async meet() {
		// (imported once it's wanted: PeerJS opens a connection as it loads, to try the browser out)
		const { reach } = await import("./online");
		const joining = {
			"link": (transport: Transport) => this.link(transport),
			"nameLink": (to: "guest" | "host") => this.nameLink(to),
			...this.watching
		};

		for (;;) {
			try {
				const { hostGone } = await reach(`${this.name}-${this.code}`, joining);

				if (hostGone === undefined) {
					return;
				}

				this.hosting = false;
				await hostGone;
				this.host();
			} catch (error) {
				this.watching.log.warn(`Unable to reach the match online: ${String(error)}`);
				await new Promise((resolve) => {
					setTimeout(resolve, RETRY);
				});
			}
		}
	}
}

function kindOf(thing, { kinds }: Limits): string {
	const kind = thing.getData("kind");

	if (kinds[kind] === undefined) {
		throw new Error(`Unable to find what kind of unit ${String(kind)} is.`);
	}

	return kind;
}

// (a page behind another has its timers held back, and a worker of its own doesn't)
function everyBeat(callback: () => void) {
	const worker = new Worker(URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${String(BEAT)})`])));

	worker.addEventListener("message", callback);
}

// Who's playing in this window, kept as it reloads. (an editor's previews share a session's storage, and each has a name)
function playerHere(): string {
	const key = `player ${window.name}`;

	if (sessionStorage.getItem(key) === null) {
		sessionStorage.setItem(key, crypto.randomUUID());
	}

	return sessionStorage.getItem(key);
}

export function joinMatch(scene, { limits, make, name, teams }: Pick<MatchOptions, "limits" | "make" | "name" | "teams">): Match {
	const hub = createHub();
	const player = playerHere();
	const match = new Match(scene, {
		"hub": hub,
		"keep": {
			"read": () => sessionStorage.getItem(`${name} ${player}`),
			"write": (text) => { sessionStorage.setItem(`${name} ${player}`, text); }
		},
		"limits": limits,
		"make": make,
		"name": name,
		"player": player,
		"teams": teams
	});
	const here = new URL(location.href);

	match.code = here.searchParams.get("match") ?? undefined;

	// An editor watches, and carries none of the match.
	linkPreviewHost(hub);

	// (the pages an editor serves are beside each other, and another editor's are elsewhere. One opened with a room only
	// meets those opened with it, as a test's are, with another match going on beside it)
	joinLobby(`${name} ${new URL("..", location.href).pathname} ${here.searchParams.get("room") ?? ""} ${match.code ?? ""}`, {
		"onHost": () => { match.takeTurn(); },
		"onLink": (link, to) => { match.linkHere(link, to); }
	});

	// (one with nobody else in its match has told nobody anything, so it hasn't been kept)
	addEventListener("pagehide", () => { match.save(); });

	everyBeat(function() {
		match.beat();

		// (a page reloads as its game is changed, and comes back to the match it was in)
		if (match.code !== undefined && !here.searchParams.has("match")) {
			here.searchParams.set("match", match.code);
			history.replaceState(null, "", here);
		}
	});

	return match;
}

export function myTeam(scene): string | undefined {
	return matches.get(scene)?.team;
}

// Whether this player's units see a tile, or have before.
export function seenAt(scene, column: number, row: number): "before" | "now" | undefined {
	return matches.get(scene)?.seenAt(column, row);
}

// How far up a building is, and what it's making.
export function progressOf(thing): Progress | undefined {
	return matches.get(thing.scene)?.progressOf(thing);
}

export function siteAt(scene, kind: string, x: number, y: number) {
	return matches.get(scene)?.siteAt(kind, x, y);
}

export function marksOf(scene) {
	return matches.get(scene)?.marks ?? [];
}

export function keepMoving(scene) {
	matches.get(scene)?.advance();
}
