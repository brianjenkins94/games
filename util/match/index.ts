import type { Hub, RtcLink, Transport } from "@brianjenkins94/hub";
import type { Order, ThingState } from "../phaser/things";
import { createHub, dataChannelTransport, joinLobby } from "@brianjenkins94/hub";
import { linkPreviewHost, relayLoggerToHub, reportMetrics, watchPeerConnection } from "@brianjenkins94/observability";
import { carryOutOrders, shareThings } from "../phaser/things";

const BEAT = 50;
const HERE_EVERY = 1000;
const GONE_AFTER = 5000;
const RETRY = 5000;

interface Here { "player": string; "code"?: string }

interface Given { "player": string; "order": Order }

// Everyone keeps the last one the host said, so whoever hosts next goes on from it.
interface State { "seats": Record<string, string>; "things": ThingState[]; "code"?: string }

const matches = new WeakMap<object, Match>();

export class Match {
	code: string | undefined;
	hosting = false;
	readonly name: string;

	private readonly heard = new Map<string, number>();
	private readonly hub: Hub;
	private readonly player: string;
	private readonly scene;
	private readonly teams: string[];
	private readonly things: ReturnType<typeof shareThings>;
	private readonly watching;
	private advancedAt = performance.now();
	private guests = 0;
	private online = false;
	private saidHereAt = -Infinity;
	private seats: Record<string, string> = {};
	private turn = false;

	constructor(scene, hub: Hub, name: string, teams: string[], player: string) {
		this.hub = hub;
		this.name = name;
		this.player = player;
		this.scene = scene;
		this.teams = teams;
		this.watching = {
			"log": relayLoggerToHub(hub, name),
			"metrics": reportMetrics(hub, { "source": name })
		};
		this.things = shareThings(scene, (order) => { hub.publish(this.subject("order"), { "player": player, "order": order } satisfies Given); });

		hub.subscribe(this.subject("here"), (data) => { this.seat(data as Here); });
		hub.subscribe(this.subject("order"), (data) => { this.take(data as Given); });
		hub.subscribe(this.subject("state"), (data) => { this.follow(data as State); });
		matches.set(scene, this);
	}

	get team(): string | undefined {
		return this.teams.find((team) => this.seats[team] === this.player);
	}

	get full(): boolean {
		return this.teams.every((team) => this.seats[team] !== undefined);
	}

	// Another's page carries the match over its link, and nothing else of this page's or its editor's.
	link(transport: Transport) {
		return this.hub.link(transport, {
			"requests": [],
			"topics": [
				this.subject("here"),
				this.subject("order"),
				this.subject("state")
			]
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
			this.hub.publish(this.subject("state"), {
				"seats": this.seats,
				"things": this.things.read(),
				"code": this.code
			} satisfies State);
		}
	}

	// Everyone's things go on between what the host says, so they move smoothly, and with a page hidden too.
	advance() {
		const now = performance.now();

		carryOutOrders(this.scene, now - this.advancedAt);
		this.advancedAt = now;
	}

	invite(): string {
		this.code ??= crypto.randomUUID().slice(0, 8);
		this.saidHereAt = -Infinity;

		return this.code;
	}

	private subject(what: "here" | "order" | "state") {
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
		this.watching.log.info("hosting");

		for (const player of Object.values(this.seats)) {
			this.heard.set(player, performance.now());
		}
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
			}
		}
	}

	private take({ player, "order": { thing, x, y, speed } }: Given) {
		const team = this.things.nameOf(thing);

		if (this.hosting && team !== undefined && this.seats[team] === player && Number.isFinite(x) && Number.isFinite(y) && (speed === undefined || speed > 0)) {
			this.watching.log.debug(`${team} sends ${String(thing)} to ${String(Math.round(x))}, ${String(Math.round(y))}`);
			this.things.order({
				"thing": thing,
				"x": x,
				"y": y,
				"speed": speed
			});
		}
	}

	private follow({ seats, things, code }: State) {
		if (!this.hosting) {
			this.seats = seats;
			this.code = code ?? this.code;
			this.things.write(things);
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

export function joinMatch(scene, name: string, teams: string[]): Match {
	const hub = createHub();
	const match = new Match(scene, hub, name, teams, playerHere());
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
