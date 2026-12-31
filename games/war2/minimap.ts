import { myTeam } from "../../util/match";
import { Pieces } from "../../util/phaser/pieces";
import { level } from "./levels";
import { darknessAt, roomOf } from "./rules";

const canvas = document.querySelector<HTMLCanvasElement>("#minimap");
const pen = canvas.getContext("2d");

const { tilemap } = level;
const [WIDE, HIGH] = [tilemap.width * tilemap.tilewidth, tilemap.height * tilemap.tileheight];
const SCALE = Math.min(canvas.width / WIDE, canvas.height / HIGH);

// The ground is a picture of its own, a pixel to a tile, or to more of them on a map that's bigger than this.
const MOST = 256;
const TILES = Math.ceil(Math.max(tilemap.width, tilemap.height) / MOST);
const [ACROSS, DOWN] = [Math.ceil(tilemap.width / TILES), Math.ceil(tilemap.height / TILES)];
// (it's looked at again a few rows a frame, so it's four times a second, whatever the size of the map)
const ROWS = 16;

const [OWN, OTHERS, VIEW] = ["#00cc44", "#dd2222", "#ffffff"];
const SMALLEST = 2;

// What colour each tile is from afar, by its gid.
function coloursOf(scene): Uint8ClampedArray[] {
	const colours: Uint8ClampedArray[] = [];
	const { tileheight, tilewidth } = tilemap;

	for (const { columns, firstgid, name, spacing, tilecount } of tilemap.tilesets) {
		const rows = tilecount / columns;
		const small = new OffscreenCanvas(columns, rows).getContext("2d");

		small.imageSmoothingQuality = "high";

		for (let id = 0; id < tilecount; id += 1) {
			const [column, row] = [id % columns, Math.floor(id / columns)];

			small.drawImage(scene.textures.get(name).getSourceImage(), column * (tilewidth + spacing), row * (tileheight + spacing), tilewidth, tileheight, column, row, 1, 1);
		}

		const { data } = small.getImageData(0, 0, columns, rows);

		for (let id = 0; id < tilecount; id += 1) {
			colours[firstgid + id] = data.subarray(4 * id, 4 * id + 3);
		}
	}

	return colours;
}

function drawThings(scene, team: string, colour: string) {
	pen.fillStyle = colour;

	for (const thing of scene.query(team)) {
		const size = Math.max(SMALLEST, roomOf(thing).width * SCALE);

		pen.fillRect(Math.round(thing.x * SCALE - size / 2), Math.round(thing.y * SCALE - size / 2), Math.round(size), Math.round(size));
	}
}

function drawView({ height, scrollX, scrollY, width }) {
	const [left, right] = [scrollX, scrollX + width].map((x) => Math.round(Math.min(Math.max(x, 0), WIDE) * SCALE));
	const [top, bottom] = [scrollY, scrollY + height].map((y) => Math.round(Math.min(Math.max(y, 0), HIGH) * SCALE));

	pen.strokeStyle = VIEW;
	pen.strokeRect(left + 0.5, top + 0.5, right - left - 1, bottom - top - 1);
}

// The whole map, as far as a player's side has seen it, with who's there and where the view is, which goes where it's pressed.
export function showMinimap(scene, teams: string[]) {
	const camera = scene.cameras.main;
	const colours = coloursOf(scene);
	const ground = tilemap.layers.find((layer) => layer instanceof Pieces);
	const picture = new OffscreenCanvas(ACROSS, DOWN).getContext("2d");
	const rows = picture.createImageData(ACROSS, ROWS);
	let next = 0;

	function drawGround() {
		for (let index = 0; index < ACROSS * ROWS; index += 1) {
			const column = Math.min(index % ACROSS * TILES + (TILES >> 1), tilemap.width - 1);
			const row = Math.min((next + Math.floor(index / ACROSS)) * TILES + (TILES >> 1), tilemap.height - 1);
			const light = 1 - darknessAt(scene, column, row);
			// (ground nobody has seen isn't asked for, so its piece isn't made)
			const colour = light === 0
				? undefined
				: colours[ground.gidAt(column, row)];

			for (const part of [0, 1, 2]) {
				rows.data[4 * index + part] = (colour?.[part] ?? 0) * light;
			}

			rows.data[4 * index + 3] = 255;
		}

		picture.putImageData(rows, 0, next);
		next = next + ROWS >= DOWN
			? 0
			: next + ROWS;
	}

	function look({ buttons, offsetX, offsetY }: PointerEvent) {
		if ((buttons & 1) === 1) {
			camera.centerOn(offsetX / SCALE, offsetY / SCALE);
		}
	}

	canvas.addEventListener("pointerdown", function(event) {
		// (so it's still this that's dragged on as the pointer leaves it)
		canvas.setPointerCapture(event.pointerId);
		look(event);
	});
	canvas.addEventListener("pointermove", look);

	scene.events.on("postupdate", function() {
		const mine = myTeam(scene);

		drawGround();
		pen.clearRect(0, 0, canvas.width, canvas.height);
		pen.imageSmoothingEnabled = ACROSS > canvas.width;
		pen.drawImage(picture.canvas, 0, 0, WIDE * SCALE, HIGH * SCALE);

		for (const team of teams) {
			drawThings(scene, team, team === mine
				? OWN
				: OTHERS);
		}

		drawView(camera);
	});
}
