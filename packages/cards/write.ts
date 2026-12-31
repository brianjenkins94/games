import type { Card, Edit, Holder, Names, Range, Read, Taken } from "./read";
import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";
import { readCards, theOne, wordsOf } from "./read";

// What's there to be written about: the last thing found, or else one there's one of, and another, and kinds from the level.
interface Given { "thing": string; "other": string; "sign": string; "touched": string; "wall": string; "way": string; "kind": string; "place": string; "drawn": string; "fresh": (name: string) => string }

interface Entry { "id": string; "icon": string; "title": string; "code": (names: Given) => string }

// What a kind of thing is called in code: a "red ghost" is `redGhost`.
function nameOf(kind: string): string {
	const name = kind.replaceAll(/\W+(\w?)/gu, (_, letter: string) => letter.toUpperCase());

	return ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, name).scan() === ts.SyntaxKind.Identifier
		? name
		: `the${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

const holding = (head: string) => `${head} {\n}`;

export const LIBRARY: Entry[] = [
	{
		"id": "arrow",
		"icon": "keyboard",
		"title": "When an arrow key is pressed",
		"code": ({ fresh }) => holding(`const ${fresh("arrow")} = arrowPressed(scene);\n\nif (${fresh("arrow")} !== undefined)`)
	},
	{
		"id": "seconds",
		"icon": "hourglass",
		"title": "Every few seconds",
		"code": () => holding("if (everySeconds(scene, 5))")
	},
	{
		"id": "each",
		"icon": "repeat",
		"title": "For each",
		"code": ({ fresh, kind }) => holding(`for (const ${fresh(nameOf(kind))} of scene.query("${kind}"))`)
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
		"id": "touches",
		"icon": "circle-dot",
		"title": "If it touches something",
		"code": ({ thing, touched }) => holding(`if (scene.physics.overlap(${thing}, scene.query("${touched}")))`)
	},
	{
		"id": "none",
		"icon": "search",
		"title": "If there's none left",
		"code": ({ kind }) => holding(`if (scene.query("${kind}").length === 0)`)
	},
	{
		"id": "steer",
		"icon": "keyboard",
		"title": "Arrow keys move it",
		"code": ({ thing }) => `steer(${thing}, 160);`
	},
	{
		"id": "towards",
		"icon": "arrow-right",
		"title": "Move towards something",
		"code": ({ other, thing }) => `scene.physics.moveToObject(${thing}, ${other}, 50);`
	},
	{
		"id": "stops",
		"icon": "minus",
		"title": "Something stops it",
		"code": ({ thing, wall }) => `scene.physics.collide(${thing}, scene.query("${wall}"));`
	},
	{
		"id": "move",
		"icon": "arrow-right",
		"title": "Move one square",
		"code": ({ thing, way }) => `moveTo(${thing}, ${thing}.x + ${way}.x, ${thing}.y + ${way}.y);`
	},
	{
		"id": "put",
		"icon": "plus",
		"title": "Put something there",
		"code": ({ drawn, thing }) => `putAt(${thing}, "${drawn}");`
	},
	{
		"id": "remove",
		"icon": "trash-2",
		"title": "Remove it",
		"code": ({ thing }) => `${thing}.destroy();`
	},
	{
		"id": "give",
		"icon": "plus",
		"title": "Give it some",
		"code": ({ thing }) => `${thing}.incData("score", 1);`
	},
	{
		"id": "show",
		"icon": "app-window",
		"title": "Show how many it has",
		"code": ({ sign, thing }) => `${sign}.setText(${thing}.getData("score"));`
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
	},
	{
		"id": "restart",
		"icon": "rotate-ccw",
		"title": "Start again",
		"code": () => "scene.scene.restart();"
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

// The function's names can all be seen from inside it, so a new one is like none of them.
function freshIn(text: string): (name: string) => string {
	const code = text.replaceAll(/"(?:[^"\\]|\\.)*"/gu, "\"\"");
	const used = (name: string) => new RegExp(String.raw`\b${name}\b`, "u").test(code);

	return function(name) {
		let fresh = name;

		for (let count = 2; used(fresh); count += 1) {
			fresh = name + String(count);
		}

		return fresh;
	};
}

// All that a holder holds, and what's on either side of one of them, or of where the next is.
function among({ cards, taken }: Read, holder: Holder): Card[] {
	return [...cards, ...taken].filter((card) => card.in === holder).toSorted((one, other) => one.start - other.start);
}

function takeOut(text: string, read: Read, card: Card): Edit {
	const holder = card.in;
	const all = among(read, holder);
	const [before, next] = [all[all.indexOf(card) - 1], all[all.indexOf(card) + 1]];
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

function edited(text: string, edits: Edit[]): string {
	return edits.toSorted((one, other) => other.start - one.start).reduce((now, { end, start, ...edit }) => now.slice(0, start) + edit.now + now.slice(end), text);
}

function boxOf(holder: Holder): Holder {
	const outer = (holder as Card).in;

	return outer === undefined
		? holder
		: boxOf(outer);
}

const THE = /\bthe\(("(?:[^"\\]|\\.)*")\)/gu;

// Until it's known what the code calls each thing there's one of, it's written as a name, so what it's in reads as its card.
function named(code: string): { "code": string; "held": string[] } {
	const held: string[] = [];

	return {
		"code": code.replaceAll(THE, function(_, kind: string) {
			if (!held.includes(kind)) {
				held.push(kind);
			}

			return `__${held.indexOf(kind)}`;
		}),
		"held": held
	};
}

// Each is then called what the code there already calls it, or found at the top of its rule.
function settled(text: string, held: string[], { level }: Read): string {
	const at = /\b__(\d+)\b/u.exec(text);

	if (at === null) {
		return text;
	}

	const read = readCards(text, level);
	const kind = JSON.parse(held[Number(at[1])]);
	const holds = ({ body }: Holder) => body.start < at.index && at.index < body.end;
	const box = read.boxes.find(holds);
	const there = read.taken.findLast((each) => each.one === kind && holds(each.in) && each.end < at.index);
	const name = there?.name ?? freshIn(codeOf(text, box.body))(nameOf(kind));
	const edits = [{ "start": at.index, "end": at.index + at[0].length, "now": name }];

	if (there === undefined) {
		const all = among(read, box);
		const first = all.findIndex((each) => !read.taken.includes(each as Taken));

		edits.push(putIn(text, box, all[first], all[first - 1], `const [${name}] = scene.query("${kind}");`));
	}

	return settled(edited(text, edits), held, read);
}

const isIdle = ({ named }: Taken) => named.length === 1;

// A thing that's found and no longer used isn't found any more. (one that wasn't used before is someone's, and is left)
function tidied(text: string, idle: number, { level }: Read): string {
	const read = readCards(text, level);
	const unused = read.taken.filter(isIdle);

	return unused.length > idle
		? tidied(edited(text, [takeOut(text, read, unused.at(-1))]), idle, read)
		: text;
}

function finished(text: string, held: string[], read: Read): string {
	return tidied(settled(text, held, read), read.taken.filter(isIdle).length, read);
}

// The code once a word of a card's is another. What a thing's called goes with what it is.
export function filled(text: string, read: Read, card: Card, index: number, now: string): string {
	const { "named": names = [], spots, "text": was } = wordsOf(card)[index];
	const [first] = names;
	const isNamedForIt = first !== undefined && new RegExp(String.raw`^${nameOf(was)}\d*$`, "u").test(codeOf(text, first));
	const { code, held } = named(now);

	return finished(edited(text, [
		...spots.map((spot) => ({ ...spot, "now": code })),
		...isNamedForIt
			? names.map((spot) => ({ ...spot, "now": freshIn(codeOf(text, boxOf(card).body))(nameOf(JSON.parse(now))) }))
			: []
	]), held, read);
}

// What's put in from the library is about what was found last where it's put, or what there's one of, the player first.
function written(text: string, { code }: Entry, holder: Holder, names: Names, { kinds, "level": { drawn, many, ones, signs, walls } }: Read): string {
	const found = [...names].filter(([, { is, one }]) => is === "thing" && one === undefined).map(([name]) => name).toReversed();
	const single = [
		...new Set([
			...[...names.values()].flatMap(({ one }) => one ?? []),
			...ones
		])
	].toSorted((one, other) => Number(other === "player") - Number(one === "player"));
	const [thing = theOne("player"), other = thing] = [...found, ...single.map(theOne)];
	const way = [...names].findLast(([, { is }]) => is === "way")?.[0] ?? "arrow";
	const several = [...many, ...kinds].filter((kind) => !single.includes(kind) && kind !== "player");
	const [kind = "player", place = kind] = new Set(several);

	return code({
		"thing": thing,
		"other": other,
		"sign": signs.length === 0
			? other
			: theOne(signs[0]),
		"touched": thing === theOne("player")
			? kind
			: "player",
		"wall": walls[0] ?? kind,
		"way": way,
		"kind": kind,
		"place": place,
		"drawn": several.find((each) => drawn.includes(each)) ?? kind,
		"fresh": freshIn(codeOf(text, boxOf(holder).body))
	});
}

// A card's code as it is anywhere else, where what it's about and there's one of may be called something else.
function carried(text: string, card: Card, { taken }: Read): string {
	const inside = (range: Range) => card.start <= range.start && range.end <= card.end;
	const about = taken.filter((each) => !inside(each)).flatMap(({ "named": names, one }) => names.filter(inside).map(({ end, start }) => ({ "start": start - card.start, "end": end - card.start, "now": theOne(one) })));

	return edited(codeOf(text, card), about).replaceAll(`\n${indentAt(text, card.start)}`, "\n");
}

const PIECES = {
	"arrowPressed": "grid",
	"everySeconds": "time",
	"hasRoom": "grid",
	"moveTo": "things",
	"nextTo": "grid",
	"putAt": "Tilemap",
	"steer": "steer"
};

// Any piece it's the first to use is brought in, from what games share.
function broughtIn(text: string, code: string): Edit[] {
	return Object.keys(PIECES).filter((name) => new RegExp(String.raw`(?<![.\w])${name}\(`, "u").test(code) && !new RegExp(String.raw`^(?:import .*|(?:export )?function )\b${name}\b`, "mu").test(text)).map(function(name): Edit {
		const from = `../../util/phaser/${PIECES[name]}`;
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

// The code once a card is moved, or an entry of the library's put in, before the card that's `index` in its holder now, or
// last. With no holder, the card is taken out.
export function dropped(text: string, read: Read, { card, entry, index, into }: { "card"?: Card; "entry"?: string; "into"?: Holder; "index"?: number }): string {
	const inside = read.cards.filter((each) => each.in === into);
	const at = index ?? inside.length;
	const edits: Edit[] = [];

	if (card !== undefined) {
		const place = inside.indexOf(card);

		if (place !== -1 && (at === place || at === place + 1)) {
			return text;
		}

		for (let holder = into; holder !== undefined; holder = (holder as Card).in) {
			if (holder === card) {
				throw new Error("A block can't go inside itself.");
			}
		}

		edits.push(takeOut(text, read, card));
	}

	if (into === undefined) {
		return finished(edited(text, edits), [], read);
	}

	const next = inside.at(at);
	const all = among(read, into);
	const { code, held } = named(card === undefined
		? written(text, LIBRARY.find(({ id }) => id === entry), into, next?.before ?? into.names, read)
		: carried(text, card, read));

	edits.push(putIn(text, into, next, next === undefined
		? all.at(-1)
		: all[all.indexOf(next) - 1], code), ...broughtIn(text, code));

	return finished(edited(text, edits), held, read);
}

// What to change in one text to have the other: the lines that aren't in both, and of those only what differs.
export function changes(was: string, now: string): Edit[] {
	const [old, fresh] = [was, now].map((text) => text.split(/(?<=\n)/u));
	// (how many lines are the same in both, from here on)
	const same = Array.from({ "length": old.length + 1 }, () => new Uint32Array(fresh.length + 1));

	for (let one = old.length - 1; one >= 0; one -= 1) {
		for (let other = fresh.length - 1; other >= 0; other -= 1) {
			same[one][other] = old[one] === fresh[other]
				? same[one + 1][other + 1] + 1
				: Math.max(same[one + 1][other], same[one][other + 1]);
		}
	}

	const edits: Edit[] = [];
	let [one, other, start] = [0, 0, 0];

	while (one < old.length || other < fresh.length) {
		let [gone, come] = ["", ""];

		while ((one < old.length || other < fresh.length) && (one === old.length || other === fresh.length || old[one] !== fresh[other])) {
			if (other === fresh.length || (one < old.length && same[one + 1][other] >= same[one][other + 1])) {
				gone += old[one];
				one += 1;
			} else {
				come += fresh[other];
				other += 1;
			}
		}

		if (gone !== come) {
			let [head, tail] = [0, 0];

			while (head < Math.min(gone.length, come.length) && gone[head] === come[head]) {
				head += 1;
			}

			while (tail < Math.min(gone.length, come.length) - head && gone.at(-1 - tail) === come.at(-1 - tail)) {
				tail += 1;
			}

			edits.push({ "start": start + head, "end": start + gone.length - tail, "now": come.slice(head, come.length - tail) });
		}

		start += gone.length + (old[one]?.length ?? 0);
		one += 1;
		other += 1;
	}

	return edits;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { levelOf } = await import("./level");

	const inLevel = (names: string[], counts: string) => levelOf([`${names.map((name) => `level.addTileset("${name}", _${["boulder", "crate"].includes(name)
		? ", [being(\"pushable\")]"
		: ""});`).join("")}level.addObjectLayer("objects").bitblt(0, 0, [[${counts}]]).addText("sign", 0, 0);`]);
	let level = inLevel(["player", "boulder", "crate", "target"], "1, 2, 2, 3, 3, 4, 4");
	let text = "export function movePlayer(scene) {\n}\n";

	function become(now: string) {
		// (what's changed is only what differs, and comes to the same)
		assert.equal(edited(text, changes(text, now)), now);
		text = now;
	}

	// each is one thing done: something dropped in a card, by its place in the list, or in a function, or a word changed
	function drop(what: Omit<Parameters<typeof dropped>[2], "into" | "card"> & { "card"?: number }, into?: number | string) {
		const read = readCards(text, level);

		become(dropped(text, read, { ...what, "card": read.cards[what.card], "into": typeof into === "number"
			? read.cards[into]
			: read.boxes.find(({ name }) => into === undefined || name === into) }));
	}

	function choose(card: number, index: number, title: string) {
		const read = readCards(text, level);

		become(filled(text, read, read.cards[card], index, wordsOf(read.cards[card])[index].choices.find((choice) => choice.title === title).now));
	}

	const shown = () => readCards(text).cards.filter(({ kind }) => kind !== "code").map(({ needs, sentence }) => [
		...sentence.map((part) => (typeof part === "string"
			? part
			: part.text)),
		...needs === undefined
			? []
			: ["!"]
	].join(" "));

	// Dozer's push, made from nothing by dropping six things, with what they use brought in and the player found
	drop({ "entry": "arrow" });
	drop({ "entry": "next" }, 1);
	drop({ "entry": "room" }, 2);
	drop({ "entry": "move" }, 3);
	drop({ "entry": "room" }, 1);
	drop({ "entry": "move" }, 5);

	assert.equal(text, `import { moveTo } from "../../util/phaser/things";
import { arrowPressed, nextTo, hasRoom } from "../../util/phaser/grid";

export function movePlayer(scene) {
	const [player] = scene.query("player");
	const arrow = arrowPressed(scene);

	if (arrow !== undefined) {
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

	drop({ "card": 2 }, 1);
	assert.deepEqual(shown(), [
		"When an arrow key is pressed",
		"If there's room ahead of the player",
		"Move the player one square ahead",
		"If there's something pushable ahead of the player",
		"If there's room ahead of it",
		"Move it one square ahead"
	]);
	drop({ "card": 4, "index": 0 }, 1);
	assert.equal(text, push);

	// one that's taken out takes what's in it, and leaves nothing behind: not even the player, once nothing's about them
	const takeAway = (card: number) => { become(dropped(text, readCards(text, level), { "card": readCards(text, level).cards[card] })); };

	takeAway(2);
	assert.deepEqual(shown(), ["When an arrow key is pressed", "If there's room ahead of the player", "Move the player one square ahead"]);
	assert.ok(!text.includes("found") && !text.includes("\n\n\n"));
	takeAway(2);
	assert.ok(text.endsWith("{\n\tconst arrow = arrowPressed(scene);\n\n\tif (arrow !== undefined) {\n\t}\n}\n"));

	// where things move by themselves, what's put in is about what was found last, or what there's one of
	level = inLevel(["player", "ghost", "red ghost", "nest"], "1, 2, 2, 3, 4");
	text = "export function chase(scene) {\n}\n\nexport function other(scene) {\n}\n";
	drop({ "entry": "each" });
	drop({ "entry": "towards" }, 0);
	drop({ "entry": "touches" }, 0);
	drop({ "entry": "show" });
	assert.deepEqual(shown(), [
		"For each ghost",
		"Move the ghost towards the player at speed 50",
		"If the ghost touches the player",
		"Show the score of the player on the sign"
	]);

	// moved to another rule, what it's about is found there, and no longer where nothing uses it
	drop({ "card": 3 }, "other");
	const [chase, other] = text.split("export function other");

	assert.ok(!chase.includes("sign") && other.includes("const [sign] = scene.query(\"sign\");") && other.includes("const [player] = scene.query(\"player\");"));
	assert.ok(shown().every((sentence) => !sentence.includes("what?")));

	// any one thing can be chosen, and what's found for each goes by what it is
	choose(1, 1, "the nest");
	choose(0, 0, "red ghost");
	assert.ok(text.startsWith(`export function chase(scene) {
	const [nest] = scene.query("nest");

	for (const redGhost of scene.query("red ghost")) {
		scene.physics.moveToObject(redGhost, nest, 50);
`));

	// away from where its thing was found, it's still that card, and says it needs one
	text = push;
	drop({ "card": 4, "index": 0 });
	assert.equal(shown()[0], "Move what? one square ahead !");

	process.exit();
}
