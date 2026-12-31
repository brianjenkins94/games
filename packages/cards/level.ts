import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

// What a game's levels say there is: `kinds` is every name for it, and `drawn` what there's a picture of. Of those in each
// level, there's one of `ones`, and more of `many`.
export interface Level { "kinds": string[]; "drawn": string[]; "ones": string[]; "many": string[]; "walls": string[]; "signs": string[] }

export const NO_LEVEL: Level = { "kinds": [], "drawn": [], "ones": [], "many": [], "walls": [], "signs": [] };

const unique = (each: string[]) => [...new Set(each)];

function countsIn(text: string) {
	const file = ts.createSourceFile("level.ts", text, ts.ScriptTarget.Latest, true);
	const tilesets: { "name": string; "is": string[] }[] = [];
	const signs: string[] = [];
	const counts = new Map<string, number>();
	const count = (kind: string, more: number) => counts.set(kind, (counts.get(kind) ?? 0) + more);

	// (util/phaser/Tilemap.ts's own calls, in the order they're made)
	(function visit(node: ts.Node) {
		ts.forEachChild(node, visit);

		if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
			return;
		}

		const [first, , third] = node.arguments;
		const name = first !== undefined && ts.isStringLiteral(first)
			? first.text
			: undefined;

		switch (node.expression.name.text) {
			case "addTileset":
				tilesets.push({ "name": name, "is": [...node.getText(file).matchAll(/\bbeing\("([^"]+)"/gu)].map(([, is]) => is) });

				break;
			case "addText":
				signs.push(name);
				count(name, 1);

				break;
			case "bitblt":
				if (node.expression.getText(file).includes("addObjectLayer(")) {
					for (const [tile] of third.getText(file).matchAll(/\b\d+\b/gu)) {
						const tileset = tilesets[Number(tile) - 1];

						for (const kind of [tileset.name, ...tileset.is]) {
							count(kind, 1);
						}
					}
				}

				break;
			default:
		}
	}(file));

	return { "counts": counts, "signs": signs, "tilesets": tilesets };
}

export function levelOf(texts: string[]): Level {
	const levels = texts.map(countsIn);
	const tilesets = levels.flatMap((level) => level.tilesets);
	const signs = unique(levels.flatMap((level) => level.signs));
	const drawn = unique(tilesets.map(({ name }) => name));
	const kinds = unique([...tilesets.flatMap(({ is }) => is), ...drawn, ...signs]);

	return {
		"kinds": kinds,
		"drawn": drawn,
		"ones": kinds.filter((kind) => levels.every(({ counts }) => counts.get(kind) === 1)),
		"many": kinds.filter((kind) => levels.some(({ counts }) => counts.get(kind) > 1)),
		"walls": tilesets.filter(({ is }) => is.includes("blocks")).map(({ name }) => name),
		"signs": signs
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const level = `level.addTileset("wall", wall, [being("blocks")]);
level.addTileset("player", player);
level.addTileset("ghost", ghost);
level.addTileset("red ghost", redGhost, [being("ghost")]);
level.addLayer("wall").bitblt(0, 0, [[1, _, 1]]);
level.addObjectLayer("objects")
	.bitblt(1, 1, [[2, _, 3, 4]])
	.addText("sign", 0, 0);
`;

	// there's one red ghost, and with it two ghosts
	assert.deepEqual(levelOf([level]), {
		"kinds": ["blocks", "ghost", "wall", "player", "red ghost", "sign"],
		"drawn": ["wall", "player", "ghost", "red ghost"],
		"ones": ["player", "red ghost", "sign"],
		"many": ["ghost"],
		"walls": ["wall"],
		"signs": ["sign"]
	});

	// what another level has none of, or more of, isn't something there's always one of
	assert.deepEqual(levelOf([level, level.replace("[2, _, 3, 4]", "[2, 4, 4]").replace(".addText(\"sign\", 0, 0)", "")]).ones, ["player"]);

	process.exit();
}
