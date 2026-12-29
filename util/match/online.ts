import type { Transport } from "@brianjenkins94/hub";
import type { MetricsReporter } from "@brianjenkins94/observability";
import type { Logger } from "@brianjenkins94/util/logger";
import type { DataConnection } from "peerjs";
import { dataChannelTransport } from "@brianjenkins94/hub";
import { watchPeerConnection } from "@brianjenkins94/observability";
import { BaseConnectionErrorType, Peer, PeerError } from "peerjs";

export interface Joining {
	"link": (transport: Transport) => () => void;
	"nameLink": (to: "guest" | "host") => string;
	"log": Logger;
	"metrics": MetricsReporter;
}

function join(connection: DataConnection, to: "guest" | "host", { link, nameLink, log, metrics }: Joining) {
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

	connection.once("open", function() {
		unlink = link(dataChannelTransport(connection.dataChannel));
	});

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

// Whoever has the match's name with PeerJS's broker is its host, and each who comes links to them. Only a guest
// is told when the host is gone.
export async function reach(name: string, joining: Joining): Promise<{ "hostGone"?: Promise<void> }> {
	const host = new Peer(name);

	try {
		await opened(host);
		host.on("connection", function(connection) {
			join(connection, "guest", joining);
		});
		host.on("disconnected", function() {
			if (!host.destroyed) {
				host.reconnect();
			}
		});

		return {};
	} catch (error) {
		host.destroy();

		if (error.type !== "unavailable-id") {
			throw error;
		}
	}

	const guest = new Peer(crypto.randomUUID());

	try {
		await opened(guest);

		const connection = guest.connect(name, { "reliable": true, "serialization": "raw" });

		join(connection, "host", joining);

		await new Promise<void>(function(resolve, reject) {
			connection.once("open", () => { resolve(); });
			connection.once("error", reject);
			guest.once("error", reject);
		});

		return {
			"hostGone": new Promise(function(resolve) {
				connection.once("close", function() {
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
