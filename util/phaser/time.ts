// How long each scene has played, as its last frame and this one have it. (Phaser's own clock goes on while a scene is paused)
const played = new WeakMap<object, { "before": number; "now": number }>();

function playedBy(scene) {
	if (!played.has(scene)) {
		const time = { "before": 0, "now": 0 };

		function tick(_, delta: number) {
			time.before = time.now;
			time.now += delta;
		}

		played.set(scene, time);
		scene.events.on("update", tick);
		scene.events.once("shutdown", function() {
			scene.events.off("update", tick);
			played.delete(scene);
		});
	}

	return played.get(scene);
}

// Once each time that many seconds have gone by, and not as the game starts.
export function everySeconds(scene, seconds: number): boolean {
	const { before, now } = playedBy(scene);
	const times = (time: number) => Math.floor(time / (seconds * 1000));

	return times(now) > times(before);
}
