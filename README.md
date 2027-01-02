# APT — Arknights Placement Tool (Beta)

> **Coded with AI.** I'll at least tell you instead of hiding it like some corpos (this is a solo project). Check the code before you trust it. This app, its docs and its game data were built with AI coding agents. Check the code, the data and every plan before you rely on them. Scores are guides, not guarantees.

![Arknights Placement Tool banner](docs/banner.png)

**[Open the live app →](https://chaoscodify.github.io/arknights-placement-tool/)** · [Source on GitHub](https://github.com/ChaosCodify/arknights-placement-tool) · Free · No account · Works on phone and desktop


APT is in Beta. Pick a stage. Let APT place your squad for you (Suggest is very experimental), or place it yourself. Then share the setup as a link or seed, or save a setup card as a picture.

![APT simple view: stage 1-7 with a suggested squad and an operator card open](docs/simple-view-2026-12-31-1428.png)

## What it does

- **Every playable map.** 4,031 stages across the main story, events, supplies, annihilation, IS 1–7, RA, SSS and side modes. 471 operators and 1,806 enemies.
- **Suggest (Beta, very experimental).** One click places the squad: vanguards first, then ground blockers, healers, ranged, and the bait last. It picks a facing and gives a short reason for each step. It is a rough guide, so check every tile and facing before you use it.
- **Manual control.** Tap a portrait, then a tile. Drag to set facing. Pick S1, S2 or S3. Add a note. Reorder the deploy order. Retreat or move anyone. Stages that give roadblocks show them in the squad bar as **Roadblock ×N**: tap it, then tap a ground tile. A roadblock uses one deploy slot and has no facing or skill.
- **Share it.** **Copy link** puts the whole setup in the URL. A **seed** is one short line of text. **Copy for AI** copies a plain-text brief. The technical view also shows a **Text map** card: a plain-text ASCII map of the stage with deploy numbers on each tile, and a **Copy map** button for one-click copy to post anywhere.
- **Setup card.** **Save image** makes a clean picture: the squad in deploy order with tile, facing and skill, plus the seed and link.
- **Two views, 18 themes.** Simple view for play. Technical view for scores, waves, stage intel and the one-operator plan. Both use the same theme, from the 16 home screen themes plus Lone Trail and Christmas.

## What's new

Big changes you can see in the app. Small fixes and tweaks are left out.

**2027-01-01**

- **Roadblocks.** Stages that give roadblocks now show a **Roadblock ×N** button in the squad bar. Tap it, then tap a ground tile. A roadblock uses one deploy slot and has no facing or skill.
- **Tile names.** Tiles now use a row letter then a column number, like `D3`. Row A is the bottom row. This matches PRTS.Map.
- **Beta.** The app is marked Beta, and **Suggest** now shows a warning that it is very experimental.

**2026-12-31**

- **Text map.** The technical view has a **Text map** card: a plain-text map of the stage with deploy numbers, plus **Copy map**.
- **Optional tip link.** The footer has a small **Optional tip** link. It is a thank-you only and not needed to use the tool.
- **Lone Trail theme.** The Lone Trail theme has a new look that matches the event art.
- **New app icon and link preview.** New APT icon files, and a banner image when the link is shared.

## How to use

1. **Pick a stage.** Choose a chapter, then a stage. Or type a code or name in the search box, like `TR-1`, `4-10` or `SL-7`. Or paste a seed in the **Seed** box.
2. **Press Suggest (Beta, very experimental).** APT places the squad and sets the deploy order. Check every tile and facing. Tap **+ Add operator** to pick your own team.
3. **Move and turn.** Tap a placed operator, then drag it to a new tile or drag its arrow to set facing. Tap it to open the card: facing, skill, note, earlier/later order, **Move** and **Retreat**.
4. **Change the order.** Drag portraits in the squad bar. Number 1 goes down first; the last number is the bait.
5. **Share it.** Press **Copy link**, or copy the seed from the **⋯** menu. Paste either one into the Seed box to load it again.
6. **Save it.** Press **Save image** to get the setup card.

![Technical view: map with numbered markers, roster and routes](docs/technical-view-2026-12-31-1428.png)

## Themes

Pick a theme from the **Theme** button. Day is the default. The picker has all 16 home screen themes from the wiki, plus Lone Trail and Christmas. Both views keep the same choice.

![Simple view in the Lone Trail theme](docs/lone-trail-2026-12-31-1428.png)

## Seeds and links

A seed starts with `SW1-` and holds small base64url JSON:

```
{"v":2,"s":stageId,"p":[[opId,r,c,facing,skill,note?],…],"q":[squad ids]}
```

Facing is `0` right, `1` down, `2` left, `3` up. **Load seed** takes a seed or a full link and opens it in edit mode. A shared link opens read-only with step buttons and **Edit a copy**.

Setups are saved per stage in your browser. Nothing is sent to a server.

## Set it up yourself

**Run it locally.** You need Node.js 20 or newer. There are no packages to install.

```bash
git clone https://github.com/ChaosCodify/arknights-placement-tool.git
cd arknights-placement-tool
npm start          # open http://localhost:5173
```

**Host it.** The live app runs on GitHub Pages from the `main` branch root. To host your own copy, fork the repo, turn on Pages (Settings → Pages → Deploy from a branch → `main` → `/ (root)`), and keep the `.nojekyll` file. Other static hosts work too: Cloudflare Pages, Netlify and so on. Do not publish `.cache/`; it holds the raw multi-hundred-megabyte downloads. In `site-config.js`, set `repoUrl` to your repository URL to turn on the GitHub issue button.

**Change the data.** `data/` is about 97 MB of trimmed game data. Rebuild it from the two public sources with:

```bash
npm run build      # fetch missing raw files and rebuild data/
npm run refresh    # ignore the cache and fetch everything again
npm run check      # validate the data and run the planner on every stage
```

A GitHub Actions workflow rebuilds the data every Monday at 05:00 UTC and commits it to the repository. A GitHub Pages copy picks up the new commit after the next Pages build.

- Base data: [Kengxxiao/ArknightsGameData](https://github.com/Kengxxiao/ArknightsGameData)
- English names: [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata)

**Add a note.** Click **Suggest an edit** to write a stage tip, operator note or data fix. Community notes live in `community/curation.json`. Edit it in a fork and open a pull request.

## Good to know

- Tiles are named by row letter then column number, for example `D3` (row D, column 3). Row A is the bottom row and column 1 is the left column. This is the same naming that PRTS.Map uses.
- Scores are relative to the stage: 100 means the best tile for that operator or role on that map. They are not a win chance.
- The planner does not simulate combat. Route lines and enemy reach are close guides. Talents, SP timing, summons and mode rules are not modelled.
- Newer content with no English name yet stays in Chinese or shows a file label.

## Docs files

Screenshots in `docs/` carry the date and minute they were taken, for example `simple-view-2026-12-31-1411.png`. That way old shots stay and new ones do not overwrite them. Saved images, setup cards and edit notes from the app use the same pattern: `date-HHMM`, for example `arknights-placement-tool-main_01-07-2026-12-31-1450.png`. `docs/banner.png` is the 1200×630 link preview image used by the Open Graph and Twitter tags. To show the same image on GitHub, upload `docs/banner.png` in the repository settings under Social preview.

The icon is `icon.svg`, with PNG copies `icon-192.png`, `icon-512.png` and `apple-touch-icon.png`, plus `favicon.ico` and `site.webmanifest`. Both views link to them.

**Tip link (optional).** `site-config.js` has a `tipUrl` setting. Set it to a full `https://` link and both views show a small "Optional tip" link at the bottom, next to `(tip jar: thanks only. Not needed to keep the tool up.)`. Leave it empty to hide the link. The tool is free and needs no money to run; the link is only a thank-you.

## License

APT's code and docs are licensed under the **GNU Affero General Public License v3.0**. See [LICENSE](LICENSE). You can use, change and host it. If you host a changed version, you must publish its source under the same license.

The game data in `data/` is trimmed from the two public repositories listed above. The game, its names and its data belong to Hypergryph and the original authors. The license covers this project's own code and docs, not that game content.
