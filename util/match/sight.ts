import { isEntry } from "@brianjenkins94/util/env";

// Two players find which tiles they both have, and neither learns of the rest. A tile is a point on X25519's curve, each
// multiplies the points by a secret of its own, and only a tile both have comes out the same by both secrets.
// SOURCE: https://www.rfc-editor.org/rfc/rfc7748
const PRIME = 2n ** 255n - 19n;
const CURVE = 486662n;
const BYTES = 32;

const points = new Map<string, Promise<string>>();

function toText(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

function toBytes(text: string) {
	return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

export async function digest(text: string): Promise<string> {
	return toText(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

function isSquare(value: bigint): boolean {
	let power = 1n;
	let base = value % PRIME;

	for (let left = (PRIME - 1n) / 2n; left > 0n; left >>= 1n) {
		if ((left & 1n) === 1n) {
			power = power * base % PRIME;
		}

		base = base * base % PRIME;
	}

	return power === 1n;
}

async function findPoint(name: string): Promise<string> {
	for (let attempt = 0; ; attempt += 1) {
		const bytes = toBytes(await digest(`${name} ${String(attempt)}`));

		bytes[BYTES - 1] &= 0x7F;

		const u = bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);

		if (u < PRIME && isSquare((u * u * u + CURVE * u * u + u) % PRIME)) {
			return toText(bytes);
		}
	}
}

// (made once: finding a point takes longer than multiplying it)
export async function pointOf(name: string): Promise<string> {
	if (!points.has(name)) {
		points.set(name, findPoint(name));
	}

	return points.get(name);
}

export async function makeSecret(): Promise<CryptoKey> {
	const { privateKey } = await crypto.subtle.generateKey({ "name": "X25519" }, false, ["deriveBits"]);

	return privateKey;
}

export async function multiply(secret: CryptoKey, given: string[]): Promise<string[]> {
	return Promise.all(given.map(async function(point) {
		const key = await crypto.subtle.importKey("raw", toBytes(point), { "name": "X25519" }, false, []);

		return toText(new Uint8Array(await crypto.subtle.deriveBits({ "name": "X25519", "public": key }, secret, BYTES * 8)));
	}));
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const pointsOf = async (tiles: string[]) => Promise.all(tiles.map(pointOf));
	const mine = await makeSecret();
	const theirs = await makeSecret();

	const asked = await multiply(mine, await pointsOf(["3 4", "9 9", "5 1"]));
	const answered = await multiply(theirs, asked);
	const lit = await multiply(theirs, await pointsOf(["5 1", "3 4", "7 7"]));
	const both = await multiply(mine, lit);

	assert.deepEqual(answered.map((point) => both.includes(point)), [true, false, true]);

	// what crosses says nothing of a tile to one who tries them all
	const everywhere = await pointsOf(Array.from({ "length": 100 }, (_, index) => `${String(index % 10)} ${String(Math.floor(index / 10))}`));

	assert.equal([
		...asked,
		...answered,
		...lit
	].some((point) => everywhere.includes(point)), false);
}
