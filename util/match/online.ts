import type { Transport } from "@brianjenkins94/hub";
import type { MetricsReporter } from "@brianjenkins94/observability";
import type { Logger } from "@brianjenkins94/util/logger";
import type { DataConnection } from "peerjs";
import { dataChannelTransport } from "@brianjenkins94/hub";
import { watchPeerConnection } from "@brianjenkins94/observability";
import { BaseConnectionErrorType, Peer, PeerError } from "peerjs";
import { bridge, inParts } from "./parts";

export interface Joining {
	// Someone's page has come to this one, which hosts.
	"bring": (transport: Transport) => () => void;
	"nameLink": (to: "guest" | "host") => string;
	"log": Logger;
	"metrics": MetricsReporter;
}

function join(connection: DataConnection, to: "guest" | "host", { log, metrics, nameLink }: Omit<Joining, "bring">, link: (transport: Transport) => () => void) {
	const { peerConnection } = connection;
	const stop = watchPeerConnection(peerConnection, {
		"name": nameLink(to),
		"channel": () => connection.dataChannel,
		"log": log,
		"metrics": metrics
	});
	let unlink: (() => void) | undefined;

	function closed(error?: Error) {
		connection.off("close", closed);
		connection.off("error", closed);
		unlink?.();
		stop(error);
	}

	function open() {
		unlink = link(inParts(dataChannelTransport(connection.dataChannel)));
	}

	if (connection.open) {
		open();
	} else {
		connection.once("open", open);
	}

	// (PeerJS closes one that failed, and says "close" too only if it had opened)
	connection.on("close", closed);
	connection.on("error", closed);

	// (and not one whose other page went without a word)
	peerConnection.addEventListener("connectionstatechange", function() {
		if (peerConnection.connectionState === "failed") {
			connection.emit("error", new PeerError(BaseConnectionErrorType.NegotiationFailed, "The connection failed."));
			connection.close();
		}
	});
}

async function opened(peer: Peer) {
	await new Promise<void>(function(resolve, reject) {
		peer.once("open", () => { resolve(); });
		peer.once("error", reject);
	});
	// (so whoever's next to host needn't wait for the broker to notice)
	addEventListener("pagehide", () => { peer.destroy(); });
}

export interface Reached { "hostGone": Promise<void>; "connect": (transport: Transport) => () => void }

// Whoever has the match's name with PeerJS's broker is its host, and each player who comes has a connection of their own to
// them. Only a guest is told when the host is gone.
export async function reach(name: string, joining: Joining): Promise<Reached | undefined> {
	const host = new Peer(name);

	try {
		await opened(host);
		host.on("connection", function(connection) {
			join(connection, "guest", joining, joining.bring);
		});
		host.on("disconnected", function() {
			if (!host.destroyed) {
				host.reconnect();
			}
		});

		return undefined;
	} catch (error) {
		host.destroy();

		if (error.type !== "unavailable-id") {
			throw error;
		}
	}

	const guest = new Peer(crypto.randomUUID());

	try {
		await opened(guest);

		const dial = () => guest.connect(name, { "reliable": true, "serialization": "raw" });
		const first = dial();
		let free: DataConnection | undefined = first;

		await new Promise<void>(function(resolve, reject) {
			first.once("open", () => { resolve(); });
			first.once("error", reject);
			guest.once("error", reject);
		});

		return {
			"connect": function(transport) {
				const connection = free ?? dial();
				// (what's said before it's open)
				const held: unknown[] = [];
				let stop = transport.listen((message) => { held.push(message); });

				free = undefined;
				join(connection, "host", joining, function(far) {
					stop();

					for (const message of held) {
						far.send(message);
					}

					stop = bridge(transport, far);

					return stop;
				});

				return () => {
					stop();

					// (the first says when the host is gone)
					if (connection !== first) {
						connection.close();
					}
				};
			},
			"hostGone": new Promise(function(resolve) {
				first.once("close", function() {
					guest.destroy();
					resolve();
				});
			})
		};
	} catch (error) {
		guest.destroy();

		throw error;
	}
}
