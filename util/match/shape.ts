import type { Place } from "./simulation";
import { isEntry } from "@brianjenkins94/util/env";
import { FP } from "./simulation";

// A box with its corners cut off: half its width, half its height, and how far its corners reach, across and down
// together. Two of them touch as one does that's as big as both.
export interface Shape { "w": number; "h": number; "d": number }

export interface Standing extends Place { "shape": Shape }

// In pixels. With half its width cut off each corner it's a diamond, as it is unless it's said.
export function octagon(wide: number, high = wide, corner = wide / 2): Shape {
	return { "w": wide * FP / 2, "h": high * FP / 2, "d": (wide / 2 + high / 2 - corner) * FP };
}

// Its corners around a place, all in pixels, to be drawn.
export function outlineOf({ d, h, w }: Shape, { x, y }: Place): Place[] {
	const [across, down] = [d - h, d - w];

	return [
		[across, -h],
		[w, -down],
		[w, down],
		[across, h],
		[-across, h],
		[-w, down],
		[-w, -down],
		[-across, -h]
	].map(([right, below]) => ({ "x": x + right / FP, "y": y + below / FP }));
}

export function sum(one: Shape, other: Shape): Shape {
	return { "w": one.w + other.w, "h": one.h + other.h, "d": one.d + other.d };
}

// How far out of a shape a place is, from its middle, or how far in, below 0.
export function outside({ d, h, w }: Shape, dx: number, dy: number): number {
	const across = Math.abs(dx);
	const down = Math.abs(dy);

	return Math.max(across - w, down - h, across + down - d);
}

export function gap(one: Standing, other: Standing): number {
	return outside(sum(one.shape, other.shape), one.x - other.x, one.y - other.y);
}

function turn(shape: Shape, x: number, y: number, dx: number, dy: number, part: number): number {
	return part > 0 && part < 1
		? outside(shape, x + dx * part, y + dy * part)
		: Infinity;
}

// How far out of a shape a straight line stays, which is least at one of its ends, or where it goes from one side of the
// shape to the next.
export function nearest(from: Place, to: Place, middle: Place, shape: Shape): number {
	const { d, h, w } = shape;
	const [x, y] = [from.x - middle.x, from.y - middle.y];
	const [dx, dy] = [to.x - from.x, to.y - from.y];
	let least = Math.min(outside(shape, x, y), outside(shape, x + dx, y + dy), turn(shape, x, y, dx, dy, -x / dx), turn(shape, x, y, dx, dy, -y / dy));

	for (let side = -1; side <= 1; side += 2) {
		least = Math.min(
			least,
			turn(shape, x, y, dx, dy, (side * (d - h) - x) / dx),
			turn(shape, x, y, dx, dy, (side * (d - w) - y) / dy),
			turn(shape, x, y, dx, dy, (side * (w - h) - x + y) / (dx - dy)),
			turn(shape, x, y, dx, dy, (side * (w - h) - x - y) / (dx + dy))
		);
	}

	return least;
}

// Whether one can go straight there past those standing, `slack` into them at most. One that's further into another
// already may go, if it's away from it.
export function keepsOff(from: Place, to: Place, shape: Shape, standing: Standing[], slack: number): boolean {
	return standing.every(function(each) {
		const wide = shape.w + each.shape.w;
		const high = shape.h + each.shape.h;

		if (each.x - wide > Math.max(from.x, to.x) || each.x + wide < Math.min(from.x, to.x) || each.y - high > Math.max(from.y, to.y) || each.y + high < Math.min(from.y, to.y)) {
			return true;
		}

		const both = sum(shape, each.shape);
		const near = nearest(from, to, each, both);

		return near >= -slack || (near >= outside(both, from.x - each.x, from.y - each.y) && outside(both, to.x - each.x, to.y - each.y) > near);
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const middle = { "x": 0, "y": 0 };

	// a line comes as near as the nearest of its places, whatever the shape
	for (const shape of [
		octagon(64),
		octagon(128, 128, 32),
		octagon(192, 128, 16)
	]) {
		for (let turn = 0; turn < 360; turn += 7) {
			const place = (angle: number, far: number) => ({ "x": Math.cos(angle * Math.PI / 180) * far * FP, "y": Math.sin(angle * Math.PI / 180) * far * FP });
			const [from, to] = [
				place(turn, 150),
				place(turn * 5 + 90, 170)
			];
			let least = Infinity;

			for (let part = 0; part <= 1; part += 0.0005) {
				least = Math.min(least, outside(shape, from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part));
			}

			assert.ok(Math.abs(nearest(from, to, middle, shape) - least) < FP / 5, `${String(turn)}: ${String(nearest(from, to, middle, shape))} and ${String(least)}`);
		}
	}

	// a wide one goes past another's corner where a box would hit it, and not past its side
	const wide = octagon(128, 128, 32);
	const other = {
		...middle,
		"shape": octagon(64)
	};
	const goes = (from: [number, number], to: [number, number]) => keepsOff({ "x": from[0] * FP, "y": from[1] * FP }, { "x": to[0] * FP, "y": to[1] * FP }, wide, [other], 0);

	assert.equal(goes([-160, 32], [32, -160]), true);
	assert.equal(goes([-96, 0], [-96, -96]), true);
	assert.equal(goes([-90, 160], [-90, -160]), false);
}
