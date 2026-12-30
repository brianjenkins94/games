import type { KeptSide } from "./player";
import type { State } from "./referee";

const DATABASE = "matches kept";
const SIDES = "sides";
// A side nobody has come back to by then is let go.
const LET_GO_AFTER = 24 * 60 * 60 * 1000;

// What a page keeps of its match, for when it reloads.
export interface Kept { "at": number; "state": State; "side": KeptSide }

export interface Keep {
	"read": () => Promise<Kept | undefined>;
	"write": (kept: Kept) => Promise<void>;
}

async function done<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise(function(resolve, reject) {
		request.onsuccess = () => { resolve(request.result); };
		request.onerror = () => { reject(request.error); };
	});
}

async function open(): Promise<IDBDatabase> {
	const request = indexedDB.open(DATABASE, 1);

	request.onupgradeneeded = () => { request.result.createObjectStore(SIDES); };

	return done(request);
}

// In the browser's own database, which has room for as much as the disk does, give or take. A session's storage has 5 MB.
export function keepHere(who: string): Keep {
	const opened = open();

	return {
		"read": async function() {
			const sides = (await opened).transaction(SIDES, "readwrite").objectStore(SIDES);
			const names = await done(sides.getAllKeys()) as string[];
			const all = await done(sides.getAll()) as Kept[];

			for (const [index, { at }] of all.entries()) {
				if (Date.now() - at > LET_GO_AFTER) {
					sides.delete(names[index]);
				}
			}

			return done(sides.get(who));
		},
		"write": async function(kept) {
			const transaction = (await opened).transaction(SIDES, "readwrite");
			const written = new Promise<void>(function(resolve, reject) {
				transaction.oncomplete = () => { resolve(); };
				transaction.onabort = () => { reject(transaction.error); };
			});

			transaction.objectStore(SIDES).put(kept, who);
			// (a page on its way out doesn't stay to see it done)
			transaction.commit();

			return written;
		}
	};
}
