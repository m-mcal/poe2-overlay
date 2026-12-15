# PoE2 Overlay (Mark's build)

Personal Path of Exile 2 overlay. It starts from
[Exile Compass](https://github.com/juddisjudd/exilecompass) (AGPL-3.0) and adds
features ported from [Qutm](https://github.com/Vyary/qutm) (Apache-2.0).

## What's in it

Everything in Exile Compass (campaign checklist with Client.txt auto-progress,
permanent rewards tracker, stash regex, crafting guides, PoB / BuildPlanner
build view, run timer), plus:

- **Zone layouts (PoE2).** A small widget that shows where the exit, boss,
  waypoint and points of interest usually are in the campaign zone you just
  entered. Toggle with `Ctrl+Shift+D`. Data and icons from Qutm.

Planned: Qutm's hover price check.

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
