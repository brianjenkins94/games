import type { SpanRef } from "@brianjenkins94/editor-api/annotations";
import type { PaneAt, PaneContent, PaneGroup, PaneItem } from "@brianjenkins94/editor-api/pane";
import type { Box, Card, Range } from "./read";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { linesOf, namesIn, readCards } from "./read";

const VIEW = "cards";

type Placed = Card & { "ref"?: SpanRef; "key"?: string };

function documentOf(uri: string): vscode.TextDocument | undefined {
	return vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri);
}

// The BABLR span standing for each range, by its content, so it's the same one wherever its code goes. None while BABLR can't
// parse the file: cards are drawn where they were read then, with nothing to change them by.
async function spansOf(document: vscode.TextDocument, ranges: Range[]): Promise<(SpanRef | undefined)[]> {
	const answer = await annotations(vscode.commands).refer(document.getText(), vscode.workspace.asRelativePath(document.uri, false), ranges);

	return "value" in answer
		? answer.value
		: ranges.map(() => undefined);
}

// The cards as the code is now. A card's key is its statements' spans, so one with the same key is the same card of the same code.
async function readPlaced(document: vscode.TextDocument): Promise<{ "cards": Placed[]; "boxes": (Box & { "ref"?: SpanRef })[] }> {
	const { boxes, cards } = readCards(document.getText());
	const refs = await spansOf(document, [
		...boxes,
		...cards.flatMap(({ at, statements }) => [at, ...statements])
	]);
	const take = (count: number) => refs.splice(0, count);

	return {
		"boxes": boxes.map((box) => ({ ...box, "ref": take(1)[0] })),
		"cards": cards.map(function(card) {
			const [ref, ...spans] = take(1 + card.statements.length);

			return {
				...card,
				"ref": ref,
				"key": spans.includes(undefined)
					? undefined
					: spans.map(({ span }) => span).join(" ")
			};
		})
	};
}

// What's changed is the card's code as it is now, found by its key. Gone, or no longer the same code, nothing is.
async function change(uri: string, key: string, edited: (card: Card, text: string) => Range & { "now": string }): Promise<void> {
	const document = documentOf(uri);
	const version = document?.version;
	const card = document === undefined
		? undefined
		: (await readPlaced(document)).cards.find((each) => each.key === key);

	if (card === undefined || document.version !== version) {
		throw new Error("The code has changed since this card was drawn.");
	}

	const { end, now, start } = edited(card, document.getText());
	const edit = new vscode.WorkspaceEdit();

	edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), now);

	if (!await vscode.workspace.applyEdit(edit)) {
		throw new Error("Unable to change the code.");
	}
}

async function changeWord(uri: string, key: string, word: string): Promise<void> {
	await change(uri, key, (card) => ({
		"start": card.word.start,
		"end": card.word.end,
		"now": JSON.stringify(word)
	}));
}

function placeOf(document: vscode.TextDocument, { end, start }: Range, ref: SpanRef | undefined): PaneAt {
	return ref === undefined
		? {
				"lines": [document.positionAt(start).line, document.positionAt(end).line]
			}
		: { "ref": ref };
}

function itemOf(card: Placed, index: number, uri: string, document: vscode.TextDocument): PaneItem {
	const label = "\u2003".repeat(card.depth) + card.says;
	const item: Omit<PaneItem, "content"> = {
		"id": card.key ?? `card-${index}`,
		"at": placeOf(document, card.at, card.ref)
	};
	const where = [uri, card.key];

	if (card.key !== undefined && card.code !== true && card.needed !== true) {
		item.actions = [
			{ "title": "Remove", "command": "cards.remove", "arguments": where }
		];
	}

	if (card.word === undefined || card.key === undefined) {
		return {
			...item,
			"content": {
				"label": label,
				"cells": card.word === undefined
					? []
					: [
							{ "text": card.word.text, "kind": "string" }
						]
			}
		};
	}

	const { typed, "text": word } = card.word;

	return {
		...item,
		"content": typed
			? {
					"label": label,
					"input": {
						"value": word,
						"submit": { "title": "Say this", "command": "cards.say", "arguments": where }
					}
				}
			: {
					"label": label,
					"cells": [
						{
							"text": word,
							"kind": "string",
							"title": "Choose another",
							"command": { "title": "Choose another", "command": "cards.choose", "arguments": where }
						}
					]
				}
	};
}

function groupOf(box: Box & { "ref"?: SpanRef }, document: vscode.TextDocument): PaneGroup {
	return {
		"id": `box-${box.name}`,
		"at": placeOf(document, box, box.ref),
		"label": box.says,
		"title": box.name
	};
}

async function contentOf(uri: string): Promise<PaneContent | undefined> {
	const document = documentOf(uri);

	if (document === undefined || !["javascript", "typescript"].includes(document.languageId)) {
		return undefined;
	}

	// (the editor draws nothing for a view that throws, and says nothing of it)
	try {
		const { boxes, cards } = await readPlaced(document);

		return cards.every((card) => card.code === true)
			? undefined
			: {
					"items": cards.map((card, index) => itemOf(card, index, uri, document)),
					"groups": boxes.map((box) => groupOf(box, document))
				};
	} catch (error) {
		console.error("Unable to read this file's cards.", error);

		return {
			"items": [
				{
					"id": "failed",
					"at": {
						"lines": [0, 0]
					},
					"content": { "markdown": "Unable to read this file's cards." },
					"tone": "error"
				}
			]
		};
	}
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	context.subscriptions.push(
		vscode.commands.registerCommand(`${VIEW}.paneView`, contentOf),
		vscode.commands.registerCommand("cards.remove", async (uri: string, key: string) => change(uri, key, function(card, text) {
			const [start, end] = linesOf(text, card);

			return { "start": start, "end": end, "now": "" };
		})),
		vscode.commands.registerCommand("cards.say", changeWord),
		vscode.commands.registerCommand("cards.choose", async function(uri: string, key: string) {
			const chosen = await vscode.window.showQuickPick(namesIn(documentOf(uri)?.getText() ?? ""), { "placeHolder": "Which things?" });

			if (chosen !== undefined) {
				await changeWord(uri, key, chosen);
			}
		})
	);

	// (the editor may have asked for a file's cards before this could answer)
	await refreshPane(vscode.commands, VIEW);
}
