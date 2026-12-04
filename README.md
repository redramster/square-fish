# SquareFish

A web version of SquareFish, a mobile game from 2017. The original was built in
Buildbox. This version runs in the browser with [three.js](https://threejs.org).

You are a square fish. Swim through each world, eat the diamonds, take the pearl
from the crab and stay away from everything else.

## Play

Play it in the browser: https://redramster.github.io/square-fish/

To run it on your own computer:

```bash
npm install
npm run dev
```

Open the address that Vite prints.

- **Touch or mouse:** tap above the fish to swim up, below it to dive. Each tap is
  a push that fades, then the fish holds its height. Hold to keep going.
  While holding, drag right to speed up or left to slow down.
- **Keyboard:** up and down arrows (or W and S) to swim, right and left arrows
  (or D and A) to speed up and slow down.

Finish a world to continue to the next one. To start in a given world, add
`?world=N` to the address, for example `?world=3`.

## Worlds

| World | Theme |
|---|---|
| 1 | Mines |
| 2 | Hooks |
| 3 | Jellyfish |
| 4 | Electricity |

The original game has 13 worlds and an ending. The others are not built yet.

## How it works

The game is driven by data from the original project. The levels, sprites, sounds
and music come from the Buildbox file. The fish is a 3D model converted from the
original 3ds Max file.

| Path | What it holds |
|---|---|
| `src/game.js` | The engine: movement, collisions, scoring, world order |
| `src/level.js` | Loads one world, builds its sprites and collision shapes |
| `src/models.js` | Loads and poses the 3D fish |
| `public/worldN/` | One exported world: `level.json`, sprites and sounds |
| `public/models/` | The converted fish models |
| `tools/export_buildbox.py` | Exports one world from the Buildbox project |
| `tools/convert_max.py` | Converts a 3ds Max file to glTF with Blender |
| `tools/pack.mjs` | Packs the game into one HTML file |

## One-file package

```bash
npm run pack
```

This writes `package/SquareFish.html`. The file holds the whole game and runs by
double-click, with no server.

## Add a world

The original Buildbox project and the 3ds Max files are not in this repository,
so the export and conversion tools cannot run from a clone alone. With the
Buildbox project in `buildbox/`, a world is exported like this:

```bash
python3 tools/export_buildbox.py buildbox/Game_01/SquareFish_223.bbdoc "World 05" public/world5
```

Then add the folder name to the world lists in `src/main.js` and `tools/pack.mjs`.
`.claude/skills/add-squarefish-world/SKILL.md` describes the full work, for a
person or for Claude Code.

## Credits

SquareFish was created by Eyal Katz and Ram Almog.

## Third-party code

`tools/vendor/io_scene_max` is a Blender add-on that reads 3ds Max files. Its
licence is GPL-3.0-or-later. It is used only by the conversion tool and is not
part of the game.
