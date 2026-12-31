import { being, Tilemap } from "../../../util/phaser/Tilemap";

const _ = undefined;

export const level1 = new Tilemap(13, 9, 64, 64);

level1.addTileset("wall", new URL("../assets/sprites/wall.svg", import.meta.url).toString());
level1.addTileset("boulder", new URL("../assets/sprites/boulder.svg", import.meta.url).toString(), [being("pushable")]);
level1.addTileset("floor", new URL("../assets/sprites/floor.svg", import.meta.url).toString());
level1.addTileset("target", new URL("../assets/sprites/target.svg", import.meta.url).toString());
level1.addTileset("player", new URL("../assets/sprites/player.svg", import.meta.url).toString());
level1.addTileset("crate", new URL("../assets/sprites/crate.svg", import.meta.url).toString(), [being("pushable")]);

level1.addLayer("background")
	.fill(1);

level1.addLayer("floor")
	.bitblt(3, 2, [
		[3, 3, _, 3, 3, 3, 3],
		[3, 3, 3, _, 3, 3, _],
		[3, 3, _, 3, 3, 3, 3],
		[_, 3, 3, 3, 3, 3, 3],
		[3, 3, 3, 3, 3, 3, _]
	]);

level1.addObjectLayer("objects")
	.bitblt(3, 2, [
		[_, 4, _, _, _, _, _],
		[_, _, _, _, _, 2, _],
		[_, _, _, _, _, _, _],
		[_, _, 6, _, 2, 2, 4],
		[4, _, _, _, 5, _, _]
	]);
