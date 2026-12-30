import { isEntry } from "@brianjenkins94/util/env";

const BLOCK = 64;

const primes = Array.from({ "length": 312 }, (_, number) => number).filter((number) => number > 1 && !Array.from({ "length": number }, (_, by) => by).some((by) => by > 1 && number % by === 0));
const [ROUNDS, FIRST] = [
	primes.map(Math.cbrt),
	primes.slice(0, 8).map(Math.sqrt)
].map((roots) => Int32Array.from(roots, (root) => root % 1 * 2 ** 32));

const turned = (word: number, by: number) => (word >>> by) | (word << (32 - by));

// SHA-256, which is what the browser has. (its own answers later, and only on a page that came over https)
export function digest(text: string): string {
	const said = new TextEncoder().encode(text);
	const bytes = new Uint8Array(Math.ceil((said.length + 9) / BLOCK) * BLOCK);
	const view = new DataView(bytes.buffer);
	const words = new Int32Array(BLOCK);
	const sums = Int32Array.from(FIRST);

	bytes.set(said);
	bytes[said.length] = 0x80;
	view.setBigUint64(bytes.length - 8, BigInt(said.length) * 8n);

	for (let from = 0; from < bytes.length; from += BLOCK) {
		let [a, b, c, d, e, f, g, h] = sums;

		for (let index = 0; index < BLOCK; index += 1) {
			if (index < 16) {
				words[index] = view.getInt32(from + 4 * index);
			} else {
				const [near, far] = [words[index - 15], words[index - 2]];

				words[index] = words[index - 16] + (turned(near, 7) ^ turned(near, 18) ^ (near >>> 3)) + words[index - 7] + (turned(far, 17) ^ turned(far, 19) ^ (far >>> 10));
			}

			const one = h + (turned(e, 6) ^ turned(e, 11) ^ turned(e, 25)) + ((e & f) ^ (~e & g)) + ROUNDS[index] + words[index];
			const other = (turned(a, 2) ^ turned(a, 13) ^ turned(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));

			h = g;
			g = f;
			f = e;
			e = (d + one) | 0;
			d = c;
			c = b;
			b = a;
			a = (one + other) | 0;
		}

		for (const [index, word] of [a, b, c, d, e, f, g, h].entries()) {
			sums[index] += word;
		}
	}

	return Array.from(sums, (sum) => (sum >>> 0).toString(16).padStart(8, "0")).join("");
}

// (salted, so it says nothing to anyone who hasn't the salt)
export const digestOf = (salt: string, text: string) => digest(`${salt} ${text}`);

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHash } = await import("node:crypto");

	for (const text of ["", "é".repeat(40), "x".repeat(55), "x".repeat(56), "x".repeat(10_000)]) {
		assert.equal(digest(text), createHash("sha256").update(text).digest("hex"));
	}
}
