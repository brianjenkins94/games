import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

export interface Range { "start": number; "end": number }

export interface Word extends Range { "text": string; "typed": boolean }

// `at` is the piece of its code a card is drawn beside, which no other card's is in: a loop's or an if's is its head. `statements`
// are all it stands for. `code` is what no card stands for. `needed` is one that others are read by, so it isn't removed on its own.
export interface Card extends Range { "says": string; "at": Range; "statements": Range[]; "depth": number; "word"?: Word; "code"?: true; "needed"?: true }

// A function that holds rules, by its name in words: `movePlayer` is "Move player".
export interface Box extends Range { "says": string; "name": string }

// What's ahead of what: the code of a place, to the thing it's ahead of.
type Places = Map<string, string>;

const FINDER = /^return scene\.query\("([^"]+)"\)\.find\(\((\w+)\) => \2\.x === x && \2\.y === y\);$/u;

function stops(statement: ts.Statement): boolean {
	const only = ts.isBlock(statement) && statement.statements.length === 1
		? statement.statements[0]
		: statement;

	return ts.isReturnStatement(only) && only.expression === undefined;
}

function stringIn(node: ts.Node): ts.StringLiteral {
	return ts.isStringLiteral(node)
		? node
		: ts.forEachChild(node, stringIn);
}

function inWords(name: string): string {
	const words = name.replaceAll(/(?<=[\da-z])(?=[A-Z])/gu, " ").toLowerCase();

	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function readCards(text: string): { "cards": Card[]; "boxes": Box[] } {
	const file = ts.createSourceFile("rules.ts", text, ts.ScriptTarget.Latest, true);
	const said = (node: ts.Node) => node.getText(file).replaceAll(/\s+/gu, " ");
	const rangeOf = (node: ts.Node): Range => ({
		"start": node.getStart(file),
		"end": node.end
	});
	const cards: Card[] = [];
	const boxes: Box[] = [];
	const finders = new Map<string, string>();

	function add(says: string, from: ts.Node, depth: number, more: Partial<Card> = {}, to = from): void {
		const statements = to === from
			? [from]
			: [from, to];

		cards.push({
			"says": says,
			"start": from.getStart(file),
			"end": to.end,
			"at": rangeOf(ts.isIfStatement(from) || ts.isForOfStatement(from)
				? from.expression
				: from),
			"statements": statements.map(rangeOf),
			"depth": depth,
			...more
		});
	}

	function addCode(statement: ts.Node, depth: number): void {
		const last = cards.at(-1);

		if (last?.code === true && last.depth === depth && text.slice(last.end, statement.getStart(file)).trim() === "") {
			last.end = statement.end;
			last.statements.push(rangeOf(statement));
		} else {
			add("Code", statement, depth, { "code": true });
		}
	}

	function wordIn(node: ts.Node, typed = false): Word {
		const literal = stringIn(node);

		return {
			"text": literal.text,
			"start": literal.getStart(file),
			"end": literal.end,
			"typed": typed
		};
	}

	function bodyOf(statement: ts.Statement): readonly ts.Statement[] {
		return ts.isBlock(statement)
			? statement.statements
			: [statement];
	}

	function readAll(statements: readonly ts.Statement[], places: Places, depth: number): void {
		let index = 0;

		while (index < statements.length) {
			index += readFrom(statements[index], statements[index + 1], places, depth);
		}
	}

	// Reads a card from a statement, or from it and the next, and answers how many it took.
	function readFrom(statement: ts.Statement, next: ts.Statement | undefined, places: Places, depth: number): number {
		const code = said(statement);
		const [, mover] = /^const x = (\w+)\.x \+ dx;$/u.exec(code) ?? [];

		if (mover !== undefined && next !== undefined && said(next) === `const y = ${mover}.y + dy;`) {
			places.set("x, y", mover);
			add(`Look ahead of the ${mover}`, statement, depth, { "needed": true }, next);

			return 2;
		}

		const [, found, finder, place] = /^const (\w+) = (\w+)\(scene, (.+)\);$/u.exec(code) ?? [];

		if (finders.has(finder) && places.has(place) && next !== undefined && ts.isIfStatement(next) && next.elseStatement === undefined && said(next.expression) === `${found} !== undefined`) {
			const inside: Places = new Map(places);

			if (place === "x, y") {
				inside.set("x + dx, y + dy", found);
			}

			add(`If there's a ${finders.get(finder)} ahead of the ${places.get(place)}`, statement, depth, {}, next);
			readAll(bodyOf(next.thenStatement), inside, depth + 1);

			return 2;
		}

		readOne(statement, code, places, depth);

		return 1;
	}

	function readOne(statement: ts.Statement, code: string, places: Places, depth: number): void {
		if (ts.isIfStatement(statement) && readIf(statement, places, depth)) {
			return;
		}

		if (ts.isForOfStatement(statement) && /^scene\.query\("[^"]+"\)$/u.test(said(statement.expression))) {
			add("For each", statement, depth, {
				"word": wordIn(statement.expression)
			});
			readAll(bodyOf(statement.statement), new Map(places), depth + 1);

			return;
		}

		const [, moved, place] = /^moveTo\((\w+), (.+)\);$/u.exec(code) ?? [];

		if (moved !== undefined && places.get(place) === moved) {
			add(`Move the ${moved} ahead`, statement, depth);
		} else if (/^alert\("[^"]*"\);$/u.test(code)) {
			add("Say", statement, depth, {
				"word": wordIn(statement, true)
			});
		} else if (code === "scene.scene.pause();") {
			add("Stop the game", statement, depth);
		} else {
			addCode(statement, depth);
		}
	}

	function readIf(statement: ts.IfStatement, places: Places, depth: number): boolean {
		const condition = said(statement.expression);

		if (/^if \(JustDown\(up\)\) \{ dy = -(\d+); \} else if \(JustDown\(right\)\) \{ dx = \1; \} else if \(JustDown\(down\)\) \{ dy = \1; \} else if \(JustDown\(left\)\) \{ dx = -\1; \} else \{ return; \}$/u.test(said(statement))) {
			add("When an arrow key is pressed", statement, depth, { "needed": true });

			return true;
		}

		if (statement.elseStatement !== undefined || !stops(statement.thenStatement)) {
			return false;
		}

		const [, ground, step] = /^!(\w+)\.hasTileAtWorldXY\((.+)\)$/u.exec(condition) ?? [];

		if (places.has(step)) {
			add(`If there's no ${ground} ahead of the ${places.get(step)}, stop`, statement, depth);

			return true;
		}

		const [, finder, place] = /^(\w+)\(scene, (.+)\) !== undefined$/u.exec(condition) ?? [];

		if (finders.has(finder) && places.has(place)) {
			add(`If there's a ${finders.get(finder)} ahead of the ${places.get(place)}, stop`, statement, depth);

			return true;
		}

		const [, thing] = /^!scene\.physics\.overlap\((\w+), scene\.query\("[^"]+"\)\)$/u.exec(condition) ?? [];

		if (thing !== undefined) {
			add(`Stop unless the ${thing} is on a`, statement, depth, {
				"word": wordIn(statement.expression)
			});

			return true;
		}

		return false;
	}

	// (a game names its own function that finds a thing at a place, so it's known by what it does)
	for (const statement of file.statements) {
		if (ts.isFunctionDeclaration(statement) && statement.body?.statements.length === 1) {
			const [, name] = FINDER.exec(said(statement.body.statements[0])) ?? [];

			if (name !== undefined && statement.name !== undefined) {
				finders.set(statement.name.text, name);
			}
		}
	}

	for (const statement of file.statements) {
		if (ts.isFunctionDeclaration(statement) && statement.body !== undefined && !finders.has(statement.name?.text)) {
			const before = cards.length;

			readAll(statement.body.statements, new Map(), 0);

			if (statement.name !== undefined && cards.slice(before).some((card) => card.code !== true)) {
				boxes.push({
					"says": inWords(statement.name.text),
					"name": statement.name.text,
					"start": statement.getStart(file),
					"end": statement.end
				});
			}
		} else {
			addCode(statement, 0);
		}
	}

	return { "cards": cards, "boxes": boxes };
}

export function namesIn(text: string): string[] {
	return [
		...new Set([
			...text.matchAll(/scene\.query\("([^"]+)"\)/gu)
		].map(([, name]) => name))
	];
}

// Its whole lines, with the blank one that set it apart.
export function linesOf(text: string, { start, end }: Card): [number, number] {
	const from = text.lastIndexOf("\n", start - 1) + 1;
	const newline = text.indexOf("\n", end);
	const to = newline === -1
		? text.length
		: newline + 1;
	const [blankAfter] = /^[\t ]*\r?\n/u.exec(text.slice(to)) ?? [""];

	if (blankAfter !== "") {
		return [from, to + blankAfter.length];
	}

	const [blankBefore] = /(?<=\n)[\t ]*\r?\n$/u.exec(text.slice(0, from)) ?? [""];

	return [from - blankBefore.length, to];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const rules = `import { moveTo } from "../../util/phaser/things";

function boulderAt(scene, x, y) {
	return scene.query("boulder").find((boulder) => boulder.x === x && boulder.y === y);
}

export function movePlayer(scene) {
	const [player] = scene.query("player");
	const [floor] = scene.query("floor");
	let dx = 0;
	let dy = 0;

	if (JustDown(up)) {
		dy = -64;
	} else if (JustDown(right)) {
		dx = 64;
	} else if (JustDown(down)) {
		dy = 64;
	} else if (JustDown(left)) {
		dx = -64;
	} else {
		return;
	}

	const x = player.x + dx;
	const y = player.y + dy;

	if (!floor.hasTileAtWorldXY(x, y)) {
		return;
	}

	const boulder = boulderAt(scene, x, y);

	if (boulder !== undefined) {
		if (!floor.hasTileAtWorldXY(x + dx, y + dy)) {
			return;
		}

		if (boulderAt(scene, x + dx, y + dy) !== undefined) {
			return;
		}

		moveTo(boulder, x + dx, y + dy);
	}

	moveTo(player, x, y);
}

export function checkWin(scene) {
	for (const boulder of scene.query("boulder")) {
		if (!scene.physics.overlap(boulder, scene.query("target"))) {
			return;
		}
	}

	alert("You Win!");
	scene.scene.pause();
	scene.cameras.main.shake(200);
}
`;
	const shown = (text: string) => readCards(text).cards.map(({ depth, says, word }) => "  ".repeat(depth) + says + (word === undefined
		? ""
		: ` [${word.text}]`));

	// every rule has its card, in order and inside what holds it, and what no card stands for is still there, as code
	assert.deepEqual(shown(rules), [
		"Code",
		"Code",
		"When an arrow key is pressed",
		"Look ahead of the player",
		"If there's no floor ahead of the player, stop",
		"If there's a boulder ahead of the player",
		"  If there's no floor ahead of the boulder, stop",
		"  If there's a boulder ahead of the boulder, stop",
		"  Move the boulder ahead",
		"Move the player ahead",
		"For each [boulder]",
		"  Stop unless the boulder is on a [target]",
		"Say [You Win!]",
		"Stop the game",
		"Code"
	]);

	// each is drawn beside code of its own, so none is drawn over another
	const places = readCards(rules).cards.map(({ at }) => at);

	assert.ok(places.every(({ start }, index) => index === 0 || places[index - 1].end <= start));

	// the functions that hold rules are a box each, and the one that only finds a boulder isn't
	assert.deepEqual(readCards(rules).boxes.map(({ says }) => says), ["Move player", "Check win"]);

	// a rule taken out takes its own lines and no other card
	const heavy = readCards(rules).cards.find(({ says }) => says === "If there's a boulder ahead of the boulder, stop");
	const [from, to] = linesOf(rules, heavy);
	const lighter = rules.slice(0, from) + rules.slice(to);

	assert.deepEqual(shown(lighter), shown(rules).filter((line) => line.trim() !== heavy.says));
	assert.equal(lighter, rules.replace("\t\tif (boulderAt(scene, x + dx, y + dy) !== undefined) {\n\t\t\treturn;\n\t\t}\n\n", ""));

	// a rule changed by hand to what no card says is shown as code, not as the card it was
	assert.deepEqual(shown(rules.replace("moveTo(player, x, y)", "moveTo(player, x, 0)")), shown(rules).with(shown(rules).indexOf("Move the player ahead"), "Code"));
}
