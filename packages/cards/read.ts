import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";
import { type Level, NO_LEVEL } from "./level";

export interface Range { "start": number; "end": number }

export interface Edit extends Range { "now": string }

// A word of a card's that can be another: each of `choices` is written at all its `spots`, or what's typed is, in
// words or as a number. `named` is what the code calls the thing it finds, wherever it does.
export interface Word { "text": string; "spots": Range[]; "choices"?: { "title": string; "now": string }[]; "typed"?: "words" | "number"; "named"?: Range[] }

// What a card calls a name in its code. Only a thing is offered to a card that's about one. `one` is its kind, where it's the
// one there is of it.
interface Named { "says": string; "is": "thing" | "way" | "other"; "one"?: string }

export type Names = Map<string, Named>;

// What cards are in, between its braces, with what they can be about by its end.
export interface Holder { "body"?: Range; "names"?: Names }

export type Kind = "event" | "question" | "action" | "code";

// `statements` are all it stands for, and `before` is what it can be about, where it is. `code` is what no card says.
export interface Card extends Range, Holder {
	"kind": Kind;
	"icon": string;
	"sentence": (string | Word)[];
	"statements": Range[];
	"in"?: Holder;
	"before": Names;
	"needs"?: string;
}

// The line that finds the one there is of a thing (`const [player] = scene.query("player");`), which has no card: it's written
// when a card's first about that thing, and goes when none is. `named` is everywhere it's called by its name.
export interface Taken extends Card { "one": string; "name": string; "named": Range[] }

export interface Read { "cards": Card[]; "boxes": Box[]; "taken": Taken[]; "kinds": string[]; "level": Level }

// A function that holds rules, by its name in words: `movePlayer` is "Move player".
export interface Box extends Range, Holder { "says": string; "name": string }

const QUERY = String.raw`scene\.query\("[^"]+"\)`;
const TAKES = new RegExp(String.raw`^const \[(\w+)\] = ${QUERY};$`, "u");
const EACH = new RegExp(String.raw`^for \(const (\w+) of ${QUERY}\) \{`, "u");
const EVERY = new RegExp(String.raw`^${QUERY}\.every\(\((\w+)\) => scene\.physics\.overlap\(\1, ${QUERY}\)\)$`, "u");

const TOUCHING = new RegExp(String.raw`^scene\.physics\.overlap\((\w+), ${QUERY}\)$`, "u");
const STOPPED = new RegExp(String.raw`^scene\.physics\.collide\((\w+), ${QUERY}\);$`, "u");
const NONE = new RegExp(String.raw`^${QUERY}\.length === 0$`, "u");

export const wordsOf = ({ sentence }: Card): Word[] => sentence.filter((part) => typeof part !== "string");

function inWords(name: string): string {
	return name.replaceAll(/(?<=[\da-z])(?=[A-Z])/gu, " ").toLowerCase();
}

function titled(name: string): string {
	const words = inWords(name);

	return words.charAt(0).toUpperCase() + words.slice(1);
}

function within<Node extends ts.Node>(node: ts.Node, is: (each: ts.Node) => each is Node): Node[] {
	const found = is(node)
		? [node]
		: [];

	ts.forEachChild(node, function(child) { found.push(...within(child, is)); });

	return found;
}

function namesBound(name: ts.BindingName): string[] {
	return ts.isIdentifier(name)
		? [name.text]
		: name.elements.flatMap((element) => (ts.isOmittedExpression(element)
			? []
			: namesBound(element.name)));
}

function other(names: Names, bound: string[]): void {
	for (const name of bound) {
		names.set(name, { "says": `the ${inWords(name)}`, "is": "other" });
	}
}

// The last thing found is "it", so what was "it" goes by its name from there on.
function withFound(names: Names, name: string): Names {
	return new Map([
		...[...names].map(([each, named]): [string, Named] => [
			each,
			named.says === "it"
				? { ...named, "says": `the ${inWords(each)}` }
				: named
		]),
		[name, { "says": "it", "is": "thing" }]
	]);
}

// How a choice that's of the one there is of a thing is written, until it's known what the code calls it.
export const theOne = (kind: string) => `the(${JSON.stringify(kind)})`;

export function readCards(text: string, level = NO_LEVEL): Read {
	const file = ts.createSourceFile("rules.ts", text, ts.ScriptTarget.Latest, true);
	const said = (node: ts.Node) => node.getText(file).replaceAll(/\s+/gu, " ");
	const rangeOf = (node: ts.Node): Range => ({
		"start": node.getStart(file),
		"end": node.end
	});
	const cards: Card[] = [];
	const boxes: Box[] = [];
	const spoken: Word[] = [];
	const pictured: Word[] = [];
	const touched: Word[] = [];
	const abouts: Word[] = [];
	const taken: Taken[] = [];

	function add(kind: Kind, icon: string, sentence: (string | Word)[], statements: ts.Node[], names: Names, holder: Holder | undefined, needs?: string): Card {
		const card: Card = {
			"kind": kind,
			"icon": icon,
			"sentence": sentence,
			"start": statements[0].getStart(file),
			"end": statements.at(-1).end,
			"statements": statements.map(rangeOf),
			"in": holder,
			"before": new Map(names),
			...needs !== undefined && { "needs": needs }
		};

		cards.push(card);

		return card;
	}

	function addCode(statement: ts.Node, names: Names, holder: Holder | undefined): void {
		const last = cards.at(-1);

		if (last?.kind === "code" && last.in === holder && text.slice(last.end, statement.getStart(file)).trim() === "") {
			last.end = statement.end;
			last.statements.push(rangeOf(statement));
		} else {
			add("code", "file", ["Code"], [statement], names, holder);
		}
	}

	function namedIn(node: ts.Node, name: string): Range[] {
		return within(node, ts.isIdentifier).filter((each) => each.text === name && !(ts.isPropertyAccessExpression(each.parent) && each.parent.name === each)).map(rangeOf);
	}

	function kindWords(node: ts.Node, among = spoken): Word[] {
		const found = within(node, ts.isStringLiteral).map((literal) => ({
			"text": literal.text,
			"spots": [rangeOf(literal)]
		}));

		among.push(...found);

		return found;
	}

	// Who a card is about: whatever's been found by where it is, wherever it was written, or anything there's one of.
	function aboutIn(node: ts.Node, name: string, names: Names): Word {
		const word: Word = {
			"text": names.get(name)?.says ?? "what?",
			"spots": namedIn(node, name),
			"choices": [...names].filter(([, { is }]) => is === "thing").map(([each, { says }]) => ({ "title": says, "now": each }))
		};

		abouts.push(word);

		return word;
	}

	// What's typed is written as the code has it, a number or what's in its quotes.
	function typed(node: ts.Node, kind: Word["typed"]): Word {
		return {
			"text": ts.isStringLiteral(node)
				? node.text
				: node.getText(file),
			"spots": [rangeOf(node)],
			"typed": kind
		};
	}

	function needsOf(things: string[], names: Names, way?: string): string | undefined {
		if (way !== undefined && !names.has(way)) {
			return "Needs an arrow key";
		}

		if (things.every((thing) => names.has(thing))) {
			return undefined;
		}

		return level.ones.length > 0 || [...names.values()].some(({ is }) => is === "thing")
			? "Choose which"
			: "Needs something found first";
	}

	function readBody(holder: Holder, body: ts.Block, names: Names): void {
		const inside = new Map(names);
		let index = 0;

		holder.body = rangeOf(body);

		while (index < body.statements.length) {
			index += readFrom(body.statements[index], body.statements[index + 1], inside, holder);
		}

		holder.names = inside;
	}

	function take(statement: ts.Statement, name: string, names: Names, holder: Holder): void {
		const [{ "text": kind }] = kindWords(statement);

		taken.push({
			...rangeOf(statement),
			"kind": "code",
			"icon": "file",
			"sentence": [],
			"statements": [rangeOf(statement)],
			"in": holder,
			"before": new Map(names),
			"one": kind,
			"name": name,
			"named": namedIn(statement.parent, name)
		});
		names.set(name, { "says": `the ${kind}`, "is": "thing", "one": kind });
	}

	// Reads a card from a statement, or from it and the next, and answers how many it took.
	function readFrom(statement: ts.Statement, next: ts.Statement | undefined, names: Names, holder: Holder): number {
		const code = said(statement);
		const [, found, call, given] = /^const (\w+) = (\w+)\((.+)\);$/u.exec(code) ?? [];

		if (found !== undefined && next !== undefined && ts.isIfStatement(next) && next.elseStatement === undefined && ts.isBlock(next.thenStatement) && said(next.expression) === `${found} !== undefined`) {
			if (call === "arrowPressed") {
				readBody(add("event", "keyboard", ["When an arrow key is pressed"], [statement, next], names, holder), next.thenStatement, new Map(names).set(found, { "says": "ahead", "is": "way" }));

				return 2;
			}

			const [, thing, way] = /^(\w+), (\w+), "[^"]+"$/u.exec(given) ?? [];

			if (call === "nextTo" && thing !== undefined) {
				const [kind] = kindWords(statement);

				readBody(add("question", "search", ["If there's something", kind, "ahead of", aboutIn(statement, thing, names)], [statement, next], names, holder, needsOf([thing], names, way)), next.thenStatement, withFound(names, found));

				return 2;
			}
		}

		readOne(statement, code, names, holder);

		return 1;
	}

	function readOne(statement: ts.Statement, code: string, names: Names, holder: Holder): void {
		if (ts.isIfStatement(statement) && statement.elseStatement === undefined && ts.isBlock(statement.thenStatement) && readIf(statement, statement.thenStatement, names, holder)) {
			return;
		}

		const [, each] = EACH.exec(code) ?? [];

		if (each !== undefined && ts.isForOfStatement(statement) && ts.isBlock(statement.statement)) {
			const [kind] = kindWords(statement.expression);

			kind.named = namedIn(statement, each);
			readBody(add("question", "repeat", ["For each", kind], [statement], names, holder), statement.statement, new Map(names).set(each, { "says": `the ${kind.text}`, "is": "thing" }));

			return;
		}

		const [, found] = TAKES.exec(code) ?? [];

		if (found !== undefined) {
			take(statement, found, names, holder);
		} else if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression) || !readDo(statement, statement.expression, code, names, holder)) {
			addCode(statement, names, holder);

			if (ts.isVariableStatement(statement)) {
				other(names, statement.declarationList.declarations.flatMap(({ name }) => namesBound(name)));
			}
		}
	}

	// Something that's done, by the one call it is.
	function readDo(statement: ts.Statement, call: ts.CallExpression, code: string, names: Names, holder: Holder): boolean {
		const { "arguments": given, expression } = call;
		const does = (icon: string, sentence: (string | Word)[], things: string[] = [], way?: string) => {
			add("action", icon, sentence, [statement], names, holder, needsOf(things, names, way));

			return true;
		};
		const about = (node: ts.Node, thing: string) => aboutIn(node, thing, names);
		const [, moved, way] = /^moveTo\((\w+), \1\.x \+ (\w+)\.x, \1\.y \+ \2\.y\);$/u.exec(code) ?? [];
		const [, one, other] = /^scene\.physics\.moveToObject\((\w+), (\w+), [\d.]+\);$/u.exec(code) ?? [];
		const [, steered] = /^steer\((\w+), [\d.]+\);$/u.exec(code) ?? [];
		const [, stopped] = STOPPED.exec(code) ?? [];
		const [, gone] = /^(\w+)\.destroy\(\);$/u.exec(code) ?? [];
		const [, rich] = /^(\w+)\.incData\("[^"]+", -?[\d.]+\);$/u.exec(code) ?? [];
		const [, sign, counted] = /^(\w+)\.setText\((\w+)\.getData\("[^"]+"\)\);$/u.exec(code) ?? [];
		const [, place] = /^putAt\((\w+), "[^"]+"\);$/u.exec(code) ?? [];

		if (moved !== undefined) {
			return does("arrow-right", ["Move", about(statement, moved), "one square ahead"], [moved], way);
		} else if (one !== undefined) {
			return does("arrow-right", ["Move", about(given[0], one), "towards", about(given[1], other), "at speed", typed(given[2], "number")], [one, other]);
		} else if (steered !== undefined) {
			return does("keyboard", ["Arrow keys move", about(given[0], steered), "at speed", typed(given[1], "number")], [steered]);
		} else if (stopped !== undefined) {
			return does("minus", ["A", ...kindWords(given[1]), "stops", about(given[0], stopped)], [stopped]);
		} else if (gone !== undefined) {
			return does("trash-2", ["Remove", about(expression, gone)], [gone]);
		} else if (rich !== undefined) {
			return does("plus", ["Give", about(expression, rich), typed(given[1], "number"), typed(given[0], "words")], [rich]);
		} else if (sign !== undefined) {
			const [words] = within(given[0], ts.isStringLiteral);

			return does("app-window", ["Show the", typed(words, "words"), "of", about(given[0], counted), "on", about(expression, sign)], [counted, sign]);
		} else if (place !== undefined) {
			return does("plus", ["Put a", ...kindWords(given[1], pictured), "where", about(given[0], place), "is"], [place]);
		} else if (/^alert\("(?:[^"\\]|\\.)*"\);$/u.test(code)) {
			return does("message-square", ["Say", typed(given[0], "words")]);
		} else if (code === "scene.scene.pause();") {
			return does("octagon-x", ["Stop the game"]);
		} else if (code === "scene.scene.restart();") {
			return does("rotate-ccw", ["Start again"]);
		}

		return false;
	}

	function readIf(statement: ts.IfStatement, body: ts.Block, names: Names, holder: Holder): boolean {
		const condition = said(statement.expression);
		const [, thing, way] = /^hasRoom\((\w+), (\w+)\)$/u.exec(condition) ?? [];
		const [, touching] = TOUCHING.exec(condition) ?? [];

		if (thing !== undefined) {
			readBody(add("question", "circle-dot", ["If there's room ahead of", aboutIn(statement.expression, thing, names)], [statement], names, holder, needsOf([thing], names, way)), body, names);
		} else if (touching !== undefined) {
			const [one, other] = (statement.expression as ts.CallExpression).arguments;

			readBody(add("question", "circle-dot", ["If", aboutIn(one, touching, names), "touches", ...kindWords(other, touched)], [statement], names, holder, needsOf([touching], names)), body, names);
		} else if (NONE.test(condition)) {
			readBody(add("question", "search", ["If there's no", ...kindWords(statement.expression), "left"], [statement], names, holder), body, names);
		} else if (/^everySeconds\(scene, [\d.]+\)$/u.test(condition)) {
			readBody(add("event", "hourglass", ["Every", typed((statement.expression as ts.CallExpression).arguments[1], "number"), "seconds"], [statement], names, holder), body, names);
		} else if (EVERY.test(condition)) {
			const [each, place] = kindWords(statement.expression);

			readBody(add("question", "list-checks", ["If every", each, "is on a", place], [statement], names, holder), body, names);
		} else {
			return false;
		}

		return true;
	}

	const top: Names = new Map();

	for (const statement of file.statements) {
		if (ts.isVariableStatement(statement)) {
			other(top, statement.declarationList.declarations.flatMap(({ name }) => namesBound(name)));
		}

		if (ts.isFunctionDeclaration(statement) && statement.body !== undefined && statement.name !== undefined) {
			const before = cards.length;
			const takenBefore = taken.length;
			const box: Box = { "says": titled(statement.name.text), "name": statement.name.text, ...rangeOf(statement) };
			const names = new Map(top);

			other(names, statement.parameters.flatMap(({ name }) => namesBound(name)));
			readBody(box, statement.body, names);

			// (one with nothing in it yet is there to be put into)
			if (cards.length === before || cards.slice(before).some(({ kind }) => kind !== "code")) {
				boxes.push(box);

				continue;
			}

			cards.length = before;
			taken.length = takenBefore;
		}

		addCode(statement, top, undefined);
	}

	// Any kind of thing a rule speaks of, another can, and any there is in the level.
	const kinds = [
		...new Set([
			...[...spoken, ...touched].map(({ text }) => text),
			...level.kinds
		])
	];

	const drawn = [
		...new Set([
			...pictured.map(({ text }) => text),
			...level.drawn
		])
	];

	for (const [words, among] of [[spoken, kinds], [pictured, drawn]] as const) {
		for (const word of words) {
			word.choices = among.map((kind) => ({ "title": kind, "now": JSON.stringify(kind) }));
		}
	}

	// There's one of a thing if there is in the level and no rule puts another there, or if a rule already goes by it.
	const ones = [
		...new Set([
			...taken.map(({ one }) => one),
			...level.ones.filter((kind) => !pictured.some((word) => word.text === kind))
		])
	];
	const counted = (kind: string) => `${ones.includes(kind)
		? "the"
		: "a"} ${kind}`;

	for (const word of touched) {
		word.text = counted(word.text);
		word.choices = kinds.map((kind) => ({ "title": counted(kind), "now": JSON.stringify(kind) }));
	}

	for (const { choices } of abouts) {
		choices.push(...ones.filter((kind) => !choices.some(({ title }) => title === `the ${kind}`)).map((kind) => ({ "title": `the ${kind}`, "now": theOne(kind) })));
	}

	return { "cards": cards, "boxes": boxes, "taken": taken, "kinds": kinds, "level": level };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const { levelOf } = await import("./level");

	const rules = `import { moveTo } from "../../util/phaser/things";
import { arrowPressed, hasRoom, nextTo } from "./grid";

export function movePlayer(scene) {
	const arrow = arrowPressed(scene);

	if (arrow !== undefined) {
		const [player] = scene.query("player");
		const pushed = nextTo(player, arrow, "pushable");

		if (pushed !== undefined) {
			if (hasRoom(pushed, arrow)) {
				moveTo(pushed, pushed.x + arrow.x, pushed.y + arrow.y);
			}
		}

		if (hasRoom(player, arrow)) {
			moveTo(player, player.x + arrow.x, player.y + arrow.y);
		}
	}
}

export function checkWin(scene) {
	if (scene.query("boulder").every((boulder) => scene.physics.overlap(boulder, scene.query("target")))) {
		alert("You Win!");
		scene.scene.pause();
		scene.cameras.main.shake(200);
	}
}
`;

	const depthOf = (card: Holder & { "in"?: Holder }): number => (card.in === undefined
		? 0
		: 1 + depthOf(card.in));
	const shown = (text: string) => readCards(text).cards.map((card) => "  ".repeat(depthOf(card)) + [
		...card.sentence.map((part) => (typeof part === "string"
			? part
			: `[${part.text}]`)),
		...card.needs === undefined
			? []
			: [`(${card.needs})`]
	].join(" "));

	// every rule has its card, in order and inside what holds it, and what no card says is still there, as code
	assert.deepEqual(shown(rules), [
		"Code",
		"  When an arrow key is pressed",
		"    If there's something [pushable] ahead of [the player]",
		"      If there's room ahead of [it]",
		"        Move [it] one square ahead",
		"    If there's room ahead of [the player]",
		"      Move [the player] one square ahead",
		"  If every [boulder] is on a [target]",
		"    Say [You Win!]",
		"    Stop the game",
		"    Code"
	]);

	// the functions that hold rules are a box each, and one that holds something else isn't
	assert.deepEqual(readCards(rules + "\nfunction quake(scene) {\n\tscene.cameras.main.shake(200);\n}\n").boxes.map(({ says }) => says), ["Move player", "Check win"]);

	// a card can be about whatever's been found where it is, and nothing else
	const optionsOf = (at: number) => wordsOf(readCards(rules).cards[at]).at(-1).choices.map(({ title }) => title);

	assert.deepEqual(optionsOf(4), ["the player", "it"]);
	assert.deepEqual(optionsOf(6), ["the player"]);

	// what's only in the level can be chosen too, and what there's one of can be what a card's about
	const level = levelOf(["level.addTileset(\"crate\", crate, [being(\"pushable\")]); level.addObjectLayer(\"objects\").bitblt(0, 0, [[1]]);"]);

	assert.deepEqual(wordsOf(readCards(rules, level).cards[2])[0].choices.at(-1).title, "crate");
	assert.deepEqual(wordsOf(readCards(rules, level).cards[6])[0].choices.at(-1), { "title": "the crate", "now": theOne("crate") });

	// one that's somewhere its thing isn't says so, and is still that card
	assert.deepEqual(shown(rules.replace("hasRoom(player, arrow)", "hasRoom(pushed, arrow)"))[5], "    If there's room ahead of [what?] (Choose which)");
	assert.deepEqual(shown(rules.replace("alert(\"You Win!\");", "moveTo(player, player.x + arrow.x, player.y + arrow.y);"))[8], "    Move [what?] one square ahead (Needs an arrow key)");

	// a game where things move by themselves, and touch, and are counted
	assert.deepEqual(shown(`export function chase(scene) {
	const [player] = scene.query("player");
	const [sign] = scene.query("sign");

	steer(player, 160);
	scene.physics.collide(player, scene.query("wall"));

	for (const ghost of scene.query("ghost")) {
		scene.physics.moveToObject(ghost, player, 40);

		if (scene.physics.overlap(ghost, scene.query("coin"))) {
			ghost.destroy();
			player.incData("score", -1);
		}
	}

	if (everySeconds(scene, 8)) {
		putAt(player, "ghost");
	}

	if (scene.query("coin").length === 0) {
		scene.scene.restart();
	}

	sign.setText(player.getData("score"));
}
`), [
		"  Arrow keys move [the player] at speed [160]",
		"  A [wall] stops [the player]",
		"  For each [ghost]",
		"    Move [the ghost] towards [the player] at speed [40]",
		"    If [the ghost] touches [a coin]",
		"      Remove [the ghost]",
		"      Give [the player] [-1] [score]",
		"  Every [8] seconds",
		"    Put a [ghost] where [the player] is",
		"  If there's no [coin] left",
		"    Start again",
		"  Show the [score] of [the player] on [the sign]"
	]);

	// only what there's a picture of can be put on the scene
	assert.deepEqual(wordsOf(readCards("function hatch(scene) {\n\tputAt(nest, \"ghost\");\n}\n", level).cards[0])[0].choices.map(({ title }) => title), ["ghost", "crate"]);

	// anything can be said, quotes and all
	assert.equal(shown(rules.replace("\"You Win!\"", JSON.stringify("You \"win\"!")))[8], "    Say [You \"win\"!]");

	// a rule changed by hand to what no card says is shown as code, not as the card it was
	assert.deepEqual(shown(rules.replace("player.x + arrow.x", "0")), shown(rules).with(6, "      Code"));

	process.exit();
}
