import type { Hub, RtcLink, Transport } from "@brianjenkins94/hub";
import type { Orders } from "../phaser/things";
import type { Ground } from "./ground";
import type { Limits, Start } from "./history";
import type { Keep, Kept } from "./keep";
import type { Order } from "./orders";
import type { Kept as KeptMatch, RefereeOptions, State } from "./referee";
import type { OtherSide, OwnSide, Progress } from "./sides";
import type { Place } from "./simulation";
import type { ToWorker } from "./worker";
import { createHub, dataChannelTransport, joinLobby, pipe, portTransport } from "@brianjenkins94/hub";
import { linkPreviewHost, relayLoggerToHub, reportMetrics, watchPeerConnection } from "@brianjenkins94/observability";
import { sendOrders, setInSight } from "../phaser/things";
import { named } from "./history";
import { keepHere } from "./keep";
import { bridge, inParts } from "./parts";
import { Player } from "./player";
import { FP, SPEEDS, TICK } from "./simulation";

const BEAT = 50;
const KEEP_EVERY = 1000;
const RETRY = 5000;
// A page that comes back sooner goes on with the match it was in.
const KEPT_FOR = 60000;
// (as long as this at most is made up at once, so a machine that slept doesn't play on alone)
const AT_MOST = 1000;
// How far from where it's drawn a unit can be to go there, not be put there.
const CLOSE = 64;

// The way to a match's referee, which each player's page has to itself.
export interface Way { "isHere": boolean; "connect": (transport: Transport, isHost: boolean) => () => void; "close"?: () => void }

export interface MatchOptions {
	"hub": Hub;
	"limits": Limits;
	// One that's built or trained as the match goes on, on the scene.
	"make": (scene, team: string, kind: string) => any;
	"name": string;
	"player": string;
	// Beside this page, while it hosts.
	"startReferee": (options: Omit<RefereeOptions, "now">) => Way;
	"teams": string[];
	// Where this page keeps its side, which no other has, for when it reloads.
	"keep"?: Keep;
}

const matches = new WeakMap<object, Match>();

export class Match {
	readonly name: string;

	private readonly keep: MatchOptions["keep"];
	private readonly limits: Limits;
	private readonly player: Player;
	// Everyone whose page this one brings to the referee, wherever that is, with this one's own.
	private readonly players = new Map<Transport, { "isHost": boolean; "leave"?: () => void }>();
	private readonly startReferee: MatchOptions["startReferee"];
	private readonly teams: string[];
	private readonly scene;
	private readonly make: MatchOptions["make"];
	private readonly starts: Record<string, Start[]>;
	// Each team's by its number, and who that is.
	private readonly things: Record<string, Map<number, { "thing": any; "at": number; "kind": string }>>;
	private readonly watching;
	private advancedAt: number;
	private drawnAt = Date.now();
	// The match's own time, which goes as its host says.
	private clock = {
		"at": Date.now(),
		"time": 0,
		"speed": 1,
		"paused": false
	};

	private guests = 0;
	private kept: Kept | undefined;
	private keptAt = 0;
	private online = false;
	private saidOf: string | undefined;
	// How many ticks its host has stepped it, ever.
	private stepped = 0;
	private turn = false;
	private way: Way | undefined;

	constructor(scene, { hub, keep, limits, make, name, player, startReferee, teams }: MatchOptions) {
		this.keep = keep;
		this.limits = limits;
		this.make = make;
		this.name = name;
		this.startReferee = startReferee;
		this.scene = scene;
		this.teams = teams;

		this.advancedAt = this.now();
		this.watching = {
			"log": relayLoggerToHub(hub, name),
			"metrics": reportMetrics(hub, { "source": name })
		};
		// (each is known by its place in the level, which every page has, and so is its kind)
		this.things = Object.fromEntries(teams.map((team) => [
			team,
			new Map(scene.query(team).map((thing, number) => [
				number,
				{
					"thing": thing,
					"at": 0,
					"kind": kindOf(thing, limits)
				}
			]))
		]));
		this.starts = Object.fromEntries(teams.map((team) => [
			team,
			Array.from(this.things[team].values(), ({ kind, thing }) => ({
				"x": Math.round(thing.x * FP),
				"y": Math.round(thing.y * FP),
				"kind": kind
			}))
		]));

		for (const things of Object.values(this.things)) {
			for (const { thing } of things.values()) {
				setInSight(thing, false);
			}
		}

		sendOrders(scene, {
			"send": (sent, x, y, how) => { this.send(sent, x, y, how); },
			"attack": (told, other) => { this.attack(told, other); },
			"stop": (told) => { this.stop(told); },
			"build": (kind, x, y) => this.build(kind, x, y),
			"train": (told, kind) => { this.train(told, kind); },
			"cancel": (told, index) => { this.cancel(told, index); }
		});
		this.player = new Player({
			"limits": limits,
			"player": player,
			"starts": this.starts,
			"onMatch": (state, isAnother) => { this.follow(state, isAnother); },
			"onJoin": () => { this.join(); },
			"onRedone": () => {
				this.watching.log.info("this side is as the referee has it");
				this.draw();
			},
			"onSeen": (changes) => { this.see(changes); }
		});
		matches.set(scene, this);
	}

	// What this page kept before it reloaded, before it meets anyone.
	async remember() {
		try {
			this.kept = await this.keep?.read();
			this.player.remember(this.kept?.side);
		} catch (error) {
			this.watching.log.warn(`Unable to read what this page kept: ${String(error)}`);
		}
	}

	get code(): string | undefined {
		return this.player.code;
	}

	set code(code: string | undefined) {
		this.player.code = code;
	}

	// Whether the referee is beside this page.
	get hosting(): boolean {
		return this.way?.isHere === true;
	}

	get team(): string | undefined {
		return this.player.team;
	}

	// What a player brought to this referee that wasn't their side as it was, if anything, which it didn't take.
	get fault(): string | undefined {
		return this.player.state?.fault;
	}

	// Who's held the match up for a while, if anyone. In a few seconds more it goes on without them.
	get waitingFor(): string | undefined {
		const late = this.player.state?.late;

		return late === this.team
			? undefined
			: late;
	}

	get gone(): string[] {
		return this.player.state?.gone ?? [];
	}

	// Those with nothing left.
	get lost(): string[] {
		return this.player.state?.lost ?? [];
	}

	private get own(): OwnSide | undefined {
		return this.player.own;
	}

	get speed(): number {
		return this.clock.speed;
	}

	get paused(): boolean {
		return this.clock.paused;
	}

	get full(): boolean {
		return this.teams.every((team) => this.player.state?.teams.includes(team) === true);
	}

	seenAt(column: number, row: number): "before" | "now" | undefined {
		return this.own?.seenAt(column, row);
	}

	// As far as this player's side knows it, which is what its units go by.
	get ground(): Ground | undefined {
		return this.own?.ground;
	}

	// How far along a building is.
	progressOf(thing): Progress | undefined {
		for (const [team, side] of this.sides) {
			const number = this.numberOf(team, thing);

			if (number !== undefined) {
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

	get ticks(): number {
		return this.own?.drawnAt ?? 0;
	}

	// (only a player's own say how they are)
	healthOf(thing): { "left": number; "most": number } | undefined {
		const number = this.own === undefined
			? undefined
			: this.numberOf(this.team, thing);

		return number === undefined
			? undefined
			: this.own.healthOf(number);
	}

	// How many ticks ago one last struck, and at what place.
	swingOf(thing): { "ticks": number; "to"?: { "x": number; "y": number } } | undefined {
		for (const [team, side] of this.sides) {
			const number = this.numberOf(team, thing);
			const swing = number === undefined
				? undefined
				: side.swingOf(number);

			if (swing !== undefined) {
				return {
					"ticks": this.own.drawnAt - swing.at,
					"to": swing.to === undefined
						? undefined
						: { "x": swing.to.x / FP, "y": swing.to.y / FP }
				};
			}
		}

		return undefined;
	}

	// (only a player's own are known to be on their way anywhere)
	stepsLeft(thing): number {
		const number = this.own === undefined
			? undefined
			: this.numberOf(this.team, thing);

		return number === undefined
			? 0
			: this.own.stepsLeft(number);
	}

	// Where a building would go, and whether there's room for it, as far as this player knows.
	siteAt(kind: string, x: number, y: number): { "x": number; "y": number; "isFree": boolean } | undefined {
		const site = this.own?.siteAt(kind, this.placeAt(x, y));

		return site === undefined
			? undefined
			: { "x": site.x / FP, "y": site.y / FP, "isFree": site.isFree };
	}

	// What's to be marked out as this turn ends.
	get marks(): { "kind": string; "x": number; "y": number }[] {
		return (this.own?.marks ?? []).map(({ kind, x, y }) => ({ "kind": kind, "x": x / FP, "y": y / FP }));
	}

	// For everyone in the match, so only its host sets it.
	setSpeed(speed: number) {
		if (!this.hosting || !SPEEDS.includes(speed)) {
			throw new Error(`Unable to play at ${String(speed)} times the speed.`);
		}

		this.goAt(speed, this.paused);
		this.player.tell({
			"set": { "speed": speed }
		});
		this.watching.log.info(`played at ${String(speed)} times the speed`);
	}

	pause(paused = true) {
		if (!this.hosting) {
			throw new Error("Only a match's host pauses it.");
		}

		this.goAt(this.speed, paused);
		this.player.tell({
			"set": { "paused": paused }
		});
		this.watching.log.info(paused
			? "paused"
			: "goes on");
	}

	// By this many ticks and no more, and it's paused then.
	step(ticks = 1) {
		if (!this.paused) {
			this.pause();
		}

		this.player.tell({
			"set": { "steps": ticks }
		});
	}

	// Another's page, or this one, is brought to the referee by a way of its own, so nobody's messages come to anyone else.
	bring(transport: Transport, isHost = false): () => void {
		const player = {
			"isHost": isHost,
			"leave": this.way?.connect(transport, isHost)
		};

		this.players.set(transport, player);

		return () => {
			player.leave?.();
			this.players.delete(transport);
		};
	}

	// Through whoever has the turn.
	reachThrough(transport: Transport): () => void {
		return this.player.talk(transport);
	}

	private goBy(way: Way | undefined) {
		for (const player of this.players.values()) {
			player.leave?.();
			player.leave = undefined;
		}

		this.way?.close?.();
		this.way = way;

		for (const [transport, player] of this.players) {
			player.leave = way?.connect(transport, player.isHost);
		}
	}

	// An editor hears how each link is doing.
	linkHere({ channel, closed, connection }: RtcLink, to: "guest" | "host") {
		const transport = inParts(dataChannelTransport(channel));
		const unlink = to === "host"
			? this.reachThrough(transport)
			: this.bring(transport);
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
		// (not held back while the page is hidden, as a timer is)
		const [here, out] = pipe({ "schedule": queueMicrotask });

		this.turn = true;
		this.bring(out, true);

		if (this.code === undefined) {
			this.host();
		}

		this.player.talk(here);
		this.goOnline();
	}

	beat() {
		this.player.beat();
		this.advance();

		if (Date.now() - this.keptAt >= KEEP_EVERY) {
			this.save();
		}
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
			this.own.pass(elapsed);

			// (once every other has said what it did in the last, and nobody waits for one that's gone)
			while (this.player.playOn()) {
				// (until the next isn't due, or isn't known)
			}

			this.draw();
		}

		for (const [team, side] of this.player.others) {
			for (const number of side.numbers) {
				const { kind, thing } = this.things[team].get(number) ?? {};
				const place = side.placeOf(number);

				if (place !== undefined && thing !== undefined) {
					this.approach(thing, place, this.limits.kinds[kind].speed, sinceDrawn * Math.max(1, this.speed));
					thing.setData("faces", side.facingOf(number));
				}
			}
		}
	}

	private get sides(): [string, Pick<OtherSide, "progressOf" | "swingOf">][] {
		return [
			...this.own === undefined
				? []
				: [
						[this.team, this.own] as [string, OwnSide]
					],
			...this.player.others
		];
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
				this.own?.pause();
			}

			this.clock = {
				"at": Date.now(),
				"time": this.now(),
				"speed": speed,
				"paused": paused
			};
		}
	}

	private draw() {
		const places = this.own.drawn();

		// (one that hadn't come to be after all is gone)
		for (const number of new Set([
			...this.things[this.team].keys(),
			...places.keys()
		])) {
			if (this.own.whoIs(number) === undefined && this.own.hasFallen(number)) {
				this.fall(this.team, number);
			}

			const thing = this.thingOf(this.team, number, this.own.whoIs(number));
			const place = places[number];

			if (thing !== undefined && place !== undefined) {
				Object.assign(thing, { "x": place.x / FP, "y": place.y / FP }).setData("faces", this.own.facingOf(number));
			}
		}
	}

	// (before it's gone from the scene, for whatever's to show it)
	private fall(team: string, number: number) {
		const { thing } = this.things[team].get(number) ?? {};

		if (thing !== undefined) {
			this.scene.events.emit("fell", thing);
		}
	}

	// Made as it's first drawn, and gone once nobody has its number.
	private thingOf(team: string, number: number, who: { "at": number; "kind": string } | undefined) {
		const things = this.things[team];
		const before = things.get(number);

		if (before?.at !== who?.at || before?.kind !== who?.kind) {
			before?.thing.destroy();
			things.delete(number);

			if (who !== undefined) {
				things.set(number, {
					...who,
					"thing": this.make(this.scene, team, who.kind)
				});
			}
		}

		return things.get(number)?.thing;
	}

	private numberOf(team: string, thing): number | undefined {
		return [
			...this.things[team] ?? []
		].find(([, each]) => each.thing === thing)?.[0];
	}

	invite(): string {
		this.code ??= crypto.randomUUID().slice(0, 8);
		this.player.sayHere();
		this.goOnline();

		return this.code;
	}

	private nameLink(to: "guest" | "host"): string {
		if (to === "host") {
			return to;
		}

		this.guests += 1;

		return `guest ${String(this.guests)}`;
	}

	// The referee is beside this page, and goes on with the match the last had, or that this page was in as it was reloaded.
	private host() {
		const { "state": now } = this.player;
		const state = now ?? (this.kept !== undefined && Date.now() - this.kept.at < KEPT_FOR
			? this.kept.state
			: undefined);
		const kept: KeptMatch | undefined = state === undefined
			? undefined
			: {
					...state,
					"teams": state.teams.filter((team) => !state.gone.includes(team)),
					...this.player.kept,
					"code": this.code ?? state.code
				};

		this.goBy(this.startReferee({ "limits": this.limits, "starts": this.starts, "kept": kept }));
		this.watching.log.info("hosting");
	}

	private follow({ code, fault, paused, speed, stepped }: State, isAnother: boolean) {
		// (whoever hosts may be a stranger, and one with no end to its speed would hold this page up)
		if (SPEEDS.includes(speed)) {
			this.goAt(speed, paused);
		}

		if (!isAnother && Number.isSafeInteger(stepped)) {
			this.clock.time += (stepped - this.stepped) * TICK;
		}

		if (stepped !== this.stepped) {
			this.stepped = stepped;
			this.advance();
		}

		if (fault !== undefined && fault !== this.saidOf) {
			this.watching.log.warn(fault);
		}

		this.saidOf = fault;

		if (code !== undefined) {
			this.goOnline();
		}
	}

	private join() {
		this.watching.log.info(`plays ${this.team}`);

		for (const team of this.teams) {
			this.startAgain(team, team === this.team);
		}

		this.draw();
		this.scene.events.emit("joined");
	}

	private see(changes: { "team": string; "came": number[]; "fell": number[]; "went": number[] }[]) {
		for (const { came, fell, team, went } of changes) {
			const side = this.player.others.get(team);
			const goes = went.map((number) => this.things[team].get(number)?.kind);

			for (const number of fell) {
				this.fall(team, number);
			}

			for (const number of new Set([
				...this.things[team].keys(),
				...side.numbers
			])) {
				const before = this.things[team].get(number)?.thing;
				const place = side.placeOf(number);
				const thing = this.thingOf(team, number, side.whoIs(number));

				if (thing !== undefined && (thing !== before || came.includes(number) || went.includes(number))) {
					Object.assign(thing, place === undefined
						? {}
						: { "x": place.x / FP, "y": place.y / FP });
					setInSight(thing, place !== undefined);
				}
			}

			for (const number of came) {
				this.watching.log.debug(`${team}'s ${side.whoIs(number).kind} comes into sight`);
			}

			for (const kind of goes) {
				this.watching.log.debug(`${team}'s ${kind} goes out of sight`);
			}
		}

		// (the next turn may be waiting for it)
		this.advance();
	}

	// With those a team began with, and nobody it made in another match.
	private startAgain(team: string, isInSight: boolean) {
		for (const number of new Set([
			...this.things[team].keys(),
			...this.starts[team].keys()
		])) {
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
		return things.map((thing) => this.numberOf(this.team, thing)).filter((unit) => unit !== undefined);
	}

	private placeAt(x: number, y: number): Place {
		const { across, down, tile } = this.limits.ground;

		return {
			"x": Math.round(Math.min(Math.max(x, 0), across * tile) * FP),
			"y": Math.round(Math.min(Math.max(y, 0), down * tile) * FP)
		};
	}

	// (it's kept with the next beat, not in a while)
	private order(order: Order): boolean {
		this.keptAt = 0;

		return this.player.order(order);
	}

	private build(kind: string, x: number, y: number): boolean {
		if (this.limits.kinds[kind]?.size === undefined) {
			throw new Error(`Unable to build ${named(kind)}.`);
		}

		const isBuilt = this.order({
			"build": kind,
			"to": this.placeAt(x, y)
		});

		if (isBuilt) {
			this.watching.log.debug(`${this.team} builds ${named(kind)} at ${String(Math.round(x))}, ${String(Math.round(y))}`);
		}

		return isBuilt;
	}

	private train(told: any[], kind: string) {
		const buildings = this.ownOf(told);

		if (buildings.length > 0) {
			this.order({ "train": buildings, "kind": kind });
			this.watching.log.debug(`${this.team}'s ${buildings.map((unit) => unit + 1).join(", ")} trains ${named(kind)}`);
		}
	}

	private cancel(told: any[], index?: number) {
		const buildings = this.ownOf(told);

		if (buildings.length > 0) {
			this.order({ "cancel": buildings, "index": index });
			this.draw();
			this.watching.log.debug(`${this.team} calls off ${buildings.map((unit) => unit + 1).join(", ")}${index === undefined
				? ""
				: `'s ${String(index + 1)}`}`);
		}
	}

	private stop(told: any[]) {
		const units = this.ownOf(told);

		if (units.length > 0) {
			this.order({ "stop": units });
			this.watching.log.debug(`${this.team} stops ${units.map((unit) => unit + 1).join(", ")}`);
		}
	}

	// (nobody attacks their own, or one that's gone)
	private attack(told: any[], other) {
		const units = this.ownOf(told);

		for (const team of this.player.others.keys()) {
			const number = this.numberOf(team, other);

			if (units.length > 0 && number !== undefined) {
				this.order({
					"attack": units,
					"who": { "team": team, "unit": number }
				});
				this.watching.log.debug(`${this.team} has ${units.map((unit) => unit + 1).join(", ")} attack ${team}'s ${this.things[team].get(number).kind}`);
			}
		}
	}

	private send(sent: any[], x: number, y: number, how: Parameters<Orders["send"]>[3]) {
		const units = this.ownOf(sent);

		if (units.length > 0) {
			this.order({
				...how,
				"send": units,
				"to": this.placeAt(x, y)
			});
			this.watching.log.debug(`${this.team} sends ${units.map((unit) => unit + 1).join(", ")}${how.isNext === true
				? " next"
				: ""} to ${String(Math.round(x))}, ${String(Math.round(y))}`);
		}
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
		const { keeps, state } = this.player;

		this.keptAt = Date.now();

		if (this.keep === undefined || this.own === undefined) {
			return;
		}

		this.keep.write({ "at": this.keptAt, "state": state, "side": keeps }).catch((error: unknown) => {
			this.watching.log.warn(`Unable to keep this side: ${String(error)}`);
		});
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
			"bring": (transport: Transport) => this.bring(transport),
			"nameLink": (to: "guest" | "host") => this.nameLink(to),
			...this.watching
		};

		for (;;) {
			try {
				const reached = await reach(`${this.name}-${this.code}`, joining);

				if (reached === undefined) {
					if (!this.hosting) {
						this.host();
					}

					return;
				}

				this.goBy({ "isHere": false, "connect": reached.connect });
				this.player.sayHere();
				await reached.hostGone;
				this.goBy(undefined);
			} catch (error) {
				this.watching.log.warn(`Unable to reach the match online: ${String(error)}`);

				if (!this.hosting) {
					this.host();
				}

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

// (a worker's timers aren't held back, so everyone's match goes on while the page that hosts it is hidden)
function startReferee({ kept, limits, starts }: Omit<RefereeOptions, "now">): Way {
	const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module" });
	const say = (message: ToWorker, ports: MessagePort[] = []) => { worker.postMessage(message, ports); };
	let count = 0;

	say({
		"start": {
			"ground": limits.ground.plain,
			"kinds": limits.kinds,
			"starts": starts,
			"kept": kept
		}
	});

	return {
		"isHere": true,
		"connect": function(transport, isHost) {
			const { port1, port2 } = new MessageChannel();
			const stop = bridge(transport, portTransport(port1));
			const number = count;

			count += 1;
			say({ "connect": number, "isHost": isHost }, [port2]);

			return () => {
				stop();
				port1.close();
				say({ "leave": number });
			};
		},
		"close": () => { worker.terminate(); }
	};
}

export function joinMatch(scene, { limits, make, name, teams }: Pick<MatchOptions, "limits" | "make" | "name" | "teams">): Match {
	const hub = createHub();
	const player = playerHere();
	const match = new Match(scene, {
		"hub": hub,
		"keep": keepHere(`${name} ${player}`),
		"limits": limits,
		"make": make,
		"name": name,
		"player": player,
		"startReferee": startReferee,
		"teams": teams
	});
	const here = new URL(location.href);

	match.code = here.searchParams.get("match") ?? undefined;

	// An editor watches, and carries none of the match.
	linkPreviewHost(hub);

	void match.remember().then(function() {
		// (the pages an editor serves are beside each other, and another editor's are elsewhere. One opened with a room only
		// meets those opened with it, as a test's are, with another match going on beside it)
		joinLobby(`${name} ${new URL("..", location.href).pathname} ${here.searchParams.get("room") ?? ""} ${match.code ?? ""}`, {
			"onHost": () => { match.takeTurn(); },
			"onLink": (link, to) => { match.linkHere(link, to); }
		});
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

export function groundOf(scene): Ground | undefined {
	return matches.get(scene)?.ground;
}

// How far up a building is, and what it's making.
export function progressOf(thing): Progress | undefined {
	return matches.get(thing.scene)?.progressOf(thing);
}

export function healthOf(thing) {
	return matches.get(thing.scene)?.healthOf(thing);
}

export function swingOf(thing) {
	return matches.get(thing.scene)?.swingOf(thing);
}

// How long the match has gone on for, as it's drawn, in ticks.
export function ticksOf(scene): number {
	return matches.get(scene)?.ticks ?? 0;
}

export function stepsLeft(thing): number {
	return matches.get(thing.scene)?.stepsLeft(thing) ?? 0;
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
