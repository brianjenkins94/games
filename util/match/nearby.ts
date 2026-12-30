import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { FP } from "./simulation";

// (in thousandths of a pixel, about as far as two of the widest reach)
const CELL = 128 * FP;
const ROW = 2 ** 20;

export interface Box { "left": number; "right": number; "top": number; "bottom": number }

export function boxOf(places: Place[]): Box {
	const box = {
		"left": Infinity,
		"right": -Infinity,
		"top": Infinity,
		"bottom": -Infinity
	};

	for (const { x, y } of places) {
		box.left = Math.min(box.left, x);
		box.right = Math.max(box.right, x);
		box.top = Math.min(box.top, y);
		box.bottom = Math.max(box.bottom, y);
	}

	return box;
}

// Who's near a place, by the cell each is in, so nobody's compared with everyone.
export class Nearby<Item> {
	private readonly cells = new Map<number, Set<Item>>();
	private readonly cellOf = new Map<Item, number>();

	put(item: Item, { x, y }: Place) {
		const cell = Math.floor(y / CELL) * ROW + Math.floor(x / CELL);
		const last = this.cellOf.get(item);

		if (cell === last) {
			return;
		}

		this.cells.get(last)?.delete(item);

		if (!this.cells.has(cell)) {
			this.cells.set(cell, new Set());
		}

		this.cells.get(cell).add(item);
		this.cellOf.set(item, cell);
	}

	remove(item: Item) {
		this.cells.get(this.cellOf.get(item))?.delete(item);
		this.cellOf.delete(item);
	}

	// Everyone as near as that to any of these places, across and down, and some that are a little further.
	around(places: Place[], reach: number): Item[] {
		const found: Item[] = [];
		const { bottom, left, right, top } = boxOf(places);
		const last = Math.floor((right + reach) / CELL);

		for (let row = Math.floor((top - reach) / CELL); row <= Math.floor((bottom + reach) / CELL); row += 1) {
			for (let column = Math.floor((left - reach) / CELL); column <= last; column += 1) {
				for (const item of this.cells.get(row * ROW + column) ?? []) {
					found.push(item);
				}
			}
		}

		return found;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const near = new Nearby<number>();
	const places: Place[] = [];
	let last = 1;

	const about = (far: number) => {
		last = Math.imul(last, 48271) >>> 0;

		return Math.floor((last >>> 8) / 2 ** 24 * far * FP);
	};

	// however they've moved about, nobody near is left out
	for (let turn = 0; turn < 2000; turn += 1) {
		const item = turn % 200;

		places[item] = {
			"x": about(2000),
			"y": about(2000)
		};
		near.put(item, places[item]);

		const reach = about(300);
		const [from, to] = [
			{
				"x": about(2000),
				"y": about(2000)
			},
			{
				"x": about(2000),
				"y": about(2000)
			}
		];
		const found = near.around([from, to], reach);

		assert.equal(new Set(found).size, found.length);

		for (const [each, { x, y }] of places.entries()) {
			assert.ok(found.includes(each) || x < Math.min(from.x, to.x) - reach || x > Math.max(from.x, to.x) + reach || y < Math.min(from.y, to.y) - reach || y > Math.max(from.y, to.y) + reach);
		}
	}

	// and few of those who aren't
	assert.ok(near.around([places[0]], 64 * FP).length < 20);
}
