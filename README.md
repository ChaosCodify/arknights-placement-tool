# Stagewise

**An AFK-first Arknights stage placement wiki.** Pick a stage and a team (or one operator), see the map, and get suggested tiles with a score and a plain-language reason. Or switch to **Manual** and build your own setup: place operators on the map, set deploy order and optional times, share it with a link or seed, and save it as a PNG.

Stagewise is a standalone static site. It has no backend, no account system and no build-time dependencies. The trimmed game data lives in `data/` (about 97 MB), so the site works offline after one build and makes no network calls after the page loads.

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

## Use it without knowing the game data

1. **Pick a stage.** Use the **Section and group** list, the **Stage** list, or search for a code like `4-10` or `SL-7` and press Enter / Find. Search always covers every stage, even when another group is open. Groups are listed by category in access order, and event group names start with their release month.
2. **Pick a team or one operator.** Roster mode splits the team into lane holders, healers and ranged damage. One-operator mode gives the three best tiles for one operator and lets you switch between the Elite 2 range and any skill range. The **Try the starter lineup** button loads six low-rarity operators: Fang, Cuora, Melantha, Kroos, Ansel and Lava.
3. **Read the badges on the map.**
   - `L1`, `L2`, … = lane holder on ground. The number is the pick order within the role.
   - `H1`, … = healer on high ground.
   - `R1`, … = ranged damage on high ground.
   - A red dot with `!` marks the **last operator deployed** (the bait).
   - The colored rounded squares show the selected operator's attack range. Dashed rings show the tiles that cover it, or the fighters it covers.
4. **Click a badge or a suggestion card.** The right/bottom panel shows the score breakdown, the reasons, what covers the tile, what the tile covers, the operator's stats, the range shape and the AFK note.
5. **Use the other tabs.** *Wave timeline* shows each route's spawns over time and a clickable spawn list; clicking a dot or row highlights that route and enemy on the map. *Stage intel* lists enemy types, their stats and traits, the threat-weight reasons, tile counts, limits and community tips.

### What the three suggestion types mean

- **Lane holder:** ground tiles on or next to active enemy routes. Traffic is weighted by enemy count and threat. On-route positions count fully; adjacent positions count at most 45% because enemies walk past an adjacent blocker unless the tile is on their path. Chokepoints are de-duplicated by route geometry so several route records that walk the same cells do not inflate one tile's value. In roster mode, lane holders are sorted by durability, block count and AFK signal, then paired strongest-first with the highest-value tiles. Low-durability holders get the lower-value tiles.
- **Healer:** high-ground tiles that cover assigned lane holders. Cover is 75% of the score; staying outside ranged enemy reach is 25%. If a safe tile exists that covers a fighter, unsafe tiles are not offered. If none exists, the best available tile is shown with a warning and a 25% penalty. A second healer gets less credit for fighters the first healer already covers.
- **Ranged damage:** high-ground tiles scored by how long enemies spend in the operator's range (55%), how many enemies are hit (35%), and whether ranged enemies can reach the tile (10%). Time is weighted by enemy threat, which rises for bosses, tanky units, ranged units, flyers, stealth units and fast units. Enemy travel assumes unblocked movement; blocking adds real time a tile would cover. If any safe tile reaches the route, only safe tiles are offered. Otherwise the best tile is shown with a 15% penalty and a warning.

Scores are **relative**: 100 means the best available tile for that operator or role on this map. They are not a win probability and not comparable across different stages.

### Manual setups

Switch the mode switch in step 2 to **Manual**. Manual mode is a free-form setup editor on the same map; the auto planner is skipped.

- **Place operators.** Type in the **Search an operator to place** box in the left panel. With an empty box it shows the six starter operators. Click a result to arm it, then click a highlighted legal tile (ground for melee units, high ground for ranged units). On a computer you can also drag a result name straight onto a map tile to place it in one step. The armed operator's legal tiles glow, occupied tiles are excluded, and the stage deploy limit and ground/high-ground rules are enforced with a short message when a tile is not allowed. One placement per operator. Hover a glowing tile to preview the operator's range from that tile.
- **See an operator on the map.** Click any placed row in the deploy list, a badge on the map, or a result marked **Placed** in the search list. The map highlights its range in the step colour and the right panel shows its coverage and enemy reach.
- **Squad and bench.** A squad holds up to 12 operators (or the stage deploy limit when that is higher). The stage deploy limit is how many can be **on the map** at once; the rest wait on the **bench**. Press **+** on a search result to add an operator to the squad without placing them, then **Place** from the bench list to arm them. Placing an operator on the map adds them to the squad. **Retreat**, Delete and the list × take an operator off the map and back to the bench; **Clear map** moves everyone to the bench; **Clear squad** empties both. The squad order and bench are saved in this browser (`stagewise.squad.v1`), travel in the share seed/link (`q` field) and the AI brief, and show in the manual plan tab and the PNG export. The **?** button beside the counts opens a short help box with these rules, so the panel itself stays short. Trait and talent text is not in the game data of this build, so operators are listed by name, class and role; skill type (passive, auto or manual) is shown in the operator menu.
- **Copy for AI.** The **Copy for AI** button (manual panel, manual plan tab and auto plan tab) copies a plain-text brief for brainstorming with another AI: stage numbers, an ASCII map, enemy routes, wave spawns, the deploy order with times, equipped skills and ranges, enemy reach for each placed tile, the squad and bench, and the seed and link. Ask for changes as tile (row, column), deploy step and time.
- **Boxy look.** All panels, buttons, inputs, badges and map markers use sharp corners.
- **Mini suggestions for the armed operator.** Numbered pins mark up to three quick-pick tiles for the operator you are arming:
  - Lane holders and ranged damage use the same route-traffic, range-coverage, safety and threat scoring as the planner, run for that single operator on this map, with occupied tiles removed.
  - Healers are scored by how many placed fighters (preferring lane holders) their range covers, plus a bonus for staying out of the estimated reach of ranged enemies.
  - Pins are suggestions only. You can place anywhere legal; click a pin to accept it, or click any highlighted tile.
- **Operator menu on the map.** Click a badge on the map (or a row in the deploy list) to select the operator and open an in-game-style menu next to it. The menu shows the operator, role, DP and block, and has:
  - **Skill buttons:** compact **S1**, **S2**, **S3** buttons in one row, like the in-game skill icons. An operator always equips one skill; there is no "base" skill. New placements equip S1. Pick a skill to equip it for the setup and show its attack range on the map, in the insight panel, in the mini suggestions and in exports. Skills without their own range in the data keep the operator's Elite 2 base range. Under the buttons, the active skill shows its name, type (Passive · always on, Auto trigger or Manual tap) and short effect. The chosen skill is saved in the browser, the seed and the share link (as an optional fifth seed value, the skill index); older seeds that stored a range id still load and map to a matching skill.
  - **Retreat (despawn · delete):** removes the operator from the map.
  - **↑ / ↓ and ×:** move the operator in the deploy order, or close the menu. Esc or a click on an empty map tile also closes it. Delete still removes the selected operator.
- **Select, delete, reorder.** Click a badge on the map or a row in the deploy list to select it. Click a selected badge's tile again to select the operator on it. Use ↑ / ↓ to change the deploy order, and ×, Delete or the menu Retreat to take an operator off the map (back to the bench). The last operator in the list gets the red `!` dot (the bait slot).
- **Optional deploy times.** Each row has a small time field in seconds. A time is shown under the badge on the map and in the exported image. Times are labels only; they do not simulate DP income or enemy timing.
- **Enemy paths stay visible.** Routes, route and enemy highlights, the reach overlay and the wave timeline all work in Manual mode. Routes can be toggled under the map; the timeline's route/enemy selection still highlights routes.
- **Share.** **Copy share link** puts the stage and setup into the URL (`#stage=…&mode=manual&strat=SW1-…`); **Copy seed** copies the `SW1-…` code alone. **Load seed** accepts either a seed or a full Stagewise share link, including a link for another stage (that stage opens in Manual mode). Setups are also stored in this browser per stage (`localStorage`, key `stagewise.manual.v1`).
- **Save image.** **Save PNG** / **Save image** draws the map, routes, reach overlay, selected range, badges, times and deploy order into a 2× PNG, with the share seed printed at the bottom.
- **Colours.** Role and manual marker colours avoid blue and cyan (lane amber, healer teal, ranged rose, then violet, yellow, orange, lime, cream, red). High-ground tiles are muted violet and goals are teal, so marker boxes and range overlays stay distinct from tiles and enemy routes.

### Deploy order and the "last is the one that gets hit" rule

- Vanguards go first so they generate DP; a Vanguard only takes the bait slot when no other non-healer can take it.
- Then lane holders (by cost), healers, and ranged damage.
- The **last** step is the bait. Enemy ranged units tend to aim at the last deployed operator in their reach. Stagewise picks the last operator from non-healers by:
  1. the most enemy ranged fire that can reach the tile,
  2. the shortest distance from the tile to the firing route,
  3. higher lane traffic, then the higher-scoring tile,
  4. if no ranged enemy can reach your side, the lane holder closest to the enemy route and spawn gets the last slot.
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

Stagewise is designed to be forked. All content is plain JSON, and the site is static.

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
