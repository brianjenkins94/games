import type { Box, Card, Edit, Holder, Names, Range } from "./read";
import { isEntry } from "@brianjenkins94/util/env";
import { readCards, wordsOf } from "./read";

interface Entry { "id": string; "icon": string; "title": string; "code": (names: { "thing": string; "way": string; "kind": string; "place": string; "fresh": (name: string) => string }) => string }

const holding = (head: string) => `${head} {\n}`;

export const LIBRARY: Entry[] = [
	{
		"id": "arrow",
		"icon": "keyboard",
		"title": "When an arrow key is pressed",
		"code": ({ fresh }) => holding(`const ${fresh("arrow")} = arrowPressed(scene);\n\nif (${fresh("arrow")} !== undefined)`)
	},
	{
		"id": "with",
		"icon": "user",
		"title": "With the player",
		"code": ({ fresh }) => `const [${fresh("player")}] = scene.query("player");`
	},
	{
		"id": "each",
		"icon": "repeat",
		"title": "For each",
		"code": ({ fresh, kind }) => holding(`for (const ${fresh("each")} of scene.query("${kind}"))`)
	},
	{
		"id": "next",
		"icon": "search",
		"title": "If there's something ahead",
		"code": ({ fresh, kind, thing, way }) => holding(`const ${fresh("found")} = nextTo(${thing}, ${way}, "${kind}");\n\nif (${fresh("found")} !== undefined)`)
	},
	{
		"id": "room",
		"icon": "circle-dot",
		"title": "If there's room ahead",
		"code": ({ thing, way }) => holding(`if (hasRoom(${thing}, ${way}))`)
	},
	{
		"id": "every",
		"icon": "list-checks",
		"title": "If every one is on another",
		"code": ({ kind, place }) => holding(`if (scene.query("${kind}").every((each) => scene.physics.overlap(each, scene.query("${place}"))))`)
	},
	{
		"id": "move",
		"icon": "arrow-right",
		"title": "Move one square",
		"code": ({ thing, way }) => `moveTo(${thing}, ${thing}.x + ${way}.x, ${thing}.y + ${way}.y);`
	},
	{
		"id": "say",
		"icon": "message-square",
		"title": "Say",
		"code": () => "alert(\"Hello!\");"
	},
	{
		"id": "stop",
		"icon": "octagon-x",
		"title": "Stop the game",
		"code": () => "scene.scene.pause();"
	}
];

const isBlank = (text: string) => text.trim() === "";
const isLong = (code: string) => code.includes("\n");
const takes = (code: string) => code.startsWith("const ");

// What's between two statements: a blank line around what takes several, and after what's taken before it's used.
function between(one: string, other: string): string {
	return isLong(one) || (takes(one) !== takes(other)) || (isLong(other) && !takes(one))
		? "\n\n"
		: "\n";
}

function indentAt(text: string, at: number): string {
	return /^[\t ]*/u.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))[0];
}

const codeOf = (text: string, { end, start }: Range) => text.slice(start, end);

function childrenOf(cards: Card[], holder: Holder): Card[] {
	return cards.filter((card) => card.in === holder);
}

// Where it goes among what its holder holds, and how what's on either side of it is set apart from it.
function putIn(text: string, holder: Holder, next: Card | undefined, before: Card | undefined, code: string): Edit {
	const outer = indentAt(text, holder.body.end - 1);
	const indent = outer + "\t";
	const from = before?.end ?? holder.body.start + 1;
	const to = next?.start ?? holder.body.end - 1;
	const lines = code.replaceAll(/\n(?=.)/gu, `\n${indent}`);
	const after = next === undefined
		? `\n${outer}`
		: between(code, codeOf(text, next)) + indent;

	// (a comment there stays with what's after it)
	if (!isBlank(text.slice(from, to))) {
		const start = text.lastIndexOf("\n", to - 1) + 1;

		return { "start": start, "end": to, "now": indent + lines + after };
	}

	return {
		"start": from,
		"end": to,
		"now": (before === undefined
			? "\n"
			: between(codeOf(text, before), code)) + indent + lines + after
	};
}

function takeOut(text: string, holder: Holder, card: Card, next: Card | undefined, before: Card | undefined): Edit {
	const outer = indentAt(text, holder.body.end - 1);
	const from = before?.end ?? holder.body.start + 1;
	const to = next?.start ?? holder.body.end - 1;

	if (!isBlank(text.slice(from, card.start)) || !isBlank(text.slice(card.end, to))) {
		return { "start": text.lastIndexOf("\n", card.start) + 1, "end": Math.min(text.indexOf("\n", card.end) + 1, to), "now": "" };
	}

	const apart = before === undefined || next === undefined
		? "\n"
		: between(codeOf(text, before), codeOf(text, next));

	return {
		"start": from,
		"end": to,
		"now": apart + outer + (next === undefined
			? ""
			: "\t")
	};
}

// The function's names can all be seen from inside it, so a new one is like none of them.
function freshIn(text: string): (name: string) => string {
	const used = (name: string) => new RegExp(String.raw`\b${name}\b`, "u").test(text);

	return function(name) {
		let fresh = name;

		for (let count = 2; used(fresh); count += 1) {
			fresh = name + String(count);
		}

		return fresh;
	};
}

function lastThat(names: Names, is: string): string | undefined {
	return [...names].findLast(([, named]) => named.is === is)?.[0];
}

// What's put in from the library is about what was found last where it's put, and says what it needs where there's nothing.
function written(text: string, { code }: Entry, holder: Holder, names: Names, kinds: string[]): string {
	let box = holder as Card | Box;

	while ("in" in box && box.in !== undefined) {
		box = box.in as Card | Box;
	}

	const [kind = "player", place = kind] = kinds.filter((each) => each !== "player");

	return code({
		"thing": lastThat(names, "thing") ?? "player",
		"way": lastThat(names, "way") ?? "arrow",
		"kind": kind,
		"place": place,
		"fresh": freshIn(codeOf(text, box))
	});
}

// Any piece it's the first to use is brought in, from where another file of the game's has it.
function broughtIn(text: string, code: string): Edit[] {
	return ["arrowPressed", "hasRoom", "moveTo", "nextTo"].filter((name) => code.includes(`${name}(`) && !new RegExp(String.raw`^(?:import .*|(?:export )?function )\b${name}\b`, "mu").test(text)).map(function(name): Edit {
		const from = name === "moveTo"
			? "../../util/phaser/things"
			: "./grid";
		const there = new RegExp(String.raw`(?<=^import \{[^}]*?)(?= \} from "${from.replaceAll(".", String.raw`\.`)}";$)`, "mu").exec(text);

		return there === null
			? {
					"start": 0,
					"end": 0,
					"now": `import { ${name} } from "${from}";\n${text.startsWith("import ")
						? ""
						: "\n"}`
				}
			: { "start": there.index, "end": there.index, "now": `, ${name}` };
	});
}

// What changes in the code when a card is moved, or an entry of the library's put in, before the card that's `index` in its
// holder now, or last. With no holder, the card is taken out.
export function dropped(text: string, { cards, kinds }: ReturnType<typeof readCards>, { card, entry, index, into }: { "card"?: Card; "entry"?: string; "into"?: Holder; "index"?: number }): Edit[] {
	const edits: Edit[] = [];
	const inside = into === undefined
		? []
		: childrenOf(cards, into);
	const at = index ?? inside.length;

	if (card !== undefined) {
		const siblings = childrenOf(cards, card.in);
		const place = siblings.indexOf(card);

		if (into === card.in && (at === place || at === place + 1)) {
			return [];
		}

		for (let holder = into; holder !== undefined; holder = (holder as Card).in) {
			if (holder === card) {
				throw new Error("A block can't go inside itself.");
			}
		}

		edits.push(takeOut(text, card.in, card, siblings[place + 1], siblings[place - 1]));
	}

	if (into !== undefined) {
		const code = card === undefined
			? written(text, LIBRARY.find(({ id }) => id === entry), into, inside[at]?.before ?? into.names, kinds)
			: codeOf(text, card).replaceAll(`\n${indentAt(text, card.start)}`, "\n");

		edits.push(putIn(text, into, inside[at], inside[at - 1], code), ...broughtIn(text, code));
	}

	return edits;
}

function edited(text: string, edits: Edit[]): string {
	return edits.toSorted((one, other) => other.start - one.start).reduce((now, { end, start, ...edit }) => now.slice(0, start) + edit.now + now.slice(end), text);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const level = ["pushable", "boulder", "crate", "target"];
	let text = "export function movePlayer(scene) {\n}\n";

	// each is one thing done: something dropped in a card, by its place in the list, or in the function, or a word changed
	function drop(what: Omit<Parameters<typeof dropped>[2], "into" | "card"> & { "card"?: number }, into?: number) {
		const read = readCards(text, level);

		text = edited(text, dropped(text, read, { ...what, "card": read.cards[what.card], "into": into === undefined
			? read.boxes[0]
			: read.cards[into] }));
	}

	const shown = () => readCards(text).cards.map(({ needs, sentence }) => [
		...sentence.map((part) => (typeof part === "string"
			? part
			: part.text)),
		...needs === undefined
			? []
			: ["!"]
	].join(" "));

	// Dozer's push, made from nothing by dropping seven things, with what they use brought in
	drop({ "entry": "arrow" });
	drop({ "entry": "with" }, 1);
	drop({ "entry": "next" }, 1);
	drop({ "entry": "room" }, 3);
	drop({ "entry": "move" }, 4);
	drop({ "entry": "room" }, 1);
	drop({ "entry": "move" }, 6);

	assert.equal(text, `import { moveTo } from "../../util/phaser/things";
import { arrowPressed, nextTo, hasRoom } from "./grid";

export function movePlayer(scene) {
	const arrow = arrowPressed(scene);

	if (arrow !== undefined) {
		const [player] = scene.query("player");
		const found = nextTo(player, arrow, "pushable");

		if (found !== undefined) {
			if (hasRoom(found, arrow)) {
				moveTo(found, found.x + arrow.x, found.y + arrow.y);
			}
		}

		if (hasRoom(player, arrow)) {
			moveTo(player, player.x + arrow.x, player.y + arrow.y);
		}
	}
}
`);

	// one that's moved takes all that's in it along, and moved back leaves the code as it was
	const push = text;

	drop({ "card": 3 }, 1);
	assert.deepEqual(shown(), [
		"Code",
		"When an arrow key is pressed",
		"With the player",
		"If there's room ahead of the player",
		"Move the player one square ahead",
		"If there's something pushable ahead of the player",
		"If there's room ahead of it",
		"Move it one square ahead"
	]);
	drop({ "card": 5, "index": 1 }, 1);
	assert.equal(text, push);

	// one that's taken out takes what's in it, and leaves nothing behind
	const { cards } = readCards(push);

	assert.equal(edited(push, dropped(push, readCards(push), {})), push);
	text = edited(push, dropped(push, { ...readCards(push), "cards": cards }, { "card": cards[3] }));
	assert.deepEqual(shown(), ["Code", "When an arrow key is pressed", "With the player", "If there's room ahead of the player", "Move the player one square ahead"]);
	assert.ok(!text.includes("found") && !text.includes("\n\n\n"));
	text = push;

	// away from where its thing was found, it's still that card, and says it needs one
	drop({ "card": 5, "index": 0 });
	assert.equal(shown()[1], "Move what? one square ahead !");

	process.exit();
}
