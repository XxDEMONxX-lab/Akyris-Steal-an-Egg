# Akyris Steal an Egg

A Roblox executor script for **Steal an Egg** style games, built on the
[Akyris Hub UI](https://github.com/XxDEMONxX-lab/Akyris-UI) framework.

The menu is called **Akyris Steal an Egg** and ships with the full Akyris feature
set: 64 theme presets, JSON configs, keybind HUD, command palette (`Ctrl+K`) and
the animated splash loader.

## Load it

Run this in your executor while the game is open:

```lua
loadstring(game:HttpGet("https://raw.githubusercontent.com/XxDEMONxX-lab/Akyris-Steal-an-Egg/main/AkyrisStealAnEgg.lua"))()
```

The script pulls `AkyrisUI.min.lua` from the Akyris-UI repository at runtime, so
the UI library always stays current. `RightShift` toggles the window.

Library source: [github.com/XxDEMONxX-lab/Akyris-UI](https://github.com/XxDEMONxX-lab/Akyris-UI).
The loader tries, in order:

1. `raw.githubusercontent.com/XxDEMONxX-lab/Akyris-UI/main/AkyrisUI.min.lua`
2. `cdn.jsdelivr.net/gh/XxDEMONxX-lab/Akyris-UI@main/AkyrisUI.min.lua`
3. the readable build `AkyrisUI.lua` from either host

If every mirror fails the script raises an error naming the repository instead of
opening a half-built window.

## Features

| Tab | What it does |
| --- | --- |
| **Dashboard** | Live status, eggs in world, eggs stolen, runtime, session goal progress and quick actions |
| **Steal** | Auto Steal loop (grab → carry → deposit), travel mode (walk/teleport), range and delay, Auto Hatch, Auto Sell, Auto Claim |
| **Eggs** | Egg radar with live target list and teleport, detection filters, egg ESP (billboard + highlight, colour, style, max distance) |
| **Player** | WalkSpeed, JumpPower, Infinite Jump, Noclip, Anti-AFK, player ESP, Fullbright, No Fog, Rejoin, Server Hop, copy Job ID |
| **Settings** | Themes, accent colour, UI scale, keybind HUD, config save/load/import/export |
| **Changelog** | Release notes for this script |

## How detection works

The script never hardcodes a game build. It matches names in the workspace:

* **Eggs** — any `Model` or `BasePart` whose name contains the egg filter
  (default `egg`). Nested matches are collapsed into one target.
* **Deposit / hatch / sell / claim points** — any `ProximityPrompt` (or its
  parent) matching the matching filter.
* **Grab action** — the prompt or `ClickDetector` inside the egg, falling back to
  the nearest prompt.

If the game uses different labels, open **Eggs → Detection Filters** and change
the comma separated keywords. For example, if eggs are named `PetCapsule`, set
the egg filter to `petcapsule`.

## Notes

* Executor only. It needs `game:HttpGet` (or `request`) plus `loadstring`.
* Teleport travel is fast but server anti-cheat can pull you back; `Walk` is the
  safe default.
* The steal loop counts a steal once the carried egg leaves your character after
  a deposit prompt fires.
* Re-running the script stops the previous session and replaces the window.

## Files

```
AkyrisStealAnEgg.lua   -- the whole script (UI + automation)
```
