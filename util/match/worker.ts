import type { PlainGround } from "./ground";
import type { Kind, Start } from "./history";
import type { Kept } from "./referee";
import { portTransport } from "@brianjenkins94/hub";
import { groundFrom } from "./ground";
import { Referee } from "./referee";

const BEAT = 50;

export interface Started { "ground": PlainGround; "kinds": Record<string, Kind>; "starts": Record<string, Start[]>; "kept"?: Kept }

// What a page says to the worker its referee is in, besides what goes over each player's own port.
export type ToWorker = { "start": Started } | { "connect": number; "isHost": boolean } | { "leave": number };

const leaves = new Map<number, () => void>();
let referee: Referee;

addEventListener("message", function({ data, ports }: MessageEvent<ToWorker>) {
	if ("start" in data) {
		const { ground, kept, kinds, starts } = data.start;

		referee = new Referee({
			"kept": kept,
			"limits": {
				"ground": groundFrom(ground),
				"kinds": kinds
			},
			"starts": starts
		});
		setInterval(() => { referee.beat(); }, BEAT);
	} else if ("connect" in data) {
		leaves.set(data.connect, referee.connect(portTransport(ports[0]), data.isHost));
	} else {
		leaves.get(data.leave)?.();
		leaves.delete(data.leave);
	}
});
