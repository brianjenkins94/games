# games

Browser games, developed in the editor.

There are none here yet. `main` was cut to its shared files, and games come back one at a time (D-1), Dozer first
(F-2). What was here is the tag `pre-cut`.

## Exceptions

Where games departs from [CLAUDE.md](CLAUDE.md), and why.

- **`typescript` is `^6`, not `latest`:** typescript-eslint takes nothing from 6.1 up, and `latest` is 7.

## Running it

Install with the week's cooldown (CLAUDE.md, *Setup*). `npm run lint` checks the code, and `npx backlog check` the
records.

`pre-cut` is read beside this repository, as `../games-reference`:

```sh
git worktree add --detach ../games-reference pre-cut
```

## Where things are

- `.backlog/`: what's been decided. Features (`F-*`) say what each part is for and own its files, or are ideas with no
  code yet; decisions (`D-*`) say why.
- [CLAUDE.md](CLAUDE.md): how the author works and writes, lib's copy.
