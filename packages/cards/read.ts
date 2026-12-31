import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

export interface Range { "start": number; "end": number }

export interface Edit extends Range { "now": string }

// A word of a card's that can be another: each of `choices` is written at all its `spots`, or what's `typed` is.
export interface Word { "text": string; "spots": Range[]; "choices"?: { "title": string; "now": string }[]; "typed"?: true }

// What a card calls a name in its code. Only a thing is offered to a card that's about one.
interface Named { "says": string; "is": "thing" | "way" | "other" }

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

// A function that holds rules, by its name in words: `movePlayer` is "Move player".
export interface Box extends Range, Holder { "says": string; "name": string }

const QUERY = String.raw`scene\.query\("[^"]+"\)`;
const TAKES = new RegExp(String.raw`^const \[(\w+)\] = ${QUERY};$`, "u");
const EACH = new RegExp(String.raw`^for \(const (\w+) of ${QUERY}\) \{`, "u");
const EVERY = new RegExp(String.raw`^${QUERY}\.every\(\((\w+)\) => scene\.physics\.overlap\(\1, ${QUERY}\)\)$`, "u");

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

// What a level's things are, as its tiles say, and then their names (util/phaser/Tilemap.ts).
export function kindsIn(level: string): string[] {
	return [
		...level.matchAll(/\bbeing\("([^"]+)"/gu),
		...level.matchAll(/\.addTileset\("([^"]+)"/gu)
	].map(([, kind]) => kind);
}

export function readCards(text: string, inLevel: string[] = []): { "cards": Card[]; "boxes": Box[]; "kinds": string[] } {
	const file = ts.createSourceFile("rules.ts", text, ts.ScriptTarget.Latest, true);
	const said = (node: ts.Node) => node.getText(file).replaceAll(/\s+/gu, " ");
	const rangeOf = (node: ts.Node): Range => ({
		"start": node.getStart(file),
		"end": node.end
	});
	const cards: Card[] = [];
	const boxes: Box[] = [];
	const spoken: Word[] = [];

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

	function kindWords(node: ts.Node): Word[] {
		const found = within(node, ts.isStringLiteral).map((literal) => ({
			"text": literal.text,
			"spots": [rangeOf(literal)]
		}));

		spoken.push(...found);

		return found;
	}

	// Who a card is about: whatever's been found by where it is, wherever it was written.
	function aboutIn(node: ts.Node, name: string, names: Names): Word {
		return {
			"text": names.get(name)?.says ?? "what?",
			"spots": within(node, ts.isIdentifier).filter((each) => each.text === name && !(ts.isPropertyAccessExpression(each.parent) && each.parent.name === each)).map(rangeOf),
			"choices": [...names].filter(([, { is }]) => is === "thing").map(([each, { says }]) => ({ "title": says, "now": each }))
		};
	}

	function needsOf(thing: string, way: string, names: Names): string | undefined {
		if (!names.has(way)) {
			return "Needs an arrow key";
		}

		if (names.has(thing)) {
			return undefined;
		}

		return [...names.values()].some(({ is }) => is === "thing")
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

				readBody(add("question", "search", ["If there's something", kind, "ahead of", aboutIn(statement, thing, names)], [statement, next], names, holder, needsOf(thing, way, names)), next.thenStatement, withFound(names, found));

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

			readBody(add("question", "repeat", ["For each", kind], [statement], names, holder), statement.statement, new Map(names).set(each, { "says": `the ${kind.text}`, "is": "thing" }));

			return;
		}

		const [, taken] = TAKES.exec(code) ?? [];
		const [, moved, way] = /^moveTo\((\w+), \1\.x \+ (\w+)\.x, \1\.y \+ \2\.y\);$/u.exec(code) ?? [];

		if (taken !== undefined) {
			const [kind] = kindWords(statement);

			add("question", "user", ["With the", kind], [statement], names, holder);
			names.set(taken, { "says": `the ${kind.text}`, "is": "thing" });
		} else if (moved !== undefined) {
			add("action", "arrow-right", ["Move", aboutIn(statement, moved, names), "one square ahead"], [statement], names, holder, needsOf(moved, way, names));
		} else if (/^alert\("(?:[^"\\]|\\.)*"\);$/u.test(code)) {
			const [literal] = within(statement, ts.isStringLiteral);

			add("action", "message-square", [
				"Say",
				{ "text": literal.text, "spots": [rangeOf(literal)], "typed": true }
			], [statement], names, holder);
		} else if (code === "scene.scene.pause();") {
			add("action", "octagon-x", ["Stop the game"], [statement], names, holder);
		} else {
			addCode(statement, names, holder);

			if (ts.isVariableStatement(statement)) {
				other(names, statement.declarationList.declarations.flatMap(({ name }) => namesBound(name)));
			}
		}
	}

	function readIf(statement: ts.IfStatement, body: ts.Block, names: Names, holder: Holder): boolean {
		const condition = said(statement.expression);
		const [, thing, way] = /^hasRoom\((\w+), (\w+)\)$/u.exec(condition) ?? [];

		if (thing !== undefined) {
			readBody(add("question", "circle-dot", ["If there's room ahead of", aboutIn(statement.expression, thing, names)], [statement], names, holder, needsOf(thing, way, names)), body, names);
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
		}

		addCode(statement, top, undefined);
	}

	// Any kind of thing a rule speaks of, another can, and any there is in the level.
	const kinds = [
		...new Set([
			...spoken.map(({ text }) => text),
			...inLevel
		])
	];

	for (const word of spoken) {
		word.choices = kinds.map((kind) => ({ "title": kind, "now": JSON.stringify(kind) }));
	}

	return { "cards": cards, "boxes": boxes, "kinds": kinds };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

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
		"    With the [player]",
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

	assert.deepEqual(optionsOf(5), ["the player", "it"]);
	assert.deepEqual(optionsOf(7), ["the player"]);
	assert.deepEqual(optionsOf(2), ["player", "pushable", "boulder", "target"]);

	// what's only in the level can be chosen too
	const level = "level.addTileset(\"crate\", crate, [being(\"pushable\")]);";

	assert.deepEqual(wordsOf(readCards(rules, kindsIn(level)).cards[2])[0].choices.at(-1).title, "crate");

	// one that's somewhere its thing isn't says so, and is still that card
	assert.deepEqual(shown(rules.replace("hasRoom(player, arrow)", "hasRoom(pushed, arrow)"))[6], "    If there's room ahead of [what?] (Choose which)");
	assert.deepEqual(shown(rules.replace("alert(\"You Win!\");", "moveTo(player, player.x + arrow.x, player.y + arrow.y);"))[9], "    Move [what?] one square ahead (Needs an arrow key)");

	// anything can be said, quotes and all
	assert.equal(shown(rules.replace("\"You Win!\"", JSON.stringify("You \"win\"!")))[9], "    Say [You \"win\"!]");

	// a rule changed by hand to what no card says is shown as code, not as the card it was
	assert.deepEqual(shown(rules.replace("player.x + arrow.x", "0")), shown(rules).with(7, "      Code"));

	process.exit();
}
