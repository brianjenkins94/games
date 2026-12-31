import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// How far a unit goes in a second, in the game's pixels (rules.ts), and how long a page may take to play.
const SPEED = 60;
const SOON = { "timeout": 60_000 };

const says = (page: Page) => page.locator("#status");
const speedOf = (page: Page) => page.locator("#speed");

// Where the blue units are on average, in the game's pixels, by their colour, and how light it is around some places, from
// 0 to 255. (read in the frame that draws them, as what's drawn is gone after it)
async function look(page: Page, places: number[][] = []): Promise<{ "blues": [number, number]; "light": number[] }> {
	return page.evaluate(function(around) {
		return new Promise(function look(resolve) {
			requestAnimationFrame(function() {
				const canvas = document.querySelector("canvas");
				const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext("2d");
				let [across, down, count] = [0, 0, 0];

				copy.drawImage(canvas, 0, 0);

				const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);

				for (let at = 0; at < data.length; at += 4) {
					if (Math.abs(data[at] - 0x0C) + Math.abs(data[at + 1] - 0x48) + Math.abs(data[at + 2] - 0xCC) < 12) {
						across += at / 4 % canvas.width;
						down += Math.floor(at / 4 / canvas.width);
						count += 1;
					}
				}

				if (count === 0) {
					look(resolve);
				} else {
					resolve({
						"blues": [across / count, down / count],
						"light": around.map(function([x, y]) {
							const part = copy.getImageData(x - 16, y - 16, 32, 32).data;

							return part.reduce((sum, value, at) => (at % 4 === 1
								? sum + value
								: sum), 0) / (part.length / 4);
						})
					});
				}
			});
		});
	}, places);
}

const blues = async (page: Page) => (await look(page)).blues;

async function drag(page: Page, from: number[], to = from, button: "left" | "right" = "left") {
	const box = await page.locator("#game-container canvas").boundingBox();
	const at = ([x, y]: number[]): [number, number] => [box.x + x, box.y + y];

	await page.mouse.move(...at(from));
	await page.waitForTimeout(60);
	await page.mouse.down({ "button": button });
	await page.mouse.move(...at(to), { "steps": 4 });
	await page.waitForTimeout(60);
	await page.mouse.up({ "button": button });
	await page.waitForTimeout(100);
}

const send = async (page: Page, to: number[]) => drag(page, to, to, "right");

async function step(page: Page, ticks: number) {
	await page.locator("#step").evaluate(function(button: HTMLElement, times) {
		for (let time = 0; time < times; time += 1) {
			button.click();
		}
	}, ticks);
}

// Where they are once they've come to a stop.
async function settled(page: Page): Promise<[number, number]> {
	const before = await blues(page);

	await page.waitForTimeout(500);

	const [x, y] = await blues(page);

	return x === before[0] && y === before[1]
		? [x, y]
		: settled(page);
}

const ASSET = /\/assets\/(?:war2\/)?((?:graphics|maps)\/.+\.(?:json|png))$/u;

// (what stands in for Warcraft 2's own pictures and maps is what's looked for, wherever they'd come from)
test.beforeEach(async ({ context }) => {
	await context.route(ASSET, async (route) => route.fulfill({
		"path": `assets/${decodeURI(ASSET.exec(route.request().url())[1])}`,
		"headers": { "access-control-allow-origin": "*" }
	}));
});

test("two pages play one match, at the speed its host sets", async ({ page, context }) => {
	const room = `./?room=${crypto.randomUUID()}`;
	const [blue, red] = [page, await context.newPage()];

	await blue.goto(room);
	await expect(says(blue)).toContainText("You're blue", SOON);
	await red.goto(room);
	await expect(says(red)).toHaveText("You're red", SOON);
	await expect(says(blue)).toHaveText("You're blue", SOON);

	// the host's speed is everyone's, and only the host sets it
	await expect(speedOf(red)).toBeDisabled();
	await speedOf(blue).selectOption("0.25");
	await expect(speedOf(red)).toHaveValue("0.25");

	// a player's drag and tap send units, which go a quarter as fast, and then eight times
	const start = await blues(blue);
	const to = [start[0] + 240, start[1]];

	await drag(blue, [30, 30], [1240, 670]);
	await send(blue, to);
	// (what's sent goes from the next turn, which is a second on at this speed, at most)
	await expect.poll(async () => (await blues(blue))[0] - start[0], SOON).toBeGreaterThan(1);

	let began = performance.now();
	const [from] = await blues(blue);

	// (where a page's drawn without a graphics card, a look at it can be most of a second old)
	await blue.waitForTimeout(3000);

	const slowly = ((await blues(blue))[0] - from) / (performance.now() - began) * 1000;

	expect(slowly).toBeGreaterThan(SPEED / 8);
	expect(slowly).toBeLessThan(SPEED / 2);

	const left = to[0] - (await blues(blue))[0];

	began = performance.now();
	await speedOf(blue).selectOption("8");
	// (a group rests in line with the tiles, so half of one off, 16 pixels, at most)
	await expect.poll(async () => Math.abs((await blues(blue))[0] - to[0]), SOON).toBeLessThan(18);
	// (sooner than at a quarter: a page in the editor is busy, and game.ts holds the speed itself)
	expect(performance.now() - began).toBeLessThan(1000 * (left - 18) / (SPEED / 4));

	// paused, they move by the step
	await blue.locator("#pause").click();
	await expect(red.locator("#pause")).toHaveText("Go on");
	await send(blue, start);

	const paused = await blues(blue);

	await blue.waitForTimeout(300);
	expect(await blues(blue)).toEqual(paused);

	// (5 of them at most before what's sent goes)
	for (let step = 0; step < 15; step += 1) {
		await blue.locator("#step").click();
	}

	await blue.waitForTimeout(300);

	const stepped = paused[0] - (await blues(blue))[0];

	expect(stepped).toBeGreaterThan(20);
	expect(stepped).toBeLessThan(46);

	// a reload comes back to its seat, and to the match as it was
	await blue.reload();
	await expect(says(blue)).toHaveText("You're blue", SOON);
	await expect(speedOf(red)).toHaveValue("8");
	await expect(red.locator("#pause")).toHaveText("Go on");

	// one goes, and the other goes on with the match
	const [host, guest] = await speedOf(blue).isDisabled()
		? [red, blue]
		: [blue, red];

	// (a match that's paused waits for nobody)
	await host.locator("#pause").click();
	await expect(guest.locator("#pause")).toHaveText("Pause");

	const team = host === blue
		? "blue"
		: "red";

	await host.close();
	await expect(says(guest)).toHaveText(`Waiting for ${team}`, SOON);
	await expect(says(guest)).toContainText(`and ${team} left`, SOON);
	await expect(speedOf(guest)).toBeEnabled(SOON);
	await guest.locator("#pause").click();
	await expect(guest.locator("#pause")).toHaveText("Go on");
	await expect(speedOf(guest)).toHaveValue("8");
});

test("the right button sends units, with shift there next, and S stops them", async ({ page }) => {
	await page.goto(`./?room=${crypto.randomUUID()}`);
	await expect(says(page)).toContainText("You're blue", SOON);
	// (by the step, so it's the same however slow the machine is)
	await page.locator("#pause").click();

	const start = await settled(page);
	// (up, as the bottom edge is near, and moves the view)
	const [across, above] = [
		[start[0] + 160, start[1]],
		[start[0] + 160, start[1] - 96]
	];
	const near = async (to: number[]) => {
		const [x, y] = await blues(page);

		return Math.hypot(x - to[0], y - to[1]);
	};

	await drag(page, [30, 30], [1240, 670]);
	await send(page, across);
	await page.keyboard.down("Shift");
	await send(page, above);
	await send(page, start);
	await page.keyboard.up("Shift");

	// there, and there, and back, at 3 pixels a tick (who's there first goes on first, so they're never all there)
	await step(page, 10);
	await expect(page.locator("#making")).toHaveText("Queued: 2 steps", SOON);

	for (const [to, ticks] of [
		[across, 44],
		[above, 32],
		[start, 70]
	] as const) {
		await step(page, ticks);
		await expect.poll(async () => near(to), SOON).toBeLessThan(55);
	}

	// (20 ticks are 60 pixels of 160, and one that's stopped goes a tile on at most)
	await settled(page);
	await send(page, across);
	await step(page, 20);
	await expect.poll(async () => near(start), SOON).toBeGreaterThan(40);
	await page.keyboard.press("s");
	await step(page, 40);

	const stopped = await settled(page);

	expect(stopped[0] - start[0]).toBeLessThan(130);
	await step(page, 40);
	expect(await settled(page)).toEqual(stopped);

	// the left button on open ground lets go of them, so there's nobody to send
	await drag(page, [30, 30]);
	await send(page, across);
	await step(page, 40);
	await settled(page);
	// (without the rings around them there's a little more blue)
	expect(await near(stopped)).toBeLessThan(5);
});

test("what's built and trained is on the panel, by a key or a button, and so is calling it off", async ({ page }) => {
	const choice = (says: RegExp | string) => page.locator("#panel").getByRole("button", { "name": says, "exact": true });
	// (how far along each of what's being made is, by the percent)
	const making = async () => page.locator("#making button").evaluateAll((buttons) => buttons.map((button) => [button.ariaLabel, Math.floor(100 * button.querySelector("progress").value)]));
	const [peasant, site] = [
		[576, 352],
		[750, 346]
	];

	await page.goto(`./?room=${crypto.randomUUID()}`);
	await expect(says(page)).toContainText("You're blue", SOON);
	await page.locator("#pause").click();

	await settled(page);

	const lightThere = async () => (await look(page, [site])).light;
	// (it's there to be chosen once the page has played what it was stepped)
	const chooseWhatsThere = async (says: RegExp | string) => {
		await expect(async function() {
			await drag(page, site);
			await expect(choice(says)).toBeVisible({ "timeout": 1000 });
		}).toPass(SOON);
	};

	const before = await lightThere();

	// whoever's chosen says what there is to do: a peasant builds, and nobody does nothing
	await expect(page.locator("#panel button")).toHaveCount(0);
	// (the field is 704 pixels down, so this is let go over the panel)
	await drag(page, [30, 30], [1240, 740]);
	await expect(page.locator("#portrait")).toHaveText("footman ×6");
	await drag(page, peasant);
	await expect(page.locator("#portrait")).toHaveText("peasant 30 / 30");

	// a barracks is put where the pointer is, and called off as it goes up
	await page.keyboard.press("b");
	await expect(choice("Build a barracks")).toBeVisible(SOON);
	await page.keyboard.press("b");
	await drag(page, site);
	await step(page, 60);
	await chooseWhatsThere("Call off the barracks");
	await expect.poll(making, SOON).toEqual([
		["Call off the barracks", expect.closeTo(27, -1)]
	]);
	expect(await lightThere()).not.toEqual(before);
	await page.keyboard.press("Escape");
	await expect(page.locator("#panel button")).toHaveCount(0);
	await step(page, 10);
	await expect.poll(lightThere, SOON).toEqual(before);

	// back a step at a time, from where it'd go to the buildings to what a peasant does
	await drag(page, peasant);
	await choice("Build").click();
	await choice("Build a barracks").click();
	await page.keyboard.press("Escape");
	await expect(choice("Build a barracks")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(choice("Move")).toBeVisible();

	// another there is let go up, and trains the last of the two it's told to, as the first is called off
	await choice("Build").click();
	await choice("Build a barracks").click();
	await drag(page, site);
	await step(page, 210);
	await chooseWhatsThere("Train an archer");
	await choice("Train an archer").click();
	await choice("Train a knight").click();
	await step(page, 30);
	// (of the 70 it takes, so all of them are played)
	await expect.poll(making, SOON).toEqual([
		["Call off the archer", 42],
		["Call off the knight", 0]
	]);
	await choice("Call off the archer").click();
	await expect.poll(making, SOON).toEqual([
		["Call off the knight", 0]
	]);
	await step(page, 100);
	await expect.poll(making, SOON).toEqual([]);

	// (nothing's left to call off, and what's finished stays, with what it's making, as the page reloads)
	await page.keyboard.press("Escape");
	await choice("Train a knight").click();
	await page.reload();
	await expect(says(page)).toContainText("You're blue", SOON);
	await settled(page);
	await drag(page, site);
	await expect(choice("Call off the knight")).toBeVisible();
	await expect(choice("Cancel")).toBeVisible();
});

test("ground nobody has seen is black, and what was seen is dim", async ({ page }) => {
	const [never, left, reached] = [
		[350, 386],
		[620, 456],
		[920, 326]
	];
	const light = async () => (await look(page, [never, left, reached])).light;

	await page.goto(`./?room=${crypto.randomUUID()}`);
	await expect(says(page)).toContainText("You're blue", SOON);
	await speedOf(page).selectOption("8");
	await expect.poll(light, SOON).toEqual([
		0,
		expect.any(Number),
		0
	]);

	const [, seen] = await light();

	expect(seen).toBeGreaterThan(100);

	await drag(page, [30, 30], [1240, 670]);
	await send(page, [870, 276]);
	// (a little of what's drawn there is flowers)
	await expect.poll(async () => (await light())[2], SOON).toBeGreaterThan(seen * 0.8);
	await expect.poll(async () => Math.abs((await light())[1] - seen / 2), SOON).toBeLessThan(5);
	expect((await light())[0]).toBe(0);
});

test("the small map shows where units and the view are, and moves the view", async ({ page }) => {
	const map = page.locator("#minimap");
	// (the middle of what's drawn there in a colour)
	const middleOf = async (colour: number[]) => map.evaluate(function(canvas: HTMLCanvasElement, [red, green, blue]) {
		const { data, width } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
		const found = Array.from({ "length": data.length / 4 }, (_, at) => at).filter((at) => data[4 * at] === red && data[4 * at + 1] === green && data[4 * at + 2] === blue);

		return [
			found.reduce((sum, at) => sum + at % width, 0) / found.length,
			found.reduce((sum, at) => sum + Math.floor(at / width), 0) / found.length
		];
	}, colour);
	const view = async () => middleOf([255, 255, 255]);
	const apart = ([x, y]: number[], [toX, toY]: number[]) => Math.hypot(x - toX, y - toY);

	await page.goto(`./?room=${crypto.randomUUID()}`);
	await expect(says(page)).toContainText("You're blue", SOON);
	await settled(page);

	const units = await middleOf([0, 204, 68]);

	expect(apart(await view(), units)).toBeLessThan(4);

	await map.click({
		"position": { "x": 100, "y": 20 }
	});
	await expect.poll(async () => apart(await view(), [100, 20]), SOON).toBeLessThan(2);

	// back to them, by where they are on it, and there they are on the field
	await map.click({
		"position": { "x": units[0], "y": units[1] }
	});

	const [x, y] = await blues(page);

	// (a pixel of it is 256 of the field's)
	expect(Math.abs(x - 640)).toBeLessThan(400);
	expect(Math.abs(y - 352)).toBeLessThan(300);
});

test("a scene of 600 ticks, which take 30 seconds, plays in 4", async ({ page }) => {
	await page.goto("scenes.html?scene=a+gap+of+one+tile&speed=8");
	await expect(says(page)).toHaveText("Tick 600 of 600", SOON);
});

test("a scene where units fight and fall plays to its end", async ({ page }) => {
	await page.goto("scenes.html?scene=shooters+and+fighters&speed=8");
	await expect(says(page)).toContainText("Tick 1600 of 1600", SOON);
});
