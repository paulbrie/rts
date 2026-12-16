# FRONTIER COMMAND — Rust WASM + Pure WebGPU 3D Strategy Game

A real-time combined-arms 3D strategy game with:
- **Zero-dependency Rust Simulation (`sim/`)** compiled to `wasm32-unknown-unknown` (`web/sim.wasm`, `web/sim-2.wasm`, `web/sim-3.wasm`), using Struct-of-Arrays (SoA) fixed-capacity memory pools, deterministic 60 Hz simulation, and zero-copy GPU instance buffer packing.
- **Pure WebGPU 3D Renderer (`web/src/renderer.js`, `web/src/shaders.js`)** with zero intermediary 3D libraries: hand-written WGSL shaders, procedural 3D military meshes, 4x MSAA + `depth24plus`, static `GPURenderBundle` for terrain & environment props, instanced animated units, projected ground shadows, logistics aura rings, repair/resupply/airlift beams, particles, and GPU-billboarded HP/Ammo/Cargo bars.

## Unit Categories
1. **Tank (`1`, 160 CP)** — Heavy armored anti-ground vehicle with independently rotating turret & splash-damage cannon.
2. **Attack Helicopter (`2`, 190 CP)** — High-speed gunship firing anti-armor rockets and autocannon bursts; rearm at Support Vehicles.
3. **Transport Helicopter (`3`, 120 CP)** — Airlifts up to **4 Infantry squads** rapidly across terrain (`L` to airlift nearest infantry, `U` to unload, or Alt + right-click infantry/transport).
4. **Infantry Squad (`4`, 75 CP)** — **2.2× zone capture speed** and ground attacks only. Can board Transport Helicopters.
5. **Support Vehicle (`5`, 110 CP)** — Serves one unit at a time within 16 m by default. Automatically **repairs HP** (green beam) and **resupplies ammo** (gold beam) to nearby ground and air units.
6. **Mobile AA** — The only unit that can damage attack and transport helicopters, including during landing and unloading.

## Battlefields and AI teams

In **Commander orders → Match setup**, select **Battlefield** and **AI teams** independently. Click **Start new match** to apply the lineup. Changing the battlefield size reloads the page and sets the training map. Pause training and let any exam finish before switching sizes.

| Battlefield | Capture zones | AI teams |
| --- | --- | --- |
| Small · 1×1 km | 3 · Alpha through Charlie | 1v1, 2v2, 3v3 |
| Medium · 2×2 km | 5 · Alpha through Echo | 1v1, 2v2, 3v3 |
| Large · 3×3 km | 7 · Alpha through Golf | 1v1, 2v2, 3v3 |

Each commander can use a different saved network or the built-in script. Teammates share HQ, credits, purchase rules, score, visibility and the preset's unit limit. Starting units are distributed in rotation. Commanders take turns buying units and direct their own reinforcements. After five seconds without a purchase, the next commander gets a turn. **Commander orders** shows separate histories. In **Live units**, Cmd 1, 2 or 3 identifies the assigned commander. The AI team modes run locally.

Saved commander networks keep their three objective inputs and outputs. On larger maps or with teammates, those slots prioritize unresolved objectives and each commander's assigned zones. The orders panel shows their actual names.

## Live battle controls

In **Commander orders** on the right, choose **Scripted**, **Current champion**, or a saved commander version for each side. Changes take effect in the current battle. Blue also offers **Manual**. Selecting the champion takes a snapshot so ongoing training does not change the choice during repeat battles.

Turn on **Auto-restart** to start a fresh map five seconds after each result. The next battle keeps the live lineup and speed. Pending **Match setup** edits take effect when you click **Start new match**. Open **Unit stats** to pause the countdown or click **Stop auto-restart** to stay on the result.

## Oracle doctrine classifier

Open **Neural Lab → Oracle** to see both teams’ estimates. Each team remembers a deployment once, when that team first spots it. Slot reuse counts as a new deployment. Spectator fog and unit selection do not change Oracle’s inputs. Oracle has no control over Atlas, purchases, or units.

The model estimates **unit composition**. The seven specialist groups are tanks, helicopters (both types), infantry, artillery, support vehicles, Mobile AA and Strykers. A group needs a unique lead and at least 40% of all deployments to count as heavy. Other mixes count as Balanced. Oracle shows Unknown below three observations or 45% model confidence. The result screen compares estimates with all deployments, including losses, only after the match ends.

**Train new version** runs in its own worker. The game generates fixed ten-unit teams with no reinforcements, plus 1,400 independent synthetic compositions to help the network learn varied team sizes. One quarter of maps and the latest saved commander, if available, are held out for validation. Accuracy and the confusion matrix use only simulated sightings, at 30, 60, 120 and 180 seconds. Each team contributes one estimate per reached checkpoint. Unknown counts as a miss. Estimates from the same match are correlated.

The starter is included with the game. New versions and the selected version are saved in browser storage per simulation preset. Run `node tests/oracle.mjs` for checks or `node tests/oracle-starter.mjs --write` to regenerate the starter from the default simulation.

## Unit view and training

Select one unit to isolate its sight on the battlefield and minimap. Click **Unit sight ×** to return to the shared view. Group selection also restores shared vision. Status labels show current activity. **Escape** covers a withdrawal or a trip back for supplies.

**Auto-tune mutations** is enabled separately for each trainer by default. After six generations without a new champion, it increases mutation strength by 0.12, then alternates with an eight percentage point rate increase at six-generation intervals. Low diversity can trigger a rate increase first. Automatic adjustments stop at strength 0.65 and rate 40%. A new champion restores the original settings. Moving either mutation slider switches to manual control.

## Movement and cover

- Ground units use full speed on asphalt and one-third speed elsewhere. The selected unit panel shows the current limit. Helicopters fly over terrain at their usual speed.
- Ground orders route around trees, rocks and buildings. A blocked destination resolves to nearby clear ground.
- Select infantry and right-click a red-roofed house to enter. The **5× armor** badge means the squad takes 20% of incoming damage. Move the squad elsewhere to leave. Headquarters and hangars are closed.
- In Neural Lab, choose Commander or Helicopter and use **+1**, **+10**, **+50** or **+100 Gen** for a fixed batch. The badge shows the remaining count. **Train Evolution** runs continuously.

## Victory Rules
- Vanguard and Crimson compete for all capture zones on the selected battlefield.
- **Total domination** awards an instant victory to the team that controls every zone.
- **Points Victory:** Each zone held awards **+1 point/second**; first team to **1000 points** wins.

## Run Locally
On macOS, double-click **Start Frontier.command** in Finder. It opens the game and starts the local server if needed. Keep the server’s Terminal window open while playing. Press Control-C there to stop it.

```bash
# 1. Serve the game (already pre-built into web/sim.wasm)
node serve.mjs
# Open http://127.0.0.1:4173 in Chrome, Edge, or Safari (WebGPU enabled)

# Optional: rebuild Rust simulator to WASM after editing sim/src/*
./build.sh

# Optional: run Rust unit tests
cargo test --manifest-path sim/Cargo.toml
```

## Simulation settings

Use Node 24 with built-in SQLite and run `node serve.mjs`. Open [Settings](http://127.0.0.1:4173/settings.html) from the game toolbar or Neural Lab. The server stores configuration versions and training summaries in `settings.sqlite` outside the web root. Set `RTS_DB` to use another database file.

- Choose a unit or **Match rules**, then edit a number or slider. Amber fields differ from the selected comparison version. The curved arrow restores a field's factory default.
- Enter a new name in **Save as** or use **Duplicate**. **Save version** keeps the current active version unchanged. **Save & apply** activates the saved version. Select any previous version and use **Apply** to roll back.
- Use **Launch game** or refresh the game after applying. Each tab and its workers keep their original version until reload, including across battle restarts. A zero time limit disables timed endings. At the time limit the higher score wins and equal scores draw.
- **Training history** lists the 50 most recent runs and their latest completed generation. Trainer checkpoints remain in browser storage under separate keys per version. Reapplying the original default restores access to the original checkpoints. Training controls remain in Neural Lab.
- **Export JSON** includes draft settings in simulation units. **Import** loads a draft for review. Simulation data exports include the applied preset.

Run `node tests/settings.mjs` to test the database and WASM integration using a temporary database.

## Routes, following and wrecks

Right-click terrain for a move order. The teal dashed route marks remaining turns and the reachable destination, including detours around obstacles. It stays visible after deselection until arrival, cancellation or a replacement order. The single-unit sight view only shows routes for visible units.

Right-click another unit to follow it. Followers keep a gap and resume when their leader moves away. **X** stops the order. Following ends when the target dies, boards a transport or, for an opponent, leaves the follower's sight. **Alt + right-click** retains the previous attack, transport and supply interactions.

Destroyed units leave non-blocking, non-selectable remains for the rest of the match. Wrecks respect fog of war. A new battle clears them.

Hold **Shift** and right-click terrain or the minimap to append waypoints. The current leg shows obstacle detours. Later legs are drawn between requested destinations until their turn. A plain move replaces the queue and **X** clears it. Support trucks repair and refill one stationary customer at a time. Both must stop before supplies transfer. A moving customer releases the slot. HQ depots also require the recipient to stop. Hovering in place counts as stopped. Vehicle tracks fade over 38 simulation seconds. Off-road travel produces more dust. Infantry stride and knee flex follow actual movement speed, with running available in faster presets.

## Network versions

In Neural Lab, choose **CMD** or **Heli**, optionally enter a name, and use **Save Commander champion** or **Save Heli champion**. Each save creates a permanent numbered copy of that trainer's best weights in SQLite and selects it for testing. Names may repeat. These snapshots preserve the trained model and source settings revision. The browser still keeps separate working trainer checkpoints.

The two **Test networks** menus are independent. Choosing a version switches that live pilot immediately if enabled. Choose **Current champion** to return to the trainer's best model. **Run Exam** evaluates the active tab's selection on five seeds with the current simulation settings. **Watch selected** runs the active mode. **Watch both live** starts a new battle with both selected networks. Saved versions are available across simulation presets, so you can test under different conditions. The selection persists in this browser. Saved-version exam summaries last for the session.

## Exam setup

In **Neural Lab → Exam setup**, choose **Training opponents** (default), **Match setup** (including pending edits), **Scripted**, or **Custom exam**. **Customize a copy** creates an editable lineup independent of training and live play. Choose team size, commanders, unit controllers, First buy and Always 1 for each side. The selected test network replaces Blue commander 1 or the selected Blue unit category. Explicit unit exam lineups use a battle even if the training scenario is a solo drill.

**Exam map → Follow setup** uses the current battlefield, or the pending battlefield with Match setup. You can also select a different size just for the exam. The same lineup and map size apply to all five seeds. Expand the result to review the tested lineup. Consider **Play until match ends** on larger maps where units may still be traveling when a short test ends.

## Forests

Depending on map size, 8, 16 or 24 seed-dependent forest areas appear in green on the minimap and have dashed boundaries on the battlefield. Inside a forest every unit on either team, including aircraft, takes half normal damage. The unit label shows **Forest 2×**. Each tree has its own obstacle footprint. Match exports include forest centers, radii and armor multipliers. Restarting generates a new layout. A repeated seed reproduces the same layout in gameplay and training.

## Visibility and service

Trees, houses, hangars and headquarters cast sight shadows. The game uses the height of each obstacle and both endpoints, so a view above the roof or canopy stays clear. A garrison can see out through its own building. Both teams and the selected-unit view use the same scenery. The terrain overlay samples the 64×64 fog grid, while unit visibility is checked at the unit position.

A truck can repair and refill only while both it and its customer are stationary. Service stops on movement and resumes automatically for eligible units in range. Units also have to stop for depot service.

### Codex game controls

Open **Codex chat** and leave **Allow UI controls** checked to connect to this game tab.
Try “Pause, show routes, and focus Bravo” or “Which controllers are visible?”
Use **Pilots** to show or hide controller labels. A team label identifies the commander
that issues orders. An NN label identifies an independent unit pilot.

For a separate terminal session, use **Copy CLI command** and run the copied command
in a terminal with Codex installed. Treat the command as private. It grants access to
the connected tab while the link is active. Closing the panel leaves the link running.
Uncheck **Allow UI controls** or reload the tab to revoke the link.
The MCP tools are scoped to this launch. No global MCP configuration is changed.

The in-game assistant receives recent chat context and can request scores, clock,
visible unit identities and controller labels. It can change pause, speed, audio mute,
routes, pilot labels, Neural Lab, roster, history and camera focus. The MCP interface
does not expose file edits, shell commands, unit orders or purchases.

With UI controls enabled, ask chat to train a category for 1, 10, 50 or 100
generations, pause its training, or report progress. The default batch is 10.
Training continues the Neural Lab population. Saved versions selected for testing
are separate and are never overwritten or deployed by the training tool.

### Desktop chat coordination

On this device a Codex desktop heartbeat checks the shared inbox every five minutes while Codex is available. The schedule belongs to the desktop thread and does not travel with the repository. When sharing is enabled (default), completed new game chat exchanges are saved in coordination.sqlite, up to 50 per browser origin. Tabs on the same origin share a room. No interface credentials are included by the bridge. Do not paste secrets in shared messages.

The desktop reads up to ten pending exchanges with `node coordination.mjs pending` and answers each once with `node coordination.mjs reply ID "message"`. The visible chat checks for replies every five seconds. The six latest desktop notes provide context for the next CLI response. Notes cannot independently trigger a new game action or another CLI turn.

Disable **Share new chats with desktop** to stop sharing future exchanges. **Clear** removes the room's stored exchanges and notes, including pending ones. Already delivered messages can remain in other open tabs and in desktop history. Pause the desktop schedule in Scheduled to stop checks entirely.

### Read-only telemetry

With UI controls connected, ask game chat to inspect the latest flight report. The MCP tool read_telemetry accepts source training with optional offset 0–9 and unitId, or source match with optional unitId. Match data comes from the live tab. Training reports use the most recent ten completed generations per preset in browser storage. Reports for older generations cannot be reconstructed. Each Attack Heli generation samples blue flights for candidate index zero once per simulated second and at the final tick, up to 256 rows. The report returns up to three flight histories per query. Unit slots are distinguished by spawn tick.

With desktop sharing enabled, finishing a finite Attack Heli batch queues an aggregate review in the local desktop inbox. No raw coordinates or network weights are sent by the automatic report. HP and ammo changes are net increases between samples. A 65 m HQ radius is a location marker only. A lack of events does not establish a failure. Reviews never modify weights or schedule training.

Run bash build.sh then node tests/telemetry.mjs to compare instrumented and ordinary evaluations with three fixed seeds. Run node tests/interface-mcp.mjs for tool validation.
