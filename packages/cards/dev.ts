import type { ServerResponse } from "node:http";
import * as http from "node:http";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { buildExtension, OUT } from "./build";

const port = Number(process.env["PORT"] ?? 5195);
const editor = process.env["EDITOR_URL"] ?? "https://editor.unusuallygood.dev/brianjenkins94/games";
const headers = { "access-control-allow-origin": "*", "cache-control": "no-cache", "cross-origin-resource-policy": "cross-origin" };
const listening = new Set<ServerResponse>();

http.createServer(async function(request, response) {
	const { pathname } = new URL(request.url, "http://localhost");

	// The editor reloads when it's told here that an extension it loaded from this machine has changed.
	if (pathname === "/__changes") {
		response.writeHead(200, { ...headers, "content-type": "text/event-stream" });
		response.write(": listening\n\n");
		listening.add(response);
		request.on("close", () => listening.delete(response));
	} else if (pathname === "/package.json" || pathname === "/extension.js") {
		response.writeHead(200, {
			...headers,
			"content-type": pathname.endsWith(".json")
				? "application/json"
				: "text/javascript"
		});
		response.end(await fs.readFile(path.join(OUT, pathname)));
	} else {
		response.writeHead(404, headers);
		response.end();
	}
}).listen(port, "localhost");

await buildExtension({
	"build": { "watch": {} },
	"plugins": [
		{
			"name": "changes",
			"closeBundle": function() {
				for (const response of listening) {
					response.write("event: change\ndata:\n\n");
				}
			}
		}
	]
});

console.log(`The editor with it: ${editor}?extension=${encodeURIComponent(`http://localhost:${port}/`)}`);
