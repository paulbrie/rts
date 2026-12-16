# Frontier Command UI audit

The main workflow is to choose a battlefield, check the teams, start a match and reproduce it for another run. The live match, the next match, training and exams have separate settings.

## Findings and changes

| Area | What made the task harder | What changed |
| --- | --- | --- |
| Map selection | Size was inside a scrolling panel. The seed was hidden and even numbers silently changed. | **Map & seed** shows the live values and opens a preview with size, zone count, numeric input, Shuffle, Copy seed and six recent maps. The engine accepts the full unsigned 32-bit range. |
| Match setup | It was easy to confuse live controllers with pending edits. | **Match setup** stays above the order log. The two tabs share a draft. The footer shows the planned map and explains whether starting will keep the live teams or apply edits. The live match pauses while setup is open. |
| Repeatability | Restart generated a different battlefield. | Restart uses the live seed. Auto-restart uses fresh seeds by default, with an option to repeat. The address and exported simulation include the seed. |
| Playback | Reaching a specific speed required cycling through other speeds. | Pause, a direct speed selector and Restart stay together. Speed, sound and fog carry across a size change in the same tab. |
| Battlefield | The graph, scores, Lab and orders competed for space. Large teams pushed controls below the fold. | Scoreboard, graph and side panels share a layout. Orders can collapse. Shorter displays scroll within the panels. Purchase cards prioritize cost, with speed in the tooltip. |
| Unit selection | Long instructions displaced status. Long controls overlapped the dock. | The inspector has a short empty state, scrollable details and a consistent Blue/Red vocabulary. The Sight control clears the single-unit view. |
| Neural Lab | The drawer covered the battlefield by default. Long scrolling made setup, results and rewards hard to find. | The Lab remembers visibility and has six section shortcuts. Training shows its active size and seed policy. Exams can use a five-map sequence with a specified first seed. Results record the tested sequence. |
| Settings | Long lists made individual parameters hard to find. Opening a game lost the current map. | Filter by field or group within a section. The section list stays accessible on desktop. Launch game preserves the map link. |
| Chat, help and exports | Infrequent actions occupied the main HUD. Loading feedback was easy to miss. | Chat and Settings remain directly accessible. The overflow menu groups sound, help, export, copy and performance. Startup shows progress and errors. |
| Keyboard and narrow displays | Typing and dialogs could trigger game shortcuts. The orders list obscured most of a narrow map. | Dialog and field focus suppress game hotkeys. Focus rings, descriptive control names and keyboard navigation help with selection. Orders start collapsed at 675 CSS pixels or less. |

## Verification

- Checked the game with a separate local database and browser origin. Sampled widths of 390, 900, 1024, 1280 and 1440 CSS pixels. Checked desktop and narrow layouts, chat, the overflow menu, Settings filtering and the return link.
- Started all three sizes. Replayed seed 0, rejected 4294967296, refreshed the large map at 424242, and loaded the medium map at 4294967295 with 4× speed. Checked Shuffle and starting a 2v2 AI matchup.
- Ran a custom 3v3 exam on a small map and inspected its recorded seeds, 424242 through 424246. The live match remained on the medium map.
- Ran 39 JavaScript test scripts and 62 Rust tests. The new map picker test checks URL round trips, seed validation, default and custom exam sequences, replay, and agreement between isolated previews and live WASM data on each map size.

## Limits

- A link recreates geography. Reproducing a battle also requires the same preset, lineup, network versions and actions. The preview is schematic and shows initial conditions.
- Changing size loads a different simulation module and starts a new battle. Active training and exams block a size change. Training varies its own seeds for population evaluation.
- The UI adapts to narrow displays. The game still uses mouse and keyboard commands. Physical touch devices and other browser engines were outside the visual checks.
