# games

Browser games, developed in the editor, each a package in `games/`.

They're on the way to an engine that runs something like Warcraft 2 or StarCraft, and to tools that let anyone make a game
of their own on it without programming, as StarCraft's Use Map Settings maps were, and not only strategy games (F-36).

`main` was cut to its shared files, and games come back one at a time (D-1). Dozer is the first (F-2). What was here is
the tag `pre-cut`.

## Exceptions

Where games departs from [CLAUDE.md](CLAUDE.md), and why.

- **`typescript` is `^6`, not `latest`:** typescript-eslint takes nothing from 6.1 up, and `latest` is 7.

## Running it

Install once, here, with the week's cooldown (CLAUDE.md, *Setup*). Then, in a game's folder, in the editor's terminal or a
machine's:

```sh
npm run dev
npm run build
npm test
npx playwright test
```

The last plays the game in a browser, as `npm test` does too where a game has a spec (F-5). In the editor its pages are
preview windows.

What's in war2's `assets/` stands in for Warcraft 2's own pictures and maps, which are at the same paths in the assets
repository, and what's published loads those (F-19). `npm run assets` in `games/war2` copies them to this machine for its
dev server, and `?map=field` plays the map that's drawn here.

In war2, tilde shows the pathing grid and each unit's box (F-32).

war2's set scenes are played to watch at `scenes.html`, from a quarter to 8 times the speed (F-28).

A push to `main` that passes CI publishes each at `https://brianjenkins94.github.io/games/<name>/`. The editor takes the
cards from there: `?extension=https://brianjenkins94.github.io/games/cards` (F-7).

`npm run lint` checks the code, and `npx backlog check` the records.

`pre-cut` is read beside this repository, as `../games-reference`:

```sh
git worktree add --detach ../games-reference pre-cut
```

## Where things are

- `games/`: the games, each a feature in `.backlog/features/`.
- `packages/`: what games are made with. `cards/` shows a game's rules in a tab beside the editor's Margin (F-7).
- `util/`: what games share, imported by a relative path (F-6), with a match between players in `match/` (F-3).
- `.backlog/`: what's been decided. Features (`F-*`) say what each part is for and own its files, or are ideas with no
  code yet; decisions (`D-*`) say why.
- [CLAUDE.md](CLAUDE.md): how the author works and writes, lib's copy.
