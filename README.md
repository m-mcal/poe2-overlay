# PoE2 Overlay (Mark's build)

Personal Path of Exile 2 overlay. It starts from
[Exile Compass](https://github.com/juddisjudd/exilecompass) (AGPL-3.0) and adds
features ported from [Qutm](https://github.com/Vyary/qutm) (Apache-2.0).

## What's in it

Everything in Exile Compass (campaign checklist with Client.txt auto-progress,
permanent rewards tracker, stash regex, crafting guides, PoB / BuildPlanner
build view), except its run timer and community add-ons, plus:

- **Zone layouts (PoE2).** A small widget that shows where the exit, boss,
  waypoint and points of interest usually are in the campaign zone you just
  entered. Toggle with `Ctrl+Shift+D`. Data and icons from Qutm.

- **Price check (PoE2).** Hover an item in game and press `Alt+D`. The
  overlay sends one Ctrl+C to the game, then shows poe.ninja's price for
  currency and uniques, or the 10 cheapest matching listings from the official
  trade site for everything else. Untick mods or edit minimums and press
  Search to widen it, or open the search on the trade site. League is picked
  in the widget. Item parsing and query building from Qutm.

- **Exchange theme (default).** Look modelled on Exiled Exchange 2: slate
  panels, Fontin small caps, striped lists. The old look is still under
  Settings > theme ("Compass"). Fontin fonts as bundled by Exiled Exchange 2.

- **Guide tab (PoE2).** The Plant Oracle levelling guide, rendered from
  `guides/builds/plant-oracle.md`. The app fetches that file from GitHub each
  time the tab opens, so updating the guide is just a push (no release).
  To refresh it from the Claude Doc: read the doc tab node, save its `xml`
  to a file, then `python3 -I tools/doc-xml-to-md.py doc.xml > guides/builds/plant-oracle.md`.

## Getting the installer

Every push to `main` runs **Actions > Build Windows installer**. Open the
latest run and download the `PoE2Overlay-<sha>` artifact from its Summary page.
It's a zip with the setup `.exe` inside.

The installer is unsigned, so Windows SmartScreen will warn the first time
("More info" > "Run anyway").

It installs as a separate app from Exile Compass, with its own settings.

## Keeping up with upstream

`upstream` remote = juddisjudd/exilecompass. Merge its `main` to pick up guide
and data fixes.

## Licences

AGPL-3.0 (see `LICENSE`), inherited from Exile Compass. Qutm-derived parts are
Apache-2.0, see `LICENSES/qutm-Apache-2.0.txt`. Original Exile Compass readme:
`README.exilecompass.md`.
