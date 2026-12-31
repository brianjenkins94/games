import type { Transport } from "@brianjenkins94/hub";
import type { Limits, Start } from "./history";
import type { Order } from "./orders";
import type { Digests, FromReferee, Kept, Seen, State, ToReferee, Written } from "./referee";
import type { OtherSide, OwnSide } from "./sides";
import { isEntry } from "@brianjenkins94/util/env";
import { digestOf } from "./digest";
import { CHECK } from "./history";
import { Side } from "./sides";

const HERE_EVERY = 1000;
// What the referee doesn't have by then is said again.
const SAY_AGAIN = 500;
// How many of the last turns a page keeps its side as of, as another's may have come as far as one more or one less.
const LAST = 3;
// (and everyone's fingerprints, for one that has been away)
const LAST_DIGESTS = 240;

// What a page keeps of its side, for when it reloads, or for the next referee: how it was as the last few turns ended, and
// what it was told to do since, up to the last turn it has played and for the one after.
export interface KeptSide {
	"id": string;
	"team"?: string;
	"salt"?: string;
	"sides": [turn: number, text: string][];
	"orders": [turn: number, orders: Order[]][];
	"played": number;
	"digests": [turn: number, Digests][];
}

export interface PlayerOptions {
	"limits": Limits;
	// Who it is, which nobody but the referee is told.
	"player": string;
	"starts": Record<string, Start[]>;
	"kept"?: KeptSide;
	"now"?: () => number;
	"onMatch"?: (state: State, isAnother: boolean) => void;
	"onJoin"?: () => void;
	// The referee had its side somewhere else.
	"onRedone"?: () => void;
	"onSeen"?: (changes: { "team": string; "came": number[]; "fell": number[]; "went": number[] }[]) => void;
}

const nothingOf = (id: string): KeptSide => ({
	"id": id,
	"sides": [],
	"orders": [],
	"played": 0,
	"digests": []
});

// One player's part in a match: it plays their side, says what they had it do in each turn, and is told what it sees.
export class Player {
	code: string | undefined;
	state: State | undefined;

	private readonly options: PlayerOptions;
	private readonly now: () => number;
	// (as it is once it's kept)
	private part: KeptSide | undefined;
	private side: Side | undefined;
	// Whether its side isn't as the referee has it.
	private isOff = false;
	private isKeptWaiting = false;
	private saidAt = -Infinity;
	private saidHereAt = -Infinity;
	private stop: (() => void) | undefined;
	private transport: Transport | undefined;

	constructor(options: PlayerOptions) {
		this.options = options;
		this.now = options.now ?? (() => performance.now());
		this.remember(options.kept);
	}

	// What it kept, before it's in a match.
	remember(kept: KeptSide | undefined) {
		this.part = kept;
	}

	get own(): OwnSide | undefined {
		return this.side?.own;
	}

	get others(): Map<string, OtherSide> {
		return this.side?.others ?? new Map();
	}

	get team(): string | undefined {
		return this.side === undefined
			? undefined
			: this.part.team;
	}

	get keeps(): KeptSide | undefined {
		return this.part;
	}

	// What the next referee goes on from: the last turn but one that this page was told of, as nobody else's was told less.
	get kept(): Pick<Kept, "digests" | "from"> {
		const { digests, sides } = this.part ?? nothingOf("");
		const from = Math.max(sides[0]?.[0] ?? 0, (digests.at(-2) ?? digests.at(-1))?.[0] ?? 0);

		return { "from": from, "digests": digests.filter(([turn]) => turn <= from) };
	}

	// The last turn it was told what it saw in.
	private get heard(): number {
		return this.isOff
			? -1
			: this.part?.sides.at(-1)?.[0] ?? -1;
	}

	// To a referee, or to another one.
	talk(transport: Transport): () => void {
		this.hush();
		this.transport = transport;
		this.stop = transport.listen((message) => { this.hear(message); });
		this.sayHere();

		// (it may be talking to another by then)
		return () => {
			if (this.transport === transport) {
				this.hush();
			}
		};
	}

	private hush() {
		this.stop?.();
		this.stop = undefined;
		this.transport = undefined;
	}

	tell(message: ToReferee) {
		this.transport?.send(message);
	}

	beat() {
		if (this.now() - this.saidHereAt >= HERE_EVERY) {
			this.sayHere();
		}
	}

	sayHere() {
		this.saidHereAt = this.now();
		this.tell({
			"here": {
				"player": this.options.player,
				"id": this.part?.id,
				"team": this.part?.team,
				"heard": this.heard,
				"code": this.code
			}
		});
	}

	// Its side does it from the next turn on, and so does the referee's, which is told as that's played. Whether there was
	// anything to it.
	order(order: Order): boolean {
		if (this.side?.own.obey(order) !== true) {
			return false;
		}

		const { orders, played } = this.part;

		if (orders.at(-1)?.[0] !== played + 1) {
			orders.push([played + 1, []]);
		}

		orders.at(-1)[1].push(order);

		return true;
	}

	// The next turn, once it's due and what was seen in the last is known.
	playOn(): boolean {
		if (this.own?.isDue !== true) {
			return false;
		}

		if (this.heard !== this.own.latest || this.transport === undefined) {
			this.isKeptWaiting = true;

			return false;
		}

		// (while it's paused all the time there is was stepped)
		if (this.isKeptWaiting && !this.state.paused) {
			this.own.letGo();
		}

		this.isKeptWaiting = false;

		this.side.playTurn();
		this.part.played = this.own.latest;
		this.sayOrders(this.own.latest);

		return true;
	}

	private hear({ match, seen, yours }: Partial<Record<"match", State> & Record<"seen", Seen> & Record<"yours", Extract<FromReferee, { "yours": unknown }>["yours"]>>) {
		if (match !== undefined) {
			this.hearMatch(match);
		} else if (yours !== undefined) {
			this.hearYours(yours);
		} else if (seen !== undefined) {
			this.hearSeen(seen);
		}
	}

	private hearMatch(state: State) {
		const isAnother = state.id !== this.state?.id;
		const isNew = isAnother || state.by !== this.state.by;

		this.state = state;
		this.code = state.code ?? this.code;

		if (isNew) {
			this.isOff = false;
			this.saidAt = -Infinity;
		}

		if (this.part?.id !== state.id || (this.part.team !== undefined && this.part.team !== state.team)) {
			this.part = nothingOf(state.id);
			this.side = undefined;
		}

		// (as it kept it)
		if (this.side === undefined && this.part.sides.length > 0) {
			this.begin();
			this.options.onJoin?.();
		}

		this.options.onMatch?.(state, isAnother);

		if (isNew) {
			this.sayHere();
		}

		if (this.side !== undefined && (state.have ?? -1) < this.own.latest && this.now() - this.saidAt >= SAY_AGAIN) {
			this.saidAt = this.now();

			if (state.have === undefined) {
				this.bring(state.from);
			} else {
				for (let turn = state.have + 1; turn <= this.own.latest; turn += 1) {
					this.sayOrders(turn);
				}
			}
		}
	}

	// Its side goes on from how it last was. What it was told to do in a turn it had played is done as it was, and the rest is
	// for the next.
	private begin() {
		const { limits, starts } = this.options;
		const { part } = this;
		const { orders, played, sides, team } = part;
		const [turn, text] = sides.at(-1);
		const next = orders.filter(([each]) => each > played).flatMap(([, given]) => given);

		part.orders = orders.filter(([each]) => each <= played);
		part.played = turn;
		this.isOff = false;
		this.side = new Side(team, starts, limits, text);

		if (played === turn + 1) {
			for (const order of part.orders.find(([each]) => each === played)?.[1] ?? []) {
				this.own.obey(order);
			}

			this.side.playTurn();
			part.played = played;
		}

		for (const order of next) {
			this.order(order);
		}
	}

	private bring(from: number) {
		const { id, salt, sides } = this.part;
		const [turn, text] = sides.findLast(([each]) => each <= from) ?? sides[0];

		this.tell({
			"side": {
				"id": id,
				"turn": turn,
				"salt": salt,
				"text": text
			}
		});

		for (let each = from + 1; each <= this.own.latest; each += 1) {
			this.sayOrders(each);
		}
	}

	private hearYours({ digests, id, salt, text, turn }: Written & { "digests": KeptSide["digests"] }) {
		// (one that comes twice, or late, has nothing new)
		if (this.state?.team === undefined || id !== this.state.id || turn <= this.heard) {
			return;
		}

		const hasJoined = this.side === undefined;

		Object.assign(this.part, {
			"team": this.state.team,
			"salt": salt,
			"sides": [
				[turn, text]
			],
			"digests": digests
		});
		this.begin();

		if (hasJoined) {
			this.options.onJoin?.();
		} else {
			this.options.onRedone?.();
		}

		this.options.onSeen?.([...this.others].map(([team, other]) => ({
			"team": team,
			"came": other.numbers.filter((number) => other.isInSight(number)),
			"fell": [],
			"went": []
		})));
		this.sayHere();
	}

	private hearSeen({ digests, id, losses, others, turn }: Seen) {
		const { part } = this;

		if (id !== part?.id || (this.side !== undefined && (turn !== this.own.latest || turn !== this.heard + 1))) {
			return;
		}

		part.digests = [
			...part.digests.filter(([each]) => each < turn),
			[turn, digests] satisfies KeptSide["digests"][number]
		].slice(-LAST_DIGESTS);

		if (this.side === undefined) {
			return;
		}

		this.side.lose(losses);

		const changes = this.side.hear(others);

		this.isOff = digestOf(part.salt, this.side.text) !== digests[part.team];

		if (this.isOff) {
			this.sayHere();
		} else {
			part.sides = [
				...part.sides,
				[turn, this.side.text] satisfies KeptSide["sides"][number]
			].slice(-LAST);
			part.orders = part.orders.filter(([each]) => each > part.sides[0][0]);
		}

		this.options.onSeen?.(changes);
	}

	private sayOrders(turn: number) {
		const { id, orders } = this.part;

		this.saidAt = this.now();
		this.tell({
			"orders": {
				"id": id,
				"turn": turn,
				"orders": orders.find(([each]) => each === turn)?.[1] ?? []
			}
		});
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Ground, shapeOfBuilding } = await import("./ground");
	const { Referee } = await import("./referee");
	const { octagon } = await import("./shape");
	const { FP, TICK } = await import("./simulation");

	const kinds = {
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
	};
	const limits = {
		"ground": new Ground({ "height": 100, "tilewidth": 32, "width": 100 }, () => false),
		"kinds": kinds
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
				...at(30, 5),
				"kind": "walker"
			}
		]
	};
	let time = 0;
	const now = () => time;
	const posts: (() => void)[] = [];
	const pages = new Set<Player>();
	let referee: InstanceType<typeof Referee>;

	const refereed = (kept?: ConstructorParameters<typeof Referee>[0]["kept"], from: Record<string, Start[]> = starts) => {
		referee = new Referee({
			"limits": limits,
			"starts": from,
			"now": now,
			"kept": kept
		});
		pages.clear();
	};

	// each message is as it would be on the way, and comes once whoever sent it is done
	function linkTo(page: Player) {
		const heard: Record<string, (message: unknown) => void> = {};
		const end = (mine: string, theirs: string): Transport => ({
			"send": (message) => { posts.push(() => { heard[theirs]?.(JSON.parse(JSON.stringify(message))); }); },
			"listen": (listener) => {
				heard[mine] = listener;

				return () => { delete heard[mine]; };
			}
		});

		const leave = referee.connect(end("referee", "page"));

		const hush = page.talk(end("page", "referee"));

		pages.add(page);

		return () => {
			leave();
			hush();
			pages.delete(page);
		};
	}

	const opened = (player: string, options: Partial<PlayerOptions> = {}) => new Player({
		"limits": limits,
		"player": player,
		"starts": starts,
		"now": now,
		...options
	});

	function play(turns: number) {
		for (let tick = 0; tick < turns * CHECK; tick += 1) {
			time += TICK;
			referee.beat();

			for (const page of pages) {
				page.beat();
				page.own?.pass(TICK);
			}

			do {
				posts.splice(0).forEach((post) => { post(); });

				for (const page of pages) {
					page.playOn();
				}
			} while (posts.length > 0);
		}
	}

	const inSight = (page: Player, team: string) => page.others.get(team).near().map(({ x, y }) => [x, y].map((each) => each / (32 * FP) - 0.5));
	const places = (page: Player) => page.own.places().map(({ x, y }) => [x, y]);

	refereed();

	const blue = opened("one");
	let leave = linkTo(blue);

	play(40);
	assert.equal(blue.team, "blue");

	// one who comes to a match long begun starts from where it is
	const red = opened("another");

	linkTo(red);
	play(4);
	assert.equal(red.team, "red");
	assert.ok(Math.abs(red.own.latest - blue.own.latest) <= 1 && red.own.latest > 40, String(red.own.latest));

	// a third is turned away
	const third = opened("a third");
	const turnedAway = linkTo(third);

	play(4);
	assert.deepEqual([third.team, third.state.teams], [
		undefined,
		["blue", "red"]
	]);
	turnedAway();

	// one that has waited for another goes on evenly, not a turn at once and then nothing until the next
	leave();
	play(3);
	leave = linkTo(blue);
	play(12);

	for (let tick = 0; tick < 2 * CHECK; tick += 1) {
		const drawn = [blue, red].map((page) => page.own.drawnAt);

		play(1 / CHECK);
		assert.ok([blue, red].every((page, index) => Math.abs(page.own.drawnAt - drawn[index] - 1) < 0.1), `${String(drawn)} to ${String([blue, red].map((page) => page.own.drawnAt))}`);
	}

	// each is told what it sees and no more, by numbers that don't say how many others there are
	blue.order({ "train": [1], "kind": "walker" });
	blue.order({ "train": [1], "kind": "walker" });
	play(20);
	assert.equal(blue.own.near().length, 4);
	assert.deepEqual([
		inSight(red, "blue"),
		inSight(blue, "red")
	], [[], []]);
	blue.order({ "send": [3], "to": at(27, 5) });
	play(60);
	assert.deepEqual(inSight(red, "blue"), [
		[27, 5]
	]);
	assert.equal(red.others.get("blue").numbers.length, 3);
	assert.ok(red.others.get("blue").numbers.at(-1) > 1000);
	assert.deepEqual(inSight(blue, "red"), [
		[30, 5]
	]);

	// another referee goes on with it from what each page has of its own side, one of which has just loaded
	const before = [blue, red].map(places);
	const handOver = (page: Player) => {
		const { id, paused, speed, stepped, teams } = page.state;

		return {
			"id": id,
			"teams": teams,
			...page.kept,
			"speed": speed,
			"paused": paused,
			"stepped": stepped
		};
	};

	const again = opened("one", {
		"kept": JSON.parse(JSON.stringify(blue.keeps))
	});

	leave();
	refereed(handOver(red));
	leave = linkTo(again);
	linkTo(red);
	play(8);
	assert.deepEqual([again, red].map(places), before);
	assert.deepEqual([
		inSight(red, "blue"),
		inSight(again, "red")
	], [
		[
			[27, 5]
		],
		[
			[30, 5]
		]
	]);
	assert.equal(red.state.fault, undefined);

	// the others go on without one that isn't heard from, whose side does what it was told to before
	again.order({ "send": [3], "to": at(5, 20) });
	play(8);

	const gone = red.own.latest;

	leave();
	play(16);
	assert.ok(red.own.latest - gone <= 1);
	assert.equal(red.state.late, "blue");
	play(20);
	assert.deepEqual(red.state.gone, ["blue"]);
	assert.ok(red.own.latest > gone + 5, String(red.own.latest - gone));
	leave = linkTo(again);
	play(100);
	assert.deepEqual(red.state.gone, []);
	assert.ok(Math.abs(red.own.latest - again.own.latest) <= 1);
	assert.deepEqual(places(again)[3], [at(5, 20).x, at(5, 20).y]);

	// a page whose side comes to be elsewhere, as one that plays it any other way would, has it put back
	again.own.send([0], at(20, 9));
	play(20);
	assert.deepEqual(places(again)[0], [at(5, 5).x, at(5, 5).y]);
	again.order({ "send": [0], "to": at(8, 5) });
	play(20);
	assert.deepEqual(places(again)[0], [at(8, 5).x, at(8, 5).y]);

	// and a match goes on without one who never comes to the next referee
	leave();
	refereed(handOver(red));
	linkTo(red);

	const { latest } = red.own;

	play(60);
	assert.ok(red.own.latest > latest + 10, String(red.own.latest - latest));
	assert.deepEqual(red.state.gone, ["blue"]);

	// two that would come out on the same ground at once don't: one does, and the other after it, and the rest go
	// where they were going
	const camps = {
		"blue": [
			{
				...at(5, 5),
				"kind": "barracks"
			},
			{
				...at(3, 9),
				"kind": "walker"
			}
		],
		"red": [
			{
				...at(9, 5),
				"kind": "barracks"
			},
			{
				...at(13, 9),
				"kind": "walker"
			}
		]
	};

	refereed(undefined, camps);

	const sides = ["one", "another"].map((player) => opened(player, { "starts": camps }));

	sides.forEach(linkTo);
	play(4);

	for (const side of sides) {
		side.order({ "train": [0], "kind": "walker" });
		side.order({ "send": [0], "to": at(7, 5) });
	}

	sides[0].order({ "send": [1], "to": at(3, 40) });
	sides[1].order({ "send": [1], "to": at(13, 40) });
	play(70);

	const [sooner, later] = sides.map(({ own }) => own.whoIs(2).at);

	assert.equal(later - sooner, CHECK);
	assert.deepEqual(sides.map(({ own }) => own.near().length), [3, 3]);
	assert.deepEqual(sides.map((side) => places(side)[1]), [
		at(3, 40),
		at(13, 40)
	].map(({ x, y }) => [x, y]));
	assert.equal(sides[0].state.fault, undefined);
}
