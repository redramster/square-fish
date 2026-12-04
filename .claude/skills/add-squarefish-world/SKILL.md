---
name: add-squarefish-world
description: Add the next world of the original Buildbox game to the SquareFish three.js remake - export its data, register it, add any enemy behaviour the engine lacks, verify it in the browser and repack. Use when the user says "build world N", "add world N", "add the next world" or asks for a world by its theme (electricity, blowfish, torpedo, urchins, killer flowers, barrels, shells).
---

# Add a SquareFish world

## Goal

The player finishes world N-1 and continues into world N, and world N plays like
the original 2017 game: same layout, sprites, sounds, music, hazards and rewards.
The owner of the game is the judge, so tell them plainly what you could not check.

Start this work in a fresh session. The engine is data-driven, so a world is mostly
an export plus a short list to update. Reading the whole code base first costs far
more than the world itself. Read only the parts this file points to.

## What exists

- `buildbox/Game_01/SquareFish_223.bbdoc` - the original project. A zip of plist XML
  plus `images/` and `sounds/`. Read-only, as is `MAX/`.
- `tools/export_buildbox.py` - writes one world to `public/worldN/` (`level.json`,
  `sprites/`, `sounds/`). Its docstring explains the file format, and its `Project`
  class is the quickest way to inspect the bbdoc when you need a field it does not
  export yet.
- `src/level.js` - loads a world, builds sprites, collision shapes. `HIDDEN` lists
  editor helper assets that the game must not draw.
- `src/game.js` - the engine. One `Game` plays a list of levels in order.
- `src/main.js` and `tools/pack.mjs` - each holds the list of world folders.
- `.claude/launch.json` - dev server `squarefish`, port 5183.

Scene names in the bbdoc start with `World 01` to `World 14`. Themes, from the
scene names: 04 electricity, 05 blowfish, 06 torpedo, 07 urchins, 08 jellyfish,
09 killer flowers, 10 crab and blowfish, 11 bullets, mines and torpedo, 12 barrels,
13 crab shell, 14 end. Worlds 1 to 3 are built.

## The work

Export the world, for example:

```bash
python3 tools/export_buildbox.py buildbox/Game_01/SquareFish_223.bbdoc "World 04" public/world4
```

The exporter prints every asset with its kind, frame counts, shape and sounds, and
the music it found. That list is how you learn what this world contains without
opening the data. Then add the folder name to the list in `src/main.js` and to the
list in `tools/pack.mjs`. Both are needed: the first for the dev server, the second
for the single-file package.

Compare the printed assets and the objects in `level.json` with what the engine
already does. If everything is covered, the world is done after verification.

The engine already handles:

- sections chosen at random by distance range, laid end to end
- object roles: `enemy` (kills when `solid`), `platform`, `physics`, `decoration`,
  `powerup`, `exit` (ends the world), `character` (spawn point)
- constant velocity (`v`) and spin (`spin`), started when the object nears the screen
- physics objects joined by `joints`, simulated as ropes (the hooks of world 2)
- a joint to a moving or spinning object that is not a physics object: the other
  object rides on it (orbiting bombs of world 1, the sliding poles of world 4)
- a solid physics object with no joint: it falls, rests on solid objects and is
  pushed by moving ones, simulated as a ball (the crabs of world 4)
- power-ups: coins and points, `kPowerupInvincibility`, `kPowerupMagnet`, the pearl
- animated multi-layer sprites, parallax backgrounds, per-asset sounds, world music
- kill planes: hidden `Platform` enemies above and below the screen

A world needs engine work when it uses something outside that list. Signs to look
for: components on an asset that the exporter does not read (the exporter reads
only the collision sound component), a `Movement Type` or `Object Type` it maps to
nothing, objects that fire other objects, objects that change size or state, a new
`Powerup Type`, or a new helper asset that shows as a stray sprite and belongs in
`HIDDEN`. When you find one, read how the bbdoc describes it and reproduce that
behaviour from the data: extend the exporter to emit the fields, then the engine to
use them. Prefer a general rule driven by the exported fields over a special case
for one asset name, because later worlds reuse the same assets (world 11 repeats
mines and torpedoes). The original is the reference, not a guess about what a
torpedo should do. If the data does not settle a behaviour, ask the owner how the
original behaved.

## Limits

- The feel of the game is tuned and approved by the owner: `UNIT = 14`, the gravity
  share `0.08` and the sink cap `0.18` in `src/game.js`. A new world gets its speed
  from its own `maxSpeed` and `timeWarp` through those constants. Do not change the
  constants to make one world feel better. Raise it with the owner instead.
- Do not edit `public/world1` to `public/worldN-1` by hand. They are exporter
  output. If the exporter changes, export the earlier worlds again and check that
  they still play.
- No new downloads or dependencies without asking. The project needs only three
  and vite.
- The owner sends the package to other people. Do not send it for them.

## Verification

Run the `squarefish` dev server and open `http://localhost:5183/?world=N`. Keep the
browser pane visible: a hidden pane throttles animation frames and every timing
you measure is wrong. `window.__squarefish` is the running `Game` in dev mode, for
reading state or moving the fish in a test.

Check what the owner would check: the page loads with no console errors, the first
sections look like the original (sprites in place, no helper sprites showing), each
hazard of this world kills the fish, each new behaviour runs, diamonds and the
pearl score, the exit of world N-1 leads into world N, and Game Over stops the
music and ambience. Then run `npm run pack` and confirm `package/SquareFish.html`
is written. The browser pane cannot open a `file://` page. Headless Chrome with a
screenshot can, if you want proof that the packed file starts.

Report what you verified and what you could not. Sound cannot be heard from here,
and movement timing against the original can only be judged by the owner.
