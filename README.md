# APT — Arknights Placement Tool

**[Open the live app →](https://stagewise-30isah-preview.freebuff.site/)**

APT is a free, static planner for Arknights stages. Pick a stage, place your squad on the map, set facing and deploy order, then share the setup as a link or seed, or save a PNG setup card. No account and no server. Your setups stay in your browser.

## What it does

- **Two views.** Simple (the default) and Technical. Both read and write the same swap data and the same URL hash. Toggle between them and keep the stage, squad, placements, facing, order and notes.
- **Every playable map.** 4,031 stages in 199 groups: main story, events, supplies, annihilation, training, SSS, IS 1–7, RA and side modes. 471 operators and 1,806 enemy types.
- **Suggest.** Places the squad for you: vanguards first, then ground blockers, healers, ranged, and the bait last. It picks a facing that covers enemy routes and shows a short reason for each step.
- **Manual editing.** Tap a portrait, then tap a tile. Drag a placed operator to set facing. Reorder the deploy order. Choose S1, S2 or S3 and add a short note.
- **Sharing.** **Copy link** puts the whole setup in the URL. A seed is a short text string. **Copy for AI** copies a plain-text brief. **Save image** exports a PNG setup card: the squad in deploy order, tile, facing and skill, plus the seed and link.
- **18 themes.** 16 home screen themes from the wiki, plus Lone Trail and Christmas. Day is the default. Both views use the same theme.

## Use it

1. **Pick a stage.** Choose a chapter, then a stage. Or type a code or name in the search box (for example `TR-1`, `4-10` or `SL-7`). Or paste a seed or link in the **Seed** box.
2. **Add operators.** Tap a portrait in the squad bar, then tap a tile. Ground tiles take melee operators; high ground takes ranged operators. Tap **+** to add an operator to the squad.
3. **Set facing.** Drag a placed operator on the map, or use the arrow buttons. The range preview follows the facing.
4. **Edit a placed operator.** Tap it to open its card: facing, skill, note, earlier/later order, **Move** and **Retreat**. Delete or Backspace also retreats the selected operator.
5. **Change deploy order.** Drag portraits in the squad bar, or use ◀ ▶ in the card. Portraits show deploy order numbers.
6. **Use the tools.** **Suggest** places the squad. **Routes** and **Enemy reach** switch map overlays. **Save image** exports the setup card. **Copy link** shares it. The **⋯** menu holds Waves, Stage intel, One-operator plan, Copy for AI, Load seed, Suggest an edit, Clear map and Clear squad. The **?** button gives short help.

## Seeds and links

A seed starts with `SW1-` and holds base64url JSON:

```
{"v":2,"s":stageId,"p":[[opId,r,c,facing,skill,note?],…],"q":[squad ids]}
```

Facing is `0` right, `1` down, `2` left, `3` up. **Load seed** accepts a seed or a full link and opens it in edit mode. A shared link opens in view mode with step buttons and **Edit a copy**.

Setups are saved per stage in this browser (`localStorage` keys `stagewise.manual.v2` and `stagewise.squad.v1`; older `stagewise.manual.v1` setups are read once). The theme is saved in `stagewise.theme.v1`.

## Run it locally

You need Node.js 20 or newer. There are no packages to install.

```bash
npm start          # serves http://localhost:5173
npm run check      # validates the data and runs the planner on every stage
npm run build      # fetch missing raw files and rebuild data/
npm run refresh    # ignore the cache and fetch everything again
```

`npm start` runs `scripts/serve.mjs`, a small static file server. Open `http://localhost:5173` in a browser.

## Stage data

`data/` holds about 97 MB of trimmed game data. The site makes no network calls after the page loads.

- **Base data:** [Kengxxiao/ArknightsGameData](https://github.com/Kengxxiao/ArknightsGameData) (Chinese game tables and level files). Chinese ids are the keys everywhere.
- **English names:** [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata) (global client tables). English names are used when present; Chinese names stay as the alternate and are the fallback for newer content.

Run `node scripts/build-data.mjs` to rebuild `data/`. A GitHub Actions workflow (`.github/workflows/update-data.yml`) runs it every Monday at 05:00 UTC and commits new data to the repository. A deployed copy needs a new deploy after that.

## Scores and limits

- Scores are **relative**: 100 means the best tile for that operator or role on this map. They are not a win chance and do not compare across stages.
- **Ground blocker** means a ground operator with block. Not every ground operator blocks.
- The planner does not simulate blocking, damage, healing or leaks. Route lines and enemy reach are close guides, not the game engine.
- Skill stats use the highest skill level at Elite 2 max level. Summons, talents, SP timing, targeting and RNG are not modelled.
- IS relics, RA building and weather, SSS equipment, auto-chess rules and co-op partner actions are not modelled.
- Newer content with no global English name stays in Chinese or shows a file label.

## Notes and edits

Click **Suggest an edit** to write a stage tip, an operator note or a data fix. **Copy note** and **Download .md** prepare the note. **Open GitHub issue** appears when `repoUrl` is set in `site-config.js`; it opens a filled-in GitHub issue form and sends nothing until you submit it there.

Community notes live in `community/curation.json`. Edit it in a fork and open a pull request. The file holds `operators` (keyed by `char_…` ids) and `stages` (keyed by stage ids such as `main_04-10`).

## Host it

The site is static. Serve the repository root with GitHub Pages, Cloudflare Pages, Netlify or any static host. Set `window.SITE_CONFIG.repoUrl` in `site-config.js` to your repository URL to turn on the GitHub issue button. Do not publish `.cache/`; it holds the raw multi-hundred-megabyte downloads.
