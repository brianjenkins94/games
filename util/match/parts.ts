import type { Transport } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

// (a browser takes a message of 256 KB at most over WebRTC, and a side whole may be more)
const PART = 32_768;

// Each message goes in as many parts as it takes, and is put together at the other end.
export function inParts({ listen, onClose, send }: Transport): Transport {
	return {
		"onClose": onClose,
		"send": function(message) {
			const text = JSON.stringify(message);

			for (let from = 0; from < text.length; from += PART) {
				send({
					"part": text.slice(from, from + PART),
					"isLast": from + PART >= text.length
				});
			}
		},
		"listen": function(listener) {
			let parts: string[] = [];

			return listen(function(message) {
				const { isLast, part } = (message ?? {}) as Partial<{ "part": string; "isLast": boolean }>;

				if (typeof part === "string") {
					parts.push(part);

					if (isLast === true) {
						const text = parts.join("");

						parts = [];
						listener(JSON.parse(text));
					}
				}
			});
		}
	};
}

// Whatever comes to one goes out of the other.
export function bridge(one: Transport, other: Transport): () => void {
	const stops = [
		one.listen((message) => { other.send(message); }),
		other.listen((message) => { one.send(message); })
	];

	return () => {
		for (const stop of stops) {
			stop();
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { pipe } = await import("@brianjenkins94/hub");

	const [near, far] = pipe();
	const sizes: number[] = [];
	const heard: unknown[] = [];
	const { send } = near;

	near.send = function(message) {
		sizes.push(JSON.stringify(message).length);
		send(message);
	};

	inParts(far).listen((message) => { heard.push(message); });

	const long = {
		"said": "\"".repeat(100_000)
	};

	inParts(near).send(long);
	inParts(near).send(1);
	await new Promise((resolve) => {
		setTimeout(resolve, 20);
	});
	assert.deepEqual(heard, [long, 1]);
	assert.ok(sizes.length > 3 && Math.max(...sizes) < 256_000);
}
