import config from "@brianjenkins94/util/eslint";

export default [
	...config,
	{
		"ignores": ["docs/**"]
	},
	{
		// (a game talks to its player with `alert`: it's the simplest thing that does)
		"files": ["games/**/*.ts"],
		"rules": {
			"no-alert": "off"
		}
	}
];
