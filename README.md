# Akyris Steal an Egg

An executor script for the Roblox game **Steal An Egg**
(place `107778070777162`, universe `10563114921`), built on the
[Akyris Hub UI](https://github.com/XxDEMONxX-lab/Akyris-UI) framework.

The menu is called **Akyris Steal an Egg** and ships with the full Akyris feature
set: 64 theme presets, JSON configs, keybind HUD, command palette (`Ctrl+K`) and
the animated splash loader.

It automates the actual game loop: train Speed on your treadmill, run the best
biome your Speed unlocks, carry an egg out of a guarded nest, plant it in your
pen, hatch it into a pet, and wear the best one.

## Load it

Run this in your executor while you are in **Steal An Egg**:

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
| **Dashboard** | Status, Speed, eggs in field, eggs stolen/planted/hatched, money, session goal bar, quick actions, bridge report |
| **Farm** | Auto Farm (steal → carry home → plant → hatch), travel mode, grab mode, egg preference, target biome (Auto or manual), biome radius, Auto Plant/Hatch/Equip Best, Auto Treadmill, Auto Base and Treadmill upgrades |
| **Eggs** | Live radar (egg, biome, rarity, distance) with teleport and steal, egg ESP (billboard + highlight, colour + alpha, style, max distance), guard ESP |
| **Player** | WalkSpeed, JumpPower, Infinite Jump, Noclip, Player ESP, Fullbright, No Fog, Anti-AFK, Rejoin, Server Hop, copy Job ID |
| **Settings** | Themes, accent colour, UI scale, keybind HUD, config save/load/import/export |
| **Changelog** | Release notes for this script |

## How it talks to the game

The game renames its client API between place versions, so the script resolves
every endpoint at runtime instead of hardcoding one build:

1. **`ReplicatedStorage.Shared.Remotes`** — the current namespace table
   (`EggWorld.AskFieldEggCarry`, `EggWorld.AskPlaceEgg`, `EggWorld.AskHatch`,
   `Haul.WearBest`, `Treadmill.AskWearStill`, `Homestead.AskBaseTierRaise`, ...).
2. **Modules** — `Client.EggState` (`ReadOwnedEggs`, `IsReadyToHatch`) and the
   older `Library.Client.EggCmds` (`RequestCarryAreaEgg`, `RequestPlaceEgg`,
   `GetOwnerRuntimeRecords`, ...).
3. **`ReplicatedStorage.Network`** — the legacy remotes
   (`Eggs: RequestAreaEggCarry`, `Backpack: EquipBest`, ...).
4. **ProximityPrompts** — the in-world path the real client takes
   (`workspace.SmartPromptPart`, fired with `fireproximityprompt`).

World data comes from the game itself: eggs from `workspace.AreaEggSlotsClient`,
your pen from `workspace.Plots` (`CenterPoint`, `TreadmillBottom`), nests and
guards from `workspace.__OBJECTS.Areas.GuardAreas`, and your Speed from
`leaderstats.Speed`.

**Dashboard → Copy Bridge Report** prints exactly which endpoint and module
resolved, which is the first thing to check if a game update breaks a feature.

## Tuning

* **Target Biome** — `Auto` picks the highest biome your Speed unlocks; the gate
  table covers Forest (0) through Titan Temple (7B) and Enchanted Forest (50B),
  and any biome the server exposes through attributes overrides it.
* **Egg Preference** — `Closest`, `Rarest` or `Richest`. Rarity and income are
  read from the game's own asset data when it is available.
* **Travel Mode** — `Teleport` crosses biomes instantly; `Walk` is slower but
  looks human if the server pulls you back.
* **Grab Mode** — `Remote` calls the carry endpoint, `Prompt` fires the in-world
  ProximityPrompt. Both are tried before a grab is counted as failed.

## Notes

* Executor only. It needs `game:HttpGet` (or `request`) plus `loadstring`.
* Guard ESP marks the protector standing over each nest; being hit knocks the egg
  out of your hands, so steal from the edge of the nest, not the middle.
* Auto Treadmill stands down while Auto Farm is running, because both want to
  move your character.
* Re-running the script replaces the previous session;
  `getgenv().__AKYRIS_STEAL_AN_EGG` exposes `Start`, `Stop`, `Destroy`, `State`
  and `Bridge` for debugging.

## Files

```
AkyrisStealAnEgg.lua   -- the whole script (UI + game bridge + automation)
```
