# games

Browser games on a deterministic sim, played across machines over WebRTC, developed in the editor and deployed to
Pages. Each game is a host-authoritative referee and its clients, linked by the editor's hub and watched through its
observability, and tested in a real browser.

## Exceptions

Where games departs from [CLAUDE.md](CLAUDE.md), and why. Each is what the code does today, until it's converted.

- **Node runs the TypeScript, not tsx:** type stripping, so imports name `.ts` files. `tsconfig.json` is the shared
  one, without `allowImportingTsExtensions`, so tsc reports each of those imports until it drops the extension.
- **Tests are separate `node:test` files, with coverage thresholds,** not inline under `isEntry`.
- **Doc comments, and no logger spans or util/fs.**
- **Some dependencies are pinned:** war2's `phaser` (4.2.1), and `^` ranges where the rest float.
- **No `.backlog/` or `.silo/` yet:** what's known is in `games/war2/MIGRATION.md` and `games/netsim/GAPS.md`, to move
  into records.

## Running it

Install with the week's cooldown (CLAUDE.md, *Setup*), then serve a game from its folder:

```sh
npm run dev
```

netsim serves on 5180, war2 on 5181. `npm run build` at the top writes every game to `docs/<name>/`, which `cd`
deploys to brianjenkins94.github.io/games/<name>/ after CI passes on main.

## Where things are

- `games/netsim/`: a minimal war2-shaped sim and network harness, which proves the editor's stack covers what war2
  needs before war2 relies on it.
- `games/war2/`: a real-time strategy game on bitecs, moved here onto netsim's skeleton. `legacy/` is the old sim,
  kept verbatim as the oracle's reference.
- `packages/game-test/`: what every game tests itself with in a real browser: a harness that builds and serves the
  game as it ships, and the zero-knowledge line.
- [CLAUDE.md](CLAUDE.md): how the author works and writes, lib's copy.
