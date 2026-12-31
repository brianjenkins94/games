import { isCI } from "@brianjenkins94/util/env";
import { defineConfig } from "@playwright/test";

const PORT = process.env["PORT"] ?? "5173";
const address = `http://localhost:${PORT}${isCI
	? "/games/war2/"
	: "/"}`;

export default defineConfig({
	// (kept out of the way: what a failed test leaves)
	"outputDir": "node_modules/.playwright",
	// (in the editor, a person answers whether it may connect meanwhile)
	"timeout": 240_000,
	"use": {
		// (the field is about 1280 by 704, between what's over it and under it)
		"viewport": { "width": 1280, "height": 867 },
		"baseURL": address,
		"channel": isCI
			? "chrome"
			: undefined,
		"launchOptions": { "executablePath": process.env["CHROME_PATH"] }
	},
	"webServer": {
		// (CI plays what's published)
		"command": isCI
			? `npm run build && vite preview --outDir ../../docs/war2 --base /games/war2/ --port ${PORT} --strictPort`
			: "npm run dev",
		"url": address,
		"reuseExistingServer": !isCI
	}
});
