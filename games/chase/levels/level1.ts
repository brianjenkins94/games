import { being, having, Tilemap } from "../../../util/phaser/Tilemap";

const _ = undefined;

export const level1 = new Tilemap(20, 15, 32, 32);

level1.addTileset("floor", new URL("../assets/sprites/floor.svg", import.meta.url).toString());
level1.addTileset("wall", new URL("../assets/sprites/wall.svg", import.meta.url).toString(), [being("blocks")]);
level1.addTileset("player", new URL("../assets/sprites/player.svg", import.meta.url).toString(), [having("score", 0)]);
level1.addTileset("ghost", new URL("../assets/sprites/ghost.svg", import.meta.url).toString());
level1.addTileset("red ghost", new URL("../assets/sprites/red-ghost.svg", import.meta.url).toString(), [being("ghost")]);
level1.addTileset("coin", new URL("../assets/sprites/coin.svg", import.meta.url).toString());
level1.addTileset("nest", new URL("../assets/sprites/nest.svg", import.meta.url).toString());

level1.addLayer("floor")
	.fill(1);

level1.addLayer("wall")
	.bitblt(0, 0, [
		[2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, 2, 2, 2, _, _, 2, _, _, 2, _, _, 2, 2, 2, _, _, 2],
		[2, _, _, 2, _, _, _, _, 2, _, _, 2, _, _, _, _, 2, _, _, 2],
		[2, _, _, 2, _, _, _, _, 2, _, _, 2, _, _, _, _, 2, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, 2, _, _, _, _, 2, _, _, 2, _, _, _, _, 2, _, _, 2],
		[2, _, _, 2, _, _, _, _, 2, _, _, 2, _, _, _, _, 2, _, _, 2],
		[2, _, _, 2, 2, 2, _, _, 2, 2, 2, 2, _, _, 2, 2, 2, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 2],
		[2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]
	]);

level1.addObjectLayer("objects")
	.bitblt(1, 1, [
		[4, _, _, _, _, _, _, _, 6, _, _, _, _, _, _, _, _, 5],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, 6, _, _, _, _, _, _, _, _, 6, _, _, _, _],
		[6, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 6],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, _, _, _, _, 7, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, 6, _, _, _, _, 6, _, _, _, 6, _, _, _, _],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _],
		[_, _, _, _, _, _, _, _, 3, _, _, _, _, _, _, _, _, _],
		[6, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, _, 6]
	])
	.addText("sign", 0.25, 0.125);
