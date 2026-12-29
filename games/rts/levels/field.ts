import { Tilemap } from "../../../util/phaser/Tilemap";

const _ = undefined;

export const field = new Tilemap(20, 11, 64, 64);

field.addTileset("grass", new URL("../assets/sprites/grass.svg", import.meta.url).toString());
field.addTileset("blue", new URL("../assets/sprites/blue.svg", import.meta.url).toString());
field.addTileset("red", new URL("../assets/sprites/red.svg", import.meta.url).toString());

field.addLayer("ground")
	.fill(1);

field.addObjectLayer("units")
	.bitblt(2, 3, [
		[
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3
		],
		[
			_,
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3,
			_
		],
		[
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_
		],
		[
			_,
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3,
			_
		],
		[
			2,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			_,
			3
		]
	]);
