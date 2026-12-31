import type { SpanRef } from "@brianjenkins94/editor-api/annotations";
import type { PaneAt, PaneBlank, PaneContent, PaneDrop, PaneItem } from "@brianjenkins94/editor-api/pane";
import type { Box, Card, Holder, Range, Read, Word } from "./read";
import { annotations } from "@brianjenkins94/editor-api/annotations";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { levelOf } from "./level";
import { readCards, wordsOf } from "./read";
import { changes, dropped, filled, LIBRARY } from "./write";

const VIEW = "cards";

// What's drawn, with the BABLR spans it's drawn by. An id is a card's statements' spans, so one with the same id is the same
// card of the same code, or a function's name. `isPlaced` is whether BABLR can parse the file: nothing's changed while it can't.
interface Placed extends Read { "refs": Map<Holder, SpanRef | undefined>; "ids": Map<Holder, string>; "isPlaced": boolean }

function documentOf(uri: string): vscode.TextDocument | undefined {
	return vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri);
}

async function levelsBeside(document: vscode.TextDocument): Promise<string[]> {
	const levels = await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, ".."), "levels/**/*.ts"));

	return Promise.all(levels.map(async (level) => new TextDecoder().decode(await vscode.workspace.fs.readFile(level))));
}

async function spansOf(document: vscode.TextDocument, ranges: Range[]): Promise<(SpanRef | undefined)[]> {
	const answer = await annotations(vscode.commands).refer(document.getText(), vscode.workspace.asRelativePath(document.uri, false), ranges);

	return "value" in answer
		? answer.value
		: ranges.map(() => undefined);
}

async function readPlaced(document: vscode.TextDocument): Promise<Placed> {
	const read = readCards(document.getText(), levelOf(await levelsBeside(document)));
	const { boxes, cards } = read;
	const spans = await spansOf(document, [
		...boxes,
		...cards.flatMap(({ statements }) => statements)
	]);
	const refs = new Map<Holder, SpanRef | undefined>();
	const ids = new Map<Holder, string>();

	for (const box of boxes) {
		refs.set(box, spans.shift());
		ids.set(box, `box-${box.name}`);
	}

	for (const [index, card] of cards.entries()) {
		const its = spans.splice(0, card.statements.length);

		// (a span is one statement's, so a card of several is placed by its lines)
		refs.set(card, its.length === 1
			? its[0]
			: undefined);
		ids.set(card, its.includes(undefined)
			? `card-${index}`
			: its.map(({ span }) => span).join(" "));
	}

	return {
		...read,
		"refs": refs,
		"ids": ids,
		"isPlaced": cards.length === 0 || ![...ids.values()].includes("card-0")
	};
}

// What's changed is the code as it is now, by what was drawn of it. If that's gone, or no longer the same code, nothing is.
async function change(uri: string, needed: (string | undefined)[], become: (text: string, read: Placed, found: (Holder | undefined)[]) => string): Promise<void> {
	const document = documentOf(uri);
	const version = document?.version;
	const read = document === undefined
		? undefined
		: await readPlaced(document);
	const found = needed.map((id) => [...read?.ids ?? []].find(([, each]) => each === id)?.[0]);

	if (read === undefined || !read.isPlaced || document.version !== version || found.some((each, index) => each === undefined && needed[index] !== undefined)) {
		throw new Error("The code has changed since this card was drawn.");
	}

	const edit = new vscode.WorkspaceEdit();

	for (const { end, now, start } of changes(document.getText(), become(document.getText(), read, found))) {
		edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), now);
	}

	if (edit.size > 0 && !await vscode.workspace.applyEdit(edit)) {
		throw new Error("Unable to change the code.");
	}
}

async function fill(uri: string, id: string, index: number, now: string): Promise<void> {
	await change(uri, [id], (text, read, [card]) => filled(text, read, card as Card, index, now));
}

async function drop(uri: string, { block, entry, index, into }: PaneDrop): Promise<void> {
	await change(uri, [block, into], (text, read, [card, holder]) => dropped(text, read, { "card": card as Card, "entry": entry, "into": holder, "index": index }));
}

function placeOf(document: vscode.TextDocument, { end, start }: Range, ref: SpanRef | undefined): PaneAt {
	return ref === undefined
		? {
				"lines": [document.positionAt(start).line, document.positionAt(end).line]
			}
		: { "ref": ref };
}

function blankOf(word: Word, where: unknown[]): PaneBlank {
	return word.choices === undefined
		? {
				"text": word.text,
				"input": {
					"value": word.text,
					"submit": { "title": "Write this", "command": word.typed === "number"
						? "cards.count"
						: "cards.say", "arguments": where }
				}
			}
		: {
				"text": word.text,
				"choices": word.choices.map(({ now, title }) => ({ "title": title, "command": "cards.fill", "arguments": [...where, now] }))
			};
}

function itemOf(card: Card, { ids, isPlaced, refs }: Placed, uri: string, document: vscode.TextDocument): PaneItem {
	const id = ids.get(card);
	const at = placeOf(document, card, refs.get(card));

	// (what's outside every rule stays where it is)
	if (card.in === undefined) {
		return {
			"id": id,
			"at": at,
			"content": { "label": "Code", "cells": [] }
		};
	}

	const words = wordsOf(card);

	return {
		"id": id,
		"at": at,
		"in": ids.get(card.in),
		"content": {
			"block": {
				"kind": card.kind,
				"icon": card.icon,
				"sentence": card.sentence.map((part) => {
					if (typeof part === "string") {
						return part;
					}

					return isPlaced
						? blankOf(part, [uri, id, words.indexOf(part)])
						: part.text;
				}),
				...card.needs !== undefined && { "needs": card.needs },
				...card.body !== undefined && { "holds": true as const }
			}
		}
	};
}

function groupOf(box: Box, { ids, refs }: Placed, document: vscode.TextDocument) {
	return {
		"id": ids.get(box),
		"at": placeOf(document, box, refs.get(box)),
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
		const read = await readPlaced(document);

		return read.boxes.length === 0
			? undefined
			: {
					"items": read.cards.map((card) => itemOf(card, read, uri, document)),
					"groups": read.boxes.map((box) => groupOf(box, read, document)),
					"library": LIBRARY.map(({ icon, id, title }) => ({ "id": id, "icon": icon, "title": title })),
					...read.isPlaced && {
						"drop": { "title": "Change the rule", "command": "cards.drop", "arguments": [uri] }
					}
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
		vscode.commands.registerCommand("cards.fill", fill),
		vscode.commands.registerCommand("cards.say", async (uri: string, id: string, index: number, said: string) => fill(uri, id, index, JSON.stringify(said))),
		vscode.commands.registerCommand("cards.count", async function(uri: string, id: string, index: number, said: string) {
			if (!/^-?\d+(?:\.\d+)?$/u.test(said.trim())) {
				throw new Error("That has to be a number.");
			}

			await fill(uri, id, index, said.trim());
		}),
		vscode.commands.registerCommand("cards.drop", drop)
	);

	// (the editor may have asked for a file's cards before this could answer)
	await refreshPane(vscode.commands, VIEW);
}
