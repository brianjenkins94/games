import type { Hub, RtcLink, Transport } from "@brianjenkins94/hub";
import type { Limits } from "./history";
import type { Look, OtherState, OwnState, Sealed, Seen, Shown } from "./sides";
import type { Place } from "./simulation";
import { createHub, dataChannelTransport, joinLobby } from "@brianjenkins94/hub";
import { linkPreviewHost, relayLoggerToHub, reportMetrics, watchPeerConnection } from "@brianjenkins94/observability";
import { sendOrders, setInSight } from "../phaser/things";
import { OtherSide, OwnSide } from "./sides";
import { FP } from "./simulation";

const BEAT = 50;
const HERE_EVERY = 1000;
const GONE_AFTER = 5000;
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
interface Seats { "id": string; "seats": Record<string, string>; "code"?: string }

// (between two players, and each says who it's for)
interface Between { "from": string; "to": string; "message": unknown }

interface Kept extends Seats { "at": number; "team"?: string; "own"?: OwnState; "others": Record<string, OtherState> }

export interface MatchOptions {
	"hub": Hub;
	"limits": Limits;
	"name": string;
	"player": string;
	"teams": string[];
	"now"?: () => number;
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
	private readonly now: () => number;
	private readonly others = new Map<string, { "team": string; "side": OtherSide }>();
	private readonly teams: string[];
	private readonly scene;
	private readonly units: Record<string, { "thing": any; "start": Place }[]>;
	private readonly watching;
	private advancedAt: number;
	private busy = Promise.resolve();
	private guests = 0;
	private id: string | undefined;
	private kept: Kept | undefined;
	private online = false;
	private own: { "team": string; "id": string; "side": OwnSide } | undefined;
	private saidHereAt = -Infinity;
	private seats: Record<string, string> = {};
	private turn = false;

	constructor(scene, { hub, keep, limits, name, now = Date.now, player, teams }: MatchOptions) {
		this.hub = hub;
		this.keep = keep;
		this.limits = limits;
		this.name = name;
		this.now = now;
		this.advancedAt = now();
		this.player = player;
		this.scene = scene;
		this.teams = teams;
		this.kept = JSON.parse(keep?.read() ?? "null") ?? undefined;
		this.watching = {
			"log": relayLoggerToHub(hub, name),
			"metrics": reportMetrics(hub, { "source": name })
		};
		// (each is known by its place in the level, which every page has)
		this.units = Object.fromEntries(teams.map((team) => [
			team,
			scene.query(team).map((thing) => ({
				"thing": thing,
				"start": {
					"x": Math.round(thing.x * FP),
					"y": Math.round(thing.y * FP)
				}
			}))
		]));

		for (const { thing } of Object.values(this.units).flat()) {
			setInSight(thing, false);
		}

		sendOrders(scene, (thing, x, y, speed) => { this.send(thing, x, y, speed); });
		hub.subscribe(this.subject("here"), (data) => { this.seat(data as Here); });
		hub.subscribe(this.subject("seats"), (data) => { this.follow(data as Seats); });
		this.hear("look", async (from, look) => { await this.answerLook(from, look as Look); });
		this.hear("sealed", async (from, sealed) => { await this.hearSealed(from, sealed as Sealed); });
		this.hear("seen", async (from, seen) => { await this.answerSeen(from, seen as Seen); });
		this.hear("shown", async (from, shown) => { await this.hearShown(from, shown as Shown); });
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

	get full(): boolean {
		return this.teams.every((team) => this.seats[team] !== undefined);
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

		this.advance();

		if (this.hosting) {
			this.hub.publish(this.subject("seats"), {
				"id": this.id,
				"seats": this.seats,
				"code": this.code
			} satisfies Seats);
		}

		for (const [player, { side }] of this.others) {
			this.tell("look", player, side.look());
		}
	}

	// A side is simulated here as time passes, with a page hidden too, and drawn as it is.
	advance() {
		const now = this.now();
		const elapsed = Math.min(now - this.advancedAt, AT_MOST);

		this.advancedAt = now;
		this.own?.side.advance(elapsed);

		if (this.own !== undefined) {
			this.draw();
		}

		for (const { side, team } of this.others.values()) {
			for (const [index, place] of side.places().entries()) {
				if (place !== undefined) {
					this.approach(this.units[team][index].thing, place, elapsed);
				}
			}
		}
	}

	private draw() {
		for (const [index, { x, y }] of this.own.side.drawn().entries()) {
			Object.assign(this.units[this.own.team][index].thing, { "x": x / FP, "y": y / FP });
		}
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

	private follow({ id, seats, code }: Seats) {
		if (!this.hosting) {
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
				"side": new OwnSide(this.units[team].map(({ start }) => start), this.limits, kept?.own)
			};

			for (const [each, units] of Object.entries(this.units)) {
				for (const { thing } of units) {
					setInSight(thing, each === team);
				}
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

				for (const { thing } of this.units[each]) {
					setInSight(thing, false);
				}

				this.others.set(player, {
					"team": each,
					"side": new OtherSide(this.units[each].map(({ start }) => start), this.limits, this.own.side, this.now, this.kept?.others[player])
				});
			}
		}
	}

	private send(thing, x: number, y: number, speed?: number) {
		const unit = this.own === undefined
			? -1
			: this.units[this.own.team].findIndex((each) => each.thing === thing);

		if (speed === undefined) {
			throw new Error("Unable to move a unit in a match with no speed.");
		}

		if (unit !== -1) {
			const { across, down, tile } = this.limits.ground;

			this.own.side.send(unit, {
				"x": Math.round(Math.min(Math.max(x, 0), across * tile) * FP),
				"y": Math.round(Math.min(Math.max(y, 0), down * tile) * FP)
			}, speed);
			this.watching.log.debug(`${this.own.team} sends ${String(unit + 1)} to ${String(Math.round(x))}, ${String(Math.round(y))}`);
		}
	}

	// One at a time, in the order they came, as each goes on from the last.
	private hear(topic: typeof TOPICS[number], listener: (from: string, message: unknown) => Promise<void>) {
		this.hub.subscribe(this.subject(topic), (data) => {
			const { from, to, message } = data as Between;

			if (to === this.player && this.others.has(from)) {
				this.busy = this.busy.then(async () => listener(from, message)).catch((error: unknown) => {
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
		const { team } = this.others.get(from);

		this.tell("shown", from, await this.own?.side.answerSeen(from, seen, this.units[team].length));
	}

	private async hearShown(from: string, shown: Shown) {
		const { side, team } = this.others.get(from);
		const before = side.fault;
		const changed = await side.hearShown(shown);

		for (const unit of changed?.came ?? []) {
			const { x, y } = side.places()[unit];
			const { thing } = this.units[team][unit];

			Object.assign(thing, { "x": x / FP, "y": y / FP });
			setInSight(thing, true);
			this.watching.log.debug(`${team}'s ${String(unit + 1)} comes into sight`);
		}

		for (const unit of changed?.went ?? []) {
			setInSight(this.units[team][unit].thing, false);
			this.watching.log.debug(`${team}'s ${String(unit + 1)} goes out of sight`);
		}

		if (side.fault !== before) {
			this.watching.log.warn(`${from} cheats: ${this.fault}`);
		}

		this.save();
	}

	private approach(thing, place: Place, elapsed: number) {
		const dx = place.x / FP - thing.x;
		const dy = place.y / FP - thing.y;
		const left = Math.hypot(dx, dy);
		// (twice as fast as one goes, to catch up with where it's just been said to be)
		const part = left > CLOSE || left === 0
			? 1
			: Math.min(1, 2 * this.limits.speed * elapsed / 1000 / left);

		Object.assign(thing, { "x": thing.x + dx * part, "y": thing.y + dy * part });
	}

	private save() {
		if (this.keep !== undefined && this.own !== undefined) {
			this.keep.write(JSON.stringify({
				"at": Date.now(),
				"id": this.id,
				"seats": this.seats,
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

export function joinMatch(scene, { limits, name, teams }: Pick<MatchOptions, "limits" | "name" | "teams">): Match {
	const hub = createHub();
	const player = playerHere();
	const match = new Match(scene, {
		"hub": hub,
		"keep": {
			"read": () => sessionStorage.getItem(`${name} ${player}`),
			"write": (text) => { sessionStorage.setItem(`${name} ${player}`, text); }
		},
		"limits": limits,
		"name": name,
		"player": player,
		"teams": teams
	});
	const here = new URL(location.href);

	match.code = here.searchParams.get("match") ?? undefined;

	// An editor watches, and carries none of the match.
	linkPreviewHost(hub);

	// (the pages an editor serves are beside each other, and another editor's are elsewhere)
	joinLobby(`${name} ${new URL("..", location.href).pathname} ${match.code ?? ""}`, {
		"onHost": () => { match.takeTurn(); },
		"onLink": (link, to) => { match.linkHere(link, to); }
	});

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

export function keepMoving(scene) {
	matches.get(scene)?.advance();
}
