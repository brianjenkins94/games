import { isEntry } from "@brianjenkins94/util/env";

// One player finds which of the few tiles it has are among the many another has, and neither learns of the rest. A tile is
// a point on X25519's curve. The one asking covers its own with a secret, the other multiplies them by a secret of its
// own, as it has all of its tiles, and once the cover is off, a tile both have is the same.
// SOURCE: https://www.rfc-editor.org/rfc/rfc7748
const PRIME = 2n ** 255n - 19n;
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const CURVE = 486662n;
const BYTES = 32;
// (what comes before a secret's bytes, in PKCS #8)
const BEFORE_SECRET = "MC4CAQAwBQYDK2VuBCIEIA==";

const points = new Map<string, Promise<string>>();

function toText(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes));
}

function toBytes(text: string) {
	return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

const toNumber = (bytes: Uint8Array) => bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);

function power(base: bigint, times: bigint, prime: bigint): bigint {
	let result = 1n;
	let squared = base % prime;

	for (let left = times; left > 0n; left >>= 1n) {
		if ((left & 1n) === 1n) {
			result = result * squared % prime;
		}

		squared = squared * squared % prime;
	}

	return result;
}

export async function digest(text: string): Promise<string> {
	return toText(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

const isSquare = (value: bigint) => power(value, (PRIME - 1n) / 2n, PRIME) === 1n;

async function findPoint(name: string): Promise<string> {
	for (let attempt = 0; ; attempt += 1) {
		const bytes = toBytes(await digest(`${name} ${String(attempt)}`));

		bytes[BYTES - 1] &= 0x7F;

		const u = toNumber(bytes);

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

// X25519 only multiplies by a multiple of 8 from 2 ** 254 up to 2 ** 255, and of those that undo one, half are.
export async function makeCover(): Promise<{ "cover": CryptoKey; "uncover": CryptoKey }> {
	for (;;) {
		const bytes = crypto.getRandomValues(new Uint8Array(BYTES));

		bytes[0] &= 0xF8;
		bytes[BYTES - 1] = (bytes[BYTES - 1] & 0x7F) | 0x40;

		let undoes = power(toNumber(bytes), ORDER - 2n, ORDER);

		while (undoes % 8n !== 0n) {
			undoes += ORDER;
		}

		if (undoes >= 2n ** 254n && undoes < 2n ** 255n) {
			const [cover, uncover] = await Promise.all([
				bytes,
				Uint8Array.from({ "length": BYTES }, (_, index) => Number((undoes >> BigInt(8 * index)) & 0xFFn))
			].map(async (secret) => crypto.subtle.importKey("pkcs8", Uint8Array.from([
				...toBytes(BEFORE_SECRET),
				...secret
			]), { "name": "X25519" }, false, ["deriveBits"])));

			return { "cover": cover, "uncover": uncover };
		}
	}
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
	const theirs = await makeSecret();
	const lit = await multiply(theirs, await pointsOf(["5 1", "3 4", "7 7"]));
	const asked: string[] = [];
	const answered: string[] = [];

	// (with one cover and another, as no two are alike)
	for (let time = 0; time < 20; time += 1) {
		const { cover, uncover } = await makeCover();
		const covered = await multiply(cover, await pointsOf(["3 4", "9 9", "5 1"]));
		const multiplied = await multiply(theirs, covered);

		assert.deepEqual((await multiply(uncover, multiplied)).map((point) => lit.includes(point)), [true, false, true]);
		asked.push(...covered);
		answered.push(...multiplied);
	}

	assert.equal(new Set([
		...asked,
		...answered
	]).size, 120);

	// what crosses says nothing of a tile to one who tries them all
	const everywhere = await pointsOf(Array.from({ "length": 100 }, (_, index) => `${String(index % 10)} ${String(Math.floor(index / 10))}`));

	assert.equal([
		...asked,
		...answered,
		...lit
	].some((point) => everywhere.includes(point)), false);
}
