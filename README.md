# Arknights Placement Tool

**APT — Arknights Placement Tool.** A minimal Arknights strat sharer. Pick a stage, place your squad on the map, drag each operator to set facing, reorder deployment, and share the setup with a link. The default screen uses the same layout as the technical view, with less on it: a left panel with two small stage bars (chapter, then stage), a stage search box and a **Seed** box, the map with the squad bar under it. **Suggest** places the squad for you using the same placement logic. A **Technical View** button opens the full wiki view with scores, reasons, waves, intel and every tool; the Technical view has a **Simple view** button back. Both views read and write the same swap/setup data and the same URL hash, so toggling keeps the stage, squad, placements, facing, order and notes.

Arknights Placement Tool is a standalone static site. It has no backend, no account system and no build-time dependencies. The trimmed game data lives in `data/` (about 97 MB), so the site works offline after one build and makes no network calls after the page loads.

## Update the stage data

`node scripts/build-data.mjs` downloads the newest game data from the two public GitHub repos and rewrites `data/`. A GitHub Actions workflow, `.github/workflows/update-data.yml`, runs that build every Monday at 05:00 UTC (and on manual dispatch). It runs the checks, writes the new `data/` back to the repository, and lists new stages in the run summary. A deployed copy (for example on Freebuff Sites) still needs a deploy after the workflow commits new data.

## Run it

You need Node.js 20 or newer. There are no packages to install.

```bash
node scripts/build-data.mjs   # optional: data/ is already built; this rebuilds it
npm start                     # serves http://localhost:5173
```

`npm start` runs `scripts/serve.mjs`, a zero-dependency static file server. Open `http://localhost:5173` in a browser. To refresh game data later, run `node scripts/build-data.mjs --refresh` (or `npm run refresh`).

The full build fetches about 4,150 level files plus the CN and global game tables (roughly 780 MB raw) and trims them to about 97 MB. A first build takes a few minutes on a normal connection. After that, cached files in `.cache/raw/` make a rebuild take a few seconds. Raw downloads are ignored by Git.

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Fetch missing raw files and trim them into `data/`. Cached raw files are reused. |
| `npm run refresh` | Ignore the raw cache and fetch everything again. |
| `npm run check` | Validate the data and run the planner on every bundled stage. Prints full sample plans for 0-1, 1-7, 4-10, CW-1, ISW-NO, RA-NO, RA 2 and LT-1. |

## What is in this build

- **4,031 stages in 199 groups.** Every level file that has a map, at least one spawn and at least one known enemy is listed once. Difficulty variants that share one level file (normal, challenge, hard flags) are merged under the preferred entry.
- **471 playable operators** with class, sub class, tags, E0/E1/E2 stats, attack range shapes, skills, skill ranges, direct skill stat changes and an AFK signal.
- **1,806 enemy types** used by those stages, with HP, ATK, DEF, RES, speed, interval, reach, ability tags and a threat weight.
- **Stage tiles, routes and waves**: ground/high-ground/non-deployable tiles, spawns, goals, holes, healing tiles, teleports, passability, enemy routes with waits, and every spawn event.

### Stage groups and order

The picker follows **access order**: main story first, then events by original release date, then the permanent modes, then special modes.

| Category | Groups | Stages | What is included |
| --- | ---: | ---: | --- |
| Main story | 18 | 495 | Chapters 0–17, with S (side), H (hard), TR (training) and other stages that share a chapter. Chapters 15–17 use the mainline activity zones from the CN table. |
| Events & side stories | 102 | 1,625 | Side stories, vignettes, interludes and minigames with normal combat maps. Sorted by CN start month. When a rerun reuses the original stage IDs, the stages stay in the original event group. |
| Supplies & chips | 9 | 35 | CE, LS, CA, SK, AP and PR-A/B/C/D. |
| Annihilation | 1 | 37 | The rotating and permanent Annihilation maps. |
| Training | 1 | 8 | Guide and mechanism practice maps. |
| Stationary Security Service (SSS) | 41 | 239 | Towers and their training maps. |
| Integrated Strategies (IS) | 7 | 670 | IS 1–7 by theme start time. IS 1 comes from the `act12d6` folder; IS 2–7 come from `roguelike_topic_table`. Variant maps (for example `_r1`, `_dlc1`) are separate entries. |
| Reclamation Algorithm (RA) | 3 | 274 | RA: Fire Within the Sand (45 stages), RA 1: Tales Within the Sand (97), RA 2: Relaunch Anchor (132). |
| Special modes & archive | 17 | 648 | 卫戍协议 (auto chess), 促融共竞 (co-op), April Fools maps, Crisis Contract, Memory archive, Rune trials and other side modes. |

Notes on names and gaps:

- **Global English names are primary when the global data has one; Chinese stays as the alternate.** Stage pages show the Chinese title under the English title, and the group chip shows both names. The group list uses the primary name, and search also matches the Chinese name of a group. A missing global name gets a `中文` tag for stages and operators, or stays as the Chinese name.
- **Global coverage in this build:** 2,934 of 4,031 stage names, 178 of 199 group names, 450 of 471 operators, 986 of 1,031 skills, and 1,665 of 1,806 enemies. A missing English name never blocks the build.
- **Still Chinese or file labels:** main story chapter titles 15–17 and 10 CN event groups from 2026-04 onward (plus their matching special-mode groups); SSS tower 21 and the extra groups `tower_n_01`–`tower_n_04`; RA 0 stage names (the global sandbox table still ships Chinese); RA 2 stage names (not in the global table yet, so labels such as `RA 2 · 02 01` are used); IS 1 and newer IS 7 maps with no global entry; and stage names in special modes (co-op, auto chess, Memory archive, Rune trials) which are file labels even though their group names use the global activity name.
- IS theme titles are official English names. IS 2–6 stage names are global; IS 5 has 1 of 169 without one and IS 7 has 68 of 113. RA 1 has all 97 global stage names. Event and group names follow the global release, so some newer CN events and all future ones fall back to Chinese.
- 122 maps are skipped because they have no enemy spawn or only unknown enemy keys. These are mostly story-only, base-building or minigame maps. One file could not be read.
- Some maps have no legal tile for the starter roster (for example high-ground-only puzzle maps, co-op start maps and some RA 2 grids). The planner shows a warning that explains which role has no tile; it does not invent a placement.

### Data sources and keys

1. **Base: [Kengxxiao/ArknightsGameData](https://github.com/Kengxxiao/ArknightsGameData)** (`zh_CN/gamedata`) — `stage_table.json`, `zone_table.json`, `activity_table.json`, `roguelike_topic_table.json`, `sandbox_table.json`, `sandbox_perm_table.json`, `climb_tower_table.json`, `character_table.json`, `skill_table.json`, `range_table.json`, `levels/enemydata/enemy_database.json`, and every level file under `levels/obt/` and `levels/activities/` that the GitHub tree lists. Chinese ids are the keys everywhere (`char_1046_sbell2`, `main_04-10`, `enemy_1011_wizard_2`).
2. **Global English names: [ArknightsAssets/ArknightsGamedata](https://github.com/ArknightsAssets/ArknightsGamedata)** (`en/gamedata`) — optional overlay from the current global client, replacing the archived Dimbreath/ArknightsData snapshot used in the first version. The build reads `excel/stage_table.json`, `character_table.json`, `skill_table.json`, `activity_table.json`, `zone_table.json`, `roguelike_topic_table.json`, `sandbox_table.json`, `sandbox_perm_table.json`, `climb_tower_table.json` and `levels/enemydata/enemy_database.json`. Global names are used when present; Chinese names stay as the alternate and are the fallback for newer or untranslated content. A missing English file or name never blocks the build.
3. **Tile positions:** not needed. Kengxxiao's `mapData` already has `heightType`, `buildableType`, `passableMask`, `tileKey`, and the row/column indices used for routes. MaaResource / arkntools were not required.

Older event files use number enums for buildable and passable tiles and the number `0` for spawn actions; newer files use strings such as `MELEE` and `SPAWN`. The build reads both forms.

## Use it

1. **Pick a stage** in the left panel: choose a chapter, then a stage. Or type a code or name in the search box (for example `TR-1`, `4-10` or `SL-7`); the chapter bar follows the match. Or paste a seed or share link in the **Seed** box; it loads the stage, squad, placements, order, facing, skills and notes.
2. **Tap a portrait** in the squad bar, then **tap a tile**. Ground tiles take melee operators; high ground takes ranged operators. Tap **+** to add an operator to the squad.
3. **Drag the placed operator** on the map to set facing (up, down, left or right). The range preview follows the facing. The facing arrow buttons also work.
4. **Tap a placed operator** to open its small card: facing, **S1/S2/S3** skill, a short **note**, earlier/later order (◀ ▶), **Move** (tap a new tile) and **Retreat**. Retreat takes the operator off the map and back to the bench. Delete/Backspace also retreats the selected operator.
5. **Drag portraits** in the squad bar (or use ◀ ▶ in the card) to change the full deploy order. Portraits show deploy order numbers.
6. **Suggest** auto-places the squad in the planner's full deploy order (vanguards first, ground blockers, healers, ranged, bait last) and picks a facing that covers enemy routes.
7. **Routes** (on by default) and **Enemy reach** (off by default) are the two map toggles. **Save image** exports a PNG.
8. **Copy link** stores stage, squad, positions, facing, order and notes in the URL. A shared link opens in **view mode** with previous/next step buttons and **Edit a copy**.
9. The **⋯** menu holds Waves, Stage intel, One-operator plan, Copy for AI, Load seed, Suggest an edit, Clear map and Clear squad. The **?** button gives short help.
10. **Two views.** The **Technical View** button in the top bar opens `technical.html` (full details and tools). **Simple view** in its top bar returns to `index.html`. Each button keeps the current link data, including `view=1` in view mode, so a shared link can be toggled between both views. Copying a link from either view adds `view=1`, and the other view opens it read-only with the step bar and Edit a copy. The Technical view uses the same placement system as the simple view in Manual mode: name chips on the map, drag a chip to face it, tap a portrait then a tile to place, drag placed portraits to reorder, and the same editor card (facing, skill, note, earlier/later, Move, Retreat). It also has the **Suggest** button, the **+** operator picker and the **Archetypes might go here** pins. Roster and One operator modes keep their own panels.
11. **Themes.** The **Theme** button in the simple top bar, and **Theme** in the Technical view, open a picker with the 16 Arknights home screen UI themes from the wiki (Day, Night, Misty City, Silverfrost, Siege, Flavors, Offerings of Oath, Poly Vision, Dahuang, Old Dream, Imagination, Destiny, Gathered Together, Envisioning, Reconstruction, Hunt), plus **Lone Trail** (the Lone Trail event look: warm paper, ink black, signal orange and a meteor trail) and **Christmas** (evergreen, gold and red, candy-cane bars, snow and a red toast). **Day** is the default: white cards, a sky-blue Store button and an orange line, like the classic in-game home screen. The choice is saved in this browser (`stagewise.theme.v1`) and both views use it. Names that are too long for their box scroll sideways. Links and setups do not change.

Operators with alternate versions show as **Name 2**, **Name 3** (for example `Exusiai 2`, `Ch'en 3`). Map markers show the name, order number and facing arrow, not role badges.

### What the three suggestion types mean

- **Ground blocker:** a ground operator with block. Not every ground operator blocks, so the planner only treats operators with block as blockers. Tiles are scored on or next to active enemy routes. Traffic is weighted by enemy count and threat. On-route positions count fully; adjacent positions count at most 45% because enemies walk past an adjacent blocker unless the tile is on their path. Chokepoints are de-duplicated by route geometry so several route records that walk the same cells do not inflate one tile's value. In roster mode, ground blockers are sorted by durability, block count and AFK signal, then paired strongest-first with the highest-value tiles. Low-durability blockers get the lower-value tiles.
- **Healer:** high-ground tiles that cover assigned ground blockers. Cover is 75% of the score; staying outside ranged enemy reach is 25%. If a safe tile exists that covers a fighter, unsafe tiles are not offered. If none exists, the best available tile is shown with a warning and a 25% penalty. A second healer gets less credit for fighters the first healer already covers.
- **Ranged damage:** high-ground tiles scored by how long enemies spend in the operator's range (55%), how many enemies are hit (35%), and whether ranged enemies can reach the tile (10%). Time is weighted by enemy threat, which rises for bosses, tanky units, ranged units, flyers, stealth units and fast units. Enemy travel assumes unblocked movement; blocking adds real time a tile would cover. If any safe tile reaches the route, only safe tiles are offered. Otherwise the best tile is shown with a 15% penalty and a warning.

Scores are **relative**: 100 means the best available tile for that operator or role on this map. They are not a win probability and not comparable across different stages.

### Setups, squad and sharing

- **Placement rules.** One placement per operator, one operator per tile. Ground operators need a ground tile, ranged operators need a high-ground tile. The stage deploy limit caps how many operators are on the map at once. The squad holds up to 12 operators (or the deploy limit if higher); the rest wait on the **bench**.
- **Skills.** Each placed operator equips **S1**, **S2** or **S3** (S1 by default). The card shows the active skill name and type (Passive · always on, Auto trigger, Manual tap). A skill with its own range in the data shows that range on the map.
- **Archetypes might go here.** When an operator is armed (not yet placed), this button shows up to three numbered pins: the planner's best tiles for that operator (single-operator run for ground blockers and ranged damage; healer coverage for medics). Tap a pin to place there, or tap any glowing legal tile.
- **Notes.** One short note per placed operator. It is saved in the browser, the share link and seed, and shown in view mode when the operator's step is selected.
- **Share link and seed.** Setups are saved per stage in this browser (`localStorage` keys `stagewise.manual.v2` and `stagewise.squad.v1`; older `stagewise.manual.v1` setups are read once). A seed is `SW1-` plus base64url JSON: `{v:2,s,p:[[opId,r,c,facing,skill,note?],…],q:[squad ids]}`. Facing is 0 right, 1 down, 2 left, 3 up. Copy link adds `view=1` so the link opens in view mode. Load seed accepts a seed or a full link and opens it in edit mode. Older v1 seeds still load.
- **Copy for AI.** Copies a plain-text brief: stage numbers, ASCII map, routes, waves, the deploy order with facing, skill, range and note, the bench, enemy reach per placed tile, and the seed and link.
- **One-operator plan** (in the ⋯ menu) shows the three best ranked tiles with the name on each tile. Change the operator with the portrait or **+**; **Squad** returns to the squad bar.
- **Colours.** Role colours avoid blue and cyan: lane amber, healer teal, ranged rose. The order badge and the operator's card use the role colour. High-ground tiles are muted violet and goals are teal.

### Deploy order and the "last is the one that gets hit" rule

- Vanguards go first so they generate DP; a Vanguard only takes the bait slot when no other non-healer can take it.
- Then ground blockers (by cost), healers, and ranged damage.
- The **last** step is the bait. Enemy ranged units tend to aim at the last deployed operator in their reach. The tool picks the last operator from non-healers by:
  1. the most enemy ranged fire that can reach the tile,
  2. the shortest distance from the tile to the firing route,
  3. higher lane traffic, then the higher-scoring tile,
  4. if no ranged enemy can reach your side, the ground blocker closest to the enemy route and spawn gets the last slot.
- Every step shows its DP cost. The order assumes you can afford each operator when you place them; it does not simulate DP income.

### AFK-first and outlier notes

- Each operator gets an AFK signal: **Fully passive**, **Auto skill**, **No skill**, or **Needs taps**. Auto/passive kits get a small edge in lane and ranged ordering, and any tap-dependent operator is called out in the plan and operator card.
- Automatic outlier flags only use rules that are safe across the whole roster (for example, a Medic with unusually high ATK, a Vanguard that cannot block, or a summon tag). Curated notes carry the rest, because raw tables alone are misleading here (for example, the raw block number for ranged units is not a reliable outlier test).
- `community/curation.json` ships with notes for:
  - **Pramanix the Prerita / 圣聆初雪** (`char_1046_sbell2`): a ranged Phalanx Caster who can block 1, with a huge auto-triggered Arts skill and snow damage. The planner treats her as ranged damage; the note explains why that undersells her kit and reminds you to keep a real blocker in front.
  - **Kal'tsit**, **Ling** and **Myrtle**: summons or DP roles that the tile suggestions do not model fully.
  - Starter tips for **0-1**, **1-7** and **4-10**.

## What the scores do not model

- Route lines are rebuilt with grid pathfinding between recorded start/goal points and checkpoints. They are a close guide, not the game engine. A few routes may be marked **path estimated**.
- Enemy ranged reach is a circle around each route point, not the exact in-game tile pattern. Walls, gates, height and targeting are not modelled.
- Spawn times use recorded wave, fragment and action delays. Times across multiple waves are estimated.
- Skill stats use the highest skill level and direct blackboard changes to Elite 2 max-level base stats. Summons, talents, conditional effects, SP timing, targeting and RNG are not modelled.
- IS relics and squads, RA building and weather, SSS equipment, auto-chess rules and co-op partner actions are not modelled. Those maps use the same lane/healer/ranged planner as normal stages. Treat the scores as a starting point for the map geometry, not as a mode guide.
- The planner does not simulate blocking, damage, healing or leaks. A "risky" tile can still be correct with good play; a safe tile can still fail with a bad team.

## Editing and hosting (wiki workflow)

Arknights Placement Tool is designed to be forked. All content is plain JSON, and the site is static.

### Submit a note without touching code

Click **Suggest an edit**. Write a stage tip, operator note, data correction or general feedback, then:

- **Copy note** puts a Markdown block on your clipboard (it includes the stage id, operator id and the target JSON path).
- **Download .md** saves the same block as a file.
- **Open GitHub issue** appears when `repoUrl` is set in `site-config.js`.

Notes are drafts in your browser until a maintainer merges them. Nothing is sent automatically.

### Add or change a note in a fork

Edit `community/curation.json` and open a pull request:

```json
{
  "operators": {
    "char_1046_sbell2": {
      "note": "What makes this operator different from the rest of the class, and how to use them AFK.",
      "tags": ["Ranged unit that blocks", "Auto skill"],
      "contributor": "Your name"
    }
  },
  "stages": {
    "main_04-10": {
      "tips": [{ "text": "A short tip that helps a new player.", "author": "Your name" }]
    }
  }
}
```

Use the data ids as keys: operator ids start with `char_`, stage ids are Kengxxiao stage ids such as `main_04-10`, `act25side_01`, `ro1_n_1_1`, `sandbox_1_01` or `s2_0201`. Stage tips appear in the **Stage intel** tab; operator notes appear in the operator card and the suggestion insight panel.

### Change game data

- Run `node scripts/build-data.mjs --refresh` to fetch current files from the two sources.
- If a source moves, update `Z` / `D` / `GH` URLs and the file names in `scripts/build-data.mjs`.
- The build is tolerant of missing English files. Kengxxiao is the base; without it there is no build.
- The build uses the GitHub tree API once to list all level files under `zh_CN/gamedata/levels`. If that call fails, it falls back to files named by the stage, IS and RA tables (special-mode extra maps are then missing).
- Output: `data/operators.json`, `data/enemies.json`, `data/stages-index.json` (stages, groups and categories), `data/stages/<stageId>.json`, `data/meta.json`. Raw downloads stay in `.cache/raw/` and must not be committed.

### Host it

The site is static. After cloning/forking, serve the repository root with GitHub Pages, Netlify, Cloudflare Pages, or any static host. No server-side runtime is required. Set `window.SITE_CONFIG.repoUrl` in `site-config.js` to your repository URL to enable one-click issue links.

Suggested repository layout for a fork:

```
index.html, styles.css, site-config.js, src/, data/, community/, scripts/, README.md
```

Do not publish `.cache/`; it contains the raw multi-hundred-megabyte source tables and level files.

## Version 0.2 scope

Built for Leader: every playable map with enemy spawns from the main story, events, IS 1–7, RA, SSS, supplies, annihilation, training and side modes, in access order. Includes roster and one-operator planning, manual setup editing with an inline operator search, drag-to-place, hover range preview, an in-game-style operator menu with skill range choices and Retreat (despawn), deploy order, optional times, click-to-delete, enemy routes, S1/S2/S3 skill choice with skill range, a 12-operator squad with a bench for members not on the map, mini placement suggestions for the armed operator, share links and seeds, a Copy for AI text brief, PNG export, a boxy sharp-corner layout, lane/healer/ranged scoring, deploy order with a bait slot, AFK-first labels, outlier notes, a shareable URL hash, a wave timeline, stage intel and the edit-note workflow. A hosted backend for direct edits, exact in-game pathing and combat simulation are still out of scope.
