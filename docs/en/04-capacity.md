# Capacity Analysis and Operation Plans

[Documentation index](README.md) · [中文](../zh-CN/04-capacity.md)

This chapter covers the workflow from a saved station layout through operation planning, solving, graphical editing, reports, and simulation. It describes the repository implementation as of 2026-10-11. See [Operation processes](05-operation-process.md) for detailed process constraints.

## Data hierarchy and prerequisites

Capacity data follows this hierarchy: calculation instance → station scheme → operation plan → train → movement. Routes, occupation parameters, and process templates belong to the station scheme. Plans in that scheme share the template library; copying or deleting one plan does not copy or delete the shared templates.

New capacity objects receive server-generated Snowflake IDs, transmitted as strings. Draft and imported IDs identify temporary objects until saving; the server replaces them and updates their references, and the client adopts the saved response. Object IDs are read-only, and related objects are chosen through selectors. This includes plans, process templates, charts, traction calculations, and solver presets. Editing retains existing IDs; copying allocates new IDs for copied objects. Solver request JSON allows changes to business parameters, but identity and reference IDs cannot be edited manually.

Copy instance duplicates the complete project: all station schemes and drawings, routes and calculation parameters, templates, operation plans and process snapshots, chart settings, analysis results, traction parameters and saved results, and solve jobs with their inputs, results, and logs. The copy receives new project and object IDs, with all associated references remapped; editing it does not affect the source. The copy runs in one transaction and rolls back completely on failure. Active solve jobs become drafts in the copy and do not start automatically; account-level solver preset references are retained.

In Project management, the owner or an administrator can click Add in the Access users section of project details to reveal the inline input, enter a username, then press Enter or click Confirm. The input closes after success or when Cancel is clicked. An existing account is saved immediately and appears as a “Display name (username)” tag, falling back to the username when no display name is set. An unknown account produces an inline message and keeps the input available for correction. Use the close button on a tag to remove access. Shared projects appear in each collaborator's project list. Collaborators can read and edit station layouts, routes, parameters, templates, plans, charts, traction data, and solve jobs; they can also rename, activate, copy, and export the project. They cannot delete the entire project, transfer ownership, or manage access users. Revocation applies to subsequent requests, including access to jobs that the collaborator previously created. Project sharing does not grant access to personal Agents or account-level solver presets.

Project details show the owner as a display-name/username tag. The current owner or an administrator can click Change beside it to enter the new owner's username inline, then press Enter or click Confirm. An unknown account produces an inline message and keeps the input; Cancel closes the input. Only ownership changes: the project name, status, ID and child data remain unchanged. After saving, the project appears in the new owner's list; the former owner retains access only if they are still a collaborator or administrator.

Select an enabled instance that you can access, then select the station scheme on each page. Template editing does not require an operation plan. Train editing, solving, and simulation require a target plan. Check the selected names after changing scope.

| Page | Purpose and required preparation |
| --- | --- |
| Station layout | Create and save geometry, nodes, links, equipment, and track circuits |
| Route design | Define endpoints, find routes, assign route types and interrupting cells |
| Calculation parameters | Set start and end occupation offsets for each route and Cell |
| Operation plan | Edit processes, templates and trains; inspect charts and analysis |
| Model solving | Generate input JSON, choose an online Agent, submit jobs, save presets |
| Simulation | Replay a saved plan on a 2D or 3D layout |
| Results analysis | Count trains and route uses, inspect station utilization and time-bucket bottlenecks, and compare plans |

Hover over or keyboard-focus circular buttons to read their labels. Shared splitters support dragging, arrow keys, larger steps with Shift, Home/End, and Enter/double-click to reset. EN/中 changes interface language; business names are not translated.

## Export and import an entire project

In Capacity's Project management, select a project and click Export project to download a ZIP package with the `.capacity` extension. It contains all saved project data: station schemes and drawings, routes and calculation parameters, process templates, operation plans and snapshots, chart settings, analysis results, traction parameters and results, and solve jobs with inputs, results, and logs. Save edits on each page before exporting.

On the destination SwitchYard installation, click Import project in Project management and select the file. Optionally enter a new name; leave it blank to retain the original name. Import creates a new project owned by the signed-in user, assigns new object IDs, and updates references. The source and existing destination projects are preserved. Copied and imported projects do not inherit access users; the new owner grants access explicitly. Select and load the imported project from the list when ready.

Packages can be up to 100 MiB, with at most 512 MiB of uncompressed JSON. Import validates the format, version, and destination schema, and rejects data it cannot preserve completely. All project data is written in one transaction and rolled back on failure. Active solve jobs become drafts without starting automatically; select an Agent on the destination system before running them. Accounts, Agent registrations, and account-level solver presets are outside the project archive; saved job settings are retained.

Inside the package, `project.json` holds project metadata, each table has a separate JSON file under `tables/`, `jobs.json` holds solve jobs with inputs and results, and `job-logs.json` holds job logs. `manifest.json` records the format version, file list, sizes, and SHA-256 checksums to detect missing or damaged files.

## Prepare the station and routes

1. Create or select an instance in Instance management.
2. Create a station scheme in Station layout. Import a DWG or draw manually, repair topology, and save.
3. Check Node, Link, Cell, and equipment bindings. Intersecting drawing lines do not by themselves establish topology. Review the result of automatic splitting, node generation, and nearby-node merging.
4. Configure route endpoints in Route design, optionally deriving them from signals and buffer stops.
5. Find individual candidates or generate routes in batches. Review types, endpoints, nodes/links, switches, signals, and Cells.
6. Check interrupting cells and save. Dwelling activities require actual dwelling routes; a physical Link cannot replace a process route candidate.

Use **Filter by Route Type** above the route list to select one or more types. Combine it with a name or ID search or an equipment filter to narrow the results.

When creating or editing a route, click **Save** to validate the current draft against the latest layout on the server. A valid route saves immediately. If the server finds issues, review the draft and expected values. Choose **Correct and save** to apply the proposed changes and save the route, or **Return to editing** to keep working on the draft. Missing endpoints and ambiguous paths require a manual edit.

Click **Validate routes** to check every saved route in the current station scheme, including routes hidden by list filters. The server reads the latest layout from the database, traces each route from start to end, and checks its ordered nodes, connecting links, switches, track circuits and signals. The report shows the saved and expected values. Routes with issues have a red background in the list.

Review the report and choose **Correct routes** to recheck and save the identifiable paths and equipment. If a link is obsolete, the server first tries to reconstruct the saved node sequence, then looks for a unique route between the same endpoints. Routes with missing endpoints, no path or several alternatives stay highlighted for manual review. If the findings change before confirmation, review the updated report before applying corrections.

The route composition form lists every switch, track circuit, and signal in traversal order. Each device has its own tag, and tags wrap onto additional lines as needed.

After saving a layout change, select a route and click **Rematch route composition** in the route form. The search uses the current endpoints and updates the ordered nodes, links, switches, track circuits, signals, and description. It reuses the original path when available or applies the only available path. If several replacements are available, preview them on the diagram and choose one. Review the result and click **Save**. If no path is available or description generation fails, the form retains its previous values.

Fit all scales and centers the view within its current container without changing coordinates. Use it again after resizing panels. Saved Cell label fonts, sizes, colors, and other scheme styles are reused by other 2D views.

Switch the edit toolbar to Full mode to set Merge tolerance in the Topology group. The default is 10, measured in drawing coordinates; nonnegative decimals are supported, and 0 merges only coincident nodes. Manual Merge Nodes and automatic topology generation both use the current setting. Changing the tolerance alone does not merge nodes. This setting is independent of the object Snap Distance.

Use Precise coordinate correction to enter each node's actual horizontal coordinate in the right sidebar. Decimal and negative values are supported; clearing an input removes its actual coordinate. The table shows each node's bound signals, switches, and buffer stops as tags with a device type prefix; insulation joints are omitted. The coordinate panel opens only when you click Precise coordinate correction; clicking a node or its bound equipment does not open it automatically. When the panel is already open, clicking a node or its bound equipment in selection mode still scrolls to the matching input and focuses it. Actual X is stored separately from drawing X. Click Save data to persist changes; JSON import and export also preserve this field. Preview actual coordinates displays nodes, connected tracks, and bound equipment using actual X, falling back to drawing X for unfilled nodes, with small coordinate labels beside the nodes. During preview, drag nodes horizontally or continue editing values in the table. Dragging updates actual X and immediately updates the table, connected tracks, and bound equipment while preserving drawing X/Y. Undo and redo are available; click Save data to persist changes. Click Restore drawing coordinates to return to the original geometry and resume other drawing edits.

Topology edits may affect equipment, Cells, and existing routes. Review the equipment-deletion prompt when removing a bound node, then recheck routes. Visual proximity alone does not establish connectivity.

Through routes (`Through`) connect two distinct home signals at the station entry and exit boundaries. Select Through manually or let automatic generation identify two station boundary endpoints. Saving validates both boundaries, falling back to bound home signals when endpoint roles are absent. Legacy `StationEntrance`, `StationExit`, and `StationEntranceAndExit` roles all represent these boundaries. Existing routes are not reclassified automatically; review previously saved shunting routes before changing them to Through. These through-route rules describe the implementation as of 2026-10-30.

Each route has a multiple-selection Train types field. Arrival, departure and through routes offer Passenger train and Freight train; other routes offer Passenger coach (rolling stock) and Freight wagon (rolling stock). Automatic inference for through routes intersects the permitted train types of all traversed named tracks. Changing route type within a group preserves the selection; changing groups selects the new group's defaults. An empty selection can also be saved.

New routes, including automatically generated and imported routes, default to both types in their group. On the first backend startup after upgrading, SQLite and MySQL databases gain a `stationroute.TrainTypes` field containing a JSON array, and existing routes receive the corresponding defaults. Repeated migration does not overwrite saved selections.

## Calibrate occupation parameters

Each station scheme can store multiple calculation parameter sets. In Calculation parameters, click the round gear button beside the set selector to open the management dialog. Create, copy, rename, delete, and default actions are available inside the dialog. The Copy parameters icon duplicates all route parameters, including common and train-type-specific offsets, under a new name. Copies are independent: editing or deleting the source does not change the copy. New and copied sets can be made the default; choose another default before deleting the current one.

Select a parameter set and a route to edit its occupation times. Changing the operation time or a circuit offset saves it automatically. Dragging a chart anchor saves its final position on release. To set the offsets for all circuits on the route, enter the uniform offsets and click **Apply**. Operation time (s) records route end minus route start and can be edited manually. Updating calculation parameters from a traction result saves it atomically with the circuit offsets. A separate relational table stores one duration per parameter-set route and train type; parameter-set copies and deletions include it.

Prominent vertical lines mark operation start (zero) and operation end (the saved duration). Each track circuit has two draggable anchors: start equals the start offset, and end equals duration plus end offset. One blue rounded rectangle spans these anchors. The raw start offset is shown to the left of the start anchor in green, and the raw end offset to the right of the end anchor in red. While dragging, a matching dashed guide joins the active anchor to its operation start or end reference; releasing or cancelling the drag hides it. If the absolute end precedes the start, a warning appears and dragging retains the last valid position; invalid saved values still show both anchors for correction. An unknown duration remains empty, and segments appear once a duration is provided. Dragging chart endpoints, shifting offsets together, and applying settings by route type affect only the selected set. Train-type-specific offsets take priority over common offsets within that set. Generate or enter parameters for an empty set, or copy an existing set instead.

Plan generation supports a parameter set selection per process. Individual train creation and editing also support selection. Unassigned sets remain empty in storage and in the operation plan list. Occupation generation and calculation use the current scheme default. Deleted or other-scheme references also fall back to the current scheme default. Changing a train's set recalculates occupations while preserving manually edited times. Changing the default, editing parameters, or deleting a set does not overwrite saved plan occupations; use Recalculate occupations when needed.

Backend startup upgrades SQLite and MySQL automatically: a scheme-scoped `calculationparameterset` table is added, `stationroutetime` and `train` gain `CalculationParameterSetID`, and legacy parameters join the initial default set while existing trains remain unassigned and use the default at calculation time. Copying a station scheme includes its parameter sets, default selection, and all parameter rows.

Update and restart CapacityAgent as well (model version 2.4.0 or later) so solving uses each train's parameter set. The backend rejects older models for these inputs.

```text
Initial Cell start seconds = movement start seconds + start occupation offset
Initial Cell end seconds   = movement end seconds   + end occupation offset
```

Offsets express early locking and delayed release. Signs, seconds versus minutes, and day offsets affect conflict results. The separate Traction calculation page can convert complete circuit occupation times from the backend into these offsets. Choose the parameter set in Track circuit occupancy details and click Update calculation parameters.

## Create and maintain operation plans

Under Operation plan, use plan management in Train operation plan to create, select, copy, or delete a plan. Expand a train and edit movement names, types, candidate/selected routes, minimum durations, and start/end times. Save before analysis.

| Entry point | Source | Effect on the target plan |
| --- | --- | --- |
| Train operation plan: generate from processes | Several saved processes and their quantities | Appends complete trains and independent process snapshots |
| Station plan chart: add train from process | A saved process and per-activity route selections | Previews and appends one complete process train |
| Station plan chart: point-and-click train creation | Chart endpoints and times | Saves a train and all movements after confirmation |
| Import CellOccupancy | UTF-8 CSV | Creates a new plan by default, or appends to the current plan |

Search the train list by number, name, or type. Space-separated terms are matched individually. Select all includes only saved trains in the current filter; changing the filter clears selection. Batch deletion removes selected trains, their movements, and snapshots. Review the selected count first.

### Import CellOccupancy CSV

Click Import CellOccupancy in the train-plan toolbar. Select a UTF-8 CSV of at most 5 MB and 50,000 occupation records, preview it, then confirm import.

```csv
TrainID,MovementID,MovementType,CellID,OccupancyStartTime,OccupancyEndTime
C2551,0,Arr,1G,02:09:00,02:14:00
C2551,1,Dw,1G,02:14:00,02:30:00
C2551,2,Dep,1G,02:30:00,02:33:00
```

Rows with the same train and MovementID describe different Cells of one movement. Include every occupied Cell. In the preview, check Cell mappings, train/movement counts, and routes to reuse or create. New routes must form valid paths in the existing station topology. Incompatible occupation parameters cause a separate route to be created rather than altering an existing route's common parameters.

Use `Through` as the through movement's `MovementType`; `pass`, `通过` and `通过进路` are also accepted. A unique platform track is not required, but the complete path must connect both home-signal boundaries. CSV occupations do not identify head passage at the signals: import uses the earliest reservation and latest release as movement bounds and retains per-row offsets to reproduce every original interval. Recalculate traction and apply its parameters when physical route-boundary times are needed. Ambiguous paths, including opposite directions, are rejected until the route definitions resolve them.

Duplicate train numbers reject the entire append. Re-preview if the file or related station/plan data changes. Final import saves the new plan, routes, and movements in one transaction; any failure rolls back the import.

## Occupation times and persistence

Actual occupations are stored in `movement.CellOccupationsJson` and returned as `cellOccupations`. Each item contains `cellID`, `routeID`, `startSeconds`, `endSeconds`, and `isInterruptCell`. Times are seconds from midnight on plan day zero, with day offsets and fractional seconds supported.

Generation, import, and saving solved results write these records. The backend materializes missing records for older plans. Saved records are not recomputed from common parameters on every read. When movement times or train type change, the backend updates occupations that were not manually edited and retains explicitly edited absolute Cell times.

Recalculate Cell occupation times uses the database's latest movement times, train types, routes, and parameters to rebuild every occupation in the current plan. It overwrites manual Cell times, clears legacy movement-level offsets and undo history, and leaves movement start/end times and source process snapshots unchanged. Calculation or write failure rolls back the whole operation.

Editing a process train's Movement or Cell does not rewrite its complete process snapshot. The next solve still restores event references, duration bounds, and candidate routes from that snapshot. Cell overrides apply only to matching routes and Cells. To change process definitions, edit the source and regenerate the required trains.

## The two plan charts

Both chart toolbars provide View station layout. It opens a panel at the bottom right showing all actual routes of the trains selected in the current chart. Click trains to select multiple, click again to deselect, and click blank space to clear. In the occupancy chart, all blocks of a selected train are marked together; dragging to edit does not toggle selection. Switching charts follows that chart's selection, and the panel can be closed and reopened.

The panel colors routes by train. Drag its title bar to move it, or drag any edge or corner to resize it; the window stays within the browser viewport. Press Esc during a gesture to restore its previous bounds. Focus the title bar or resize handles and use arrow keys for small adjustments; Shift increases the step. Click Free zoom and draw a rectangle in the station layout. This manual view is retained when selecting trains, moving or resizing the panel; click Fit to restore automatic fitting. When selected routes have overlapping actual occupation intervals on the same Cell, the circuit is highlighted red and the details list both trains, routes, circuit, and overlap times. Touching time boundaries or spatial overlap alone do not count. Detection includes different movements of the same train and direct interruption circuits, uses only the current plan's supplied occupation times, and does not infer missing data. Unselected trains are excluded from this panel's conflict detection. Switching instances, schemes, or plans clears selection.

Every interface using the shared 2D station diagram supports mouse navigation: layout editing, route design, calculation parameters, the operation-plan route picker, 2D simulation, and the plan, occupancy and traction floating windows. Point inside the diagram and scroll up to enlarge or down to shrink. Both current axis scales are multiplied by the same factor while the station point under the pointer stays fixed. Hold the right button and drag to pan with the pointer without changing scale; release, press Escape or switch windows to finish. Browser context menus are suppressed in the diagram. Panning can extend beyond the original canvas edges while retaining all station content. Unequal X/Y scales from rectangle zoom are preserved, and toolbar scale values stay synchronized. Navigation does not edit layout data or selection. In floating windows, train or route selection and resizing retain this manual view; Fit restores the full layout.

### Occupation plan chart

The Gantt chart has Cell rows and a time axis and reads backend occupation times directly. Cells associated with named tracks use teal markings and a pale green background; other cells use gray-blue markings. Classification uses actual Link references and nonempty track names.

- Drag a block horizontally or drag an endpoint to edit only that Cell's absolute occupation times, without moving the entire movement or other Cells.
- Drag a dwelling block vertically to change track. The target Cell must identify one unambiguous named track with a real dwelling route and all necessary associated routes.
- Saving uses a batch request containing original records. A concurrent edit or write failure restores the entire change. Esc cancels the current drag.
- Fit, X/Y scaling, and refresh follow the same interaction used by calculation parameters and simulation occupation charts.

### Station plan chart

The station plan chart uses nodes/named tracks on the vertical axis and shows each Movement's actual endpoints and times. Named tracks can collapse into one row; double-click the track name to expand its two endpoints. Display elements and their order are saved per plan. Nodes currently used by movements remain available in the chart.

Through movements follow the selected route's actual named tracks. A collapsed track shows a horizontal segment; an expanded track connects its two endpoints in travel order, with entry and exit legs attached. Existing charts showing both boundaries of a through movement automatically include its traversed tracks, and report exports use the same drawing. Intermediate bends are placed at equally spaced route-node positions between the movement's start and end times. They indicate the traversed track, not additional measured event times or resource occupancy. Only the original movement endpoints remain editable, and no dwelling movement is added.

Thin lines for process trains follow saved event precedences: solid for exact intervals, dashed for minimum intervals. Ordinary trains use movement order. Choose straight or orthogonal lines, and color by source process, route type, or train type. The operation-time toggle shows the units digit of event minutes; seconds are not rounded up.

1. Click lines to select multiple trains. Esc or empty space clears selection.
2. Dragging a start handle normally shifts both movement endpoints and subsequent movements. Dragging an end handle shifts that end and subsequent movements. For this action, subsequent means movement record order.
3. Exactly coincident handles of the same train at the start of the action move together. Hold Ctrl to move only the current endpoint. Arrow keys allow fine adjustment.
4. Double-click a handle to align related events through exact precedences and propagate changes through directed event relationships. Contradictory changes cancel the action.
5. Right-click a dwelling handle to switch between passing and stopping. Converting a pass to a stop adds two minutes by default; the reverse aligns both ends to the earlier time.
6. Drag a dwelling segment vertically to change track. Process trains propagate changes through their shared anchors. Missing any required matching route cancels the whole action; movement times are retained.

Graphical editing is not a complete process solver. Check minimum durations, precedences, and resource conflicts before using the plan for conclusions. Hovering over an activity shows conflicts derived from actual overlapping Cell intervals even when conflict highlighting is disabled.

A batch adjustment is one save and one undo action. Ctrl+Z/Ctrl+Y retain up to 20 actions; switching plans, reopening the page, or external data changes clears history. Text inputs handle their own shortcuts. Track changes regenerate occupations; undo restores the original routes and manual times.

## Solving and saturated plans

Start the separate CapacityAgent and connect it to the current service. The browser submits and displays jobs; the Agent handles communication, scheduling, and resource monitoring. The Agent directly invokes the mixed-integer model and OR-Tools in `SwitchYard.CapacitySolver` in its own process, preferring SCIP and falling back to CBC if unavailable.

The left sidebar lists tasks for the selected instance and defaults to one quarter of the width. Drag the vertical divider to resize it, or double-click to reset. The right side contains configuration, task information, and request/result JSON tabs. Historical tasks show their saved configuration and original input. JSON supports syntax coloring, per-node folding, expand/collapse all, and copying.

1. In Operation plan, select a plan and click Model solving in the toolbar. This switches to Model solving and creates a persisted draft with the current instance, station scheme, and source plan selected. New solve task in the solve sidebar also creates a draft immediately, even without an Agent connection or a solve. New task IDs use Snowflake and are transmitted as strings. The default name is 求解任务yyyyMMddHHmmss using China time and is editable. Names, schemes, plans, Agents, solvers, solver parameters, and request JSON are saved automatically and restored when reopening the draft.
2. Select a scheme, operation plan, and Agent, then choose one of that Agent's registered solvers in the main Solver dropdown. The lamp reflects the Agent state; connection management shows connections and resources. Generate and inspect the input scope, trains, route candidates, and offsets.
3. After choosing a solver, expand the initially collapsed Solver parameters to set the time limit (1–86,400 seconds), thread count (1–128), early/late shift tolerances (0–172,800 seconds each), and objective. Parameters persist with the draft even before input generation and restore when reopening it. Input generation and regeneration use the form values, and existing request JSON stays synchronized. Actual threads also depend on the Agent CPU allocation. Start solving waits for the draft to finish saving and starts that same task, preserving its ID, name, and creation time. Drafts use no Agent slots and can be deleted directly.
4. Check both `hasSolution` and `status`. The first validated feasible result creates an operation plan named after the task and preserves the input train numbers. Once the task finishes, select **Solve again** in its configuration panel to rerun it with the original input. Each successful run replaces the task's result JSON and updates the same result plan. Select **View plan** to open its updated chart.
5. The preset dropdown and former solve button have been removed from Operation plan. Model solving is the shared entry for task management. Each draft retains its own scheme and plan; choosing another station elsewhere does not rewrite an open draft.

Each compact task row shows only its name, Agent, submission time, and numeric percentage; manage the selected task in the information panel. Progress updates every second as elapsed solve time / the task time limit. Drafts and queued tasks show 0%, successful tasks show 100% even when finishing early, and failed or cancelled tasks freeze at their end time. Reaching the limit also shows 100%; use task status to determine whether execution has ended.

The current model version is **2.3.0**. Process location/anchor semantics require 2.2.0, exact precedences require 2.3.0, and fractional occupation offsets require at least 2.1.0. Use the current 2.3.0 Agent when combining these features. Input JSON may show `minimumModelVersion` as 2.1.0 when fractional offsets are present, but before dispatch the service also inspects the complete process and exact precedences and enforces the higher 2.2.0/2.3.0 requirement. That field alone does not establish compatibility.

Defaults are 50,400 seconds for each shift tolerance, a 3,600-second limit, 12 threads, and `min-end-time`. Agent CPU allocation can further limit actual threads.

| Objective | Quantity minimized |
| --- | --- |
| `min-end-time` | Sum of movement end times |
| `min-duration` | Sum of movement durations |
| `min-start-and-end` | Sum of movement start and end times |

Ordinary trains use adjacent movement sequencing and route connections, with movement variables limited to one day. Process trains use event graphs, duration bounds, fixed events, exact/minimum precedences, shared locations, and anchors, within a maximum seven-day horizon. Different trains using the same Cell must have nonoverlapping occupations. This conflict logic skips movements of the same train; it is not a complete detector for all resource conflicts within one train.

Solve jobs, original inputs, progress, and results are persisted in the capacity database's `capacitysolvejob` table, created automatically on first use. Closing or refreshing the browser or switching instances does not stop a solve. Reopening Model solving loads the task manager with active tasks first. Filter, paginate, reopen historical tasks, inspect original inputs, and download results. The list, status filters, counts, and pagination are scoped to the selected calculation instance. Users manage their own tasks; administrators can manage all users' tasks within that instance. With no instance selected, no tasks are shown. Switching instances clears previous task details and input previews and loads the new instance's list.

Cancellation first changes the status to Cancelling. The task becomes Cancelled and releases its slot only after CapacityAgent interrupts the solve and acknowledges the request. Offline cancellation requests are retained and resent on reconnection or status reports. Completed, failed and cancelled tasks can all run again under the original task ID. Progress and logs start over when the next run is accepted. If that run fails or is cancelled, the last successfully saved result remains available. Deleting a task removes its input, result and logs. Generated operation plans remain available. Update CapacityAgent along with the API to enable cancellation.

Newly dispatched tasks show Awaiting receipt until the Agent confirms acceptance; the confirmation time is retained. Offline tasks show Agent offline / Waiting for recovery while preserving the lifecycle and last progress. Reconnection reconciles tasks and replays cancellation requests. The API restores task records from its database. The Agent atomically writes completed results to `data/pending-results/<scope>/` before delivery and removes them only after Service acknowledgement, retrying idempotently if the acknowledgement is lost. On Agent restart, the disk outbox is restored before registration so completed results can be delivered without recomputation. `stateDirectory` overrides the root; preserve it, the Service URL, and Agent identity during upgrades. Running solvers remain in memory and cannot resume from checkpoints after Agent exit; missing jobs fail during reconciliation and can be retried. Coordination currently targets one API process.

Before dispatch, the Service persists source trains, movements and process snapshots. Results map by input train and movement IDs, preserving train numbers (including leading zeros), train attributes and process relationships while applying returned times, chosen routes, cell occupations and event times. Inputs also carry `trainNumber`, so source edits during solving cannot relabel the result plan. The result and operation plan are saved in a single transaction. Subsequent successful solves update that plan in place. Plan lists refresh automatically, and replays after a service restart use the same task. The task shows an error if the result is infeasible, contains missing or duplicate trains or movements, uses invalid routes, or fails to save. The solver schedules the trains supplied in the input plan.

`totalOccupationTimeSeconds` is the greatest occupation end time. `capacityValue = trainCount × 64800 / greatest occupation end seconds`, or 0 when that denominator is nonpositive. This measure depends on the plan's time origin and is neither a maximum station capacity nor the bottleneck measure below.

## Capacity analysis and reports

In **Results analysis**, choose a station scheme, an operation plan and a time window. Use the left menu to switch views. The default is the first plan day in 60-minute buckets. A window can cover up to seven days. The step is a whole number of minutes from 1 to 1,440, with up to 2,016 buckets per request. The window includes its start and excludes its end. A shorter final bucket uses its actual duration.

| View | How to read it |
| --- | --- |
| Train counts | Trains are grouped by the source template recorded in their process snapshots. Trains without a template appear separately. The table distinguishes plan totals, trains inside the window and trains with no scheduled start. Each train counts once in the distribution, in the bucket containing the start of its first movement. A route use counts when a movement using that route starts inside the window. |
| Resource utilization | The station diagram colors track circuits and switches by utilization. Circuit occupation includes indirect blocking recorded in the plan. Switch occupation is estimated from the movement times of routes traversing the switch. Overlapping intervals for one resource count once. |
| Bottleneck analysis | Select a track circuit to see its utilization by time bucket. Each bar shows occupied seconds divided by the duration of that bucket. Change the step to locate shorter peaks. |
| Plan comparison | Select 2 to 12 operation plans from one or several station schemes within the same instance. The server compares route use and resource utilization under the same window and step. Mean train throughput is the number of trains starting their first movement inside that window divided by its duration in hours. |

Drag the two handles on the single spectrum above the resource utilization map to choose their colors. Enter a distinct utilization percentage from 0% to 100% for each handle. The left handle stays to the left of the right handle. For example, with thresholds of 30% on the left and 70% on the right, values below 30% use the left color, values above 70% use the right color, and 50% uses the color halfway between the handles. Assign the higher percentage to the left handle to reverse the mapping. Track circuits, switches and resource details update together. Missing measurements stay gray. The station diagram initially occupies about one third of the viewport height. Resource details fill the space below it. Drag the divider to resize the panes or double-click it to restore the default proportion.

Inside **Operation plan**, the occupation table, bottleneck analysis and category summary use a statistical period `T` and an allowance for unused time `α`. Set both before calculating.

```text
K(Cell) = nonfixed occupation seconds / [(1 − α) × (T − fixed occupation seconds)]
Route bottleneck = the related Cell with the greatest K
Estimated route capacity = route operation count / bottleneck K
```

This sums individual occupation durations; it is not the busy fraction obtained by merging overlapping time intervals. Missing valid denominators or utilization values do not imply unlimited capacity. Categories aggregate their assigned routes; routes assigned to multiple categories prevent simple addition into a station total.

Analysis snapshots and display settings can be saved. Recalculate after changing the plan and distinguish historical snapshots from current data. The station plan toolbar exports a Word capacity report covering processes, plan charts, occupations, bottlenecks, and categories, retaining current chart settings. It uses all supplied data regardless of search filters or train selection and identifies historical snapshots. Report prose is currently Chinese; selecting the English interface does not generate an English report.

## 2D and 3D simulation

In Simulation, select a scheme, plan, and trains. Switching between 2D and 3D preserves progress, speed, movement sequence, Gantt settings, and single-train/all-train scope. Leaving the tab pauses playback. Default speed is 60×; play, pause, reset, or scrub the time slider.

Concurrent activities highlight separately: arrival red, departure blue, through cyan, locomotive green, and shunting yellow. Real dwelling routes use the plan's dwelling times; the train remains stationary at the track center while an early-locking departure route can appear simultaneously. The 3D view offers vehicle, display-scale, label, and occupation options.

Replay displays existing timing and paths; it does not solve or repair conflicts. Check the plan, real routes, Cell times, topology, and nodes before refreshing an incomplete display.

## Traction calculation

View station layout in the toolbar opens the same floating station window, highlighting the current calculation route and continuation in different colors. Drag its title bar to move it or any edge or corner to resize it; fit and rectangle zoom are available. Manual zoom is retained when routes change, and refreshing reloads the latest station geometry. The window can be closed and reopened and is hidden when leaving the traction module. Viewing or adjusting this window does not trigger a traction calculation.

This section's through-route rules describe the implementation as of 2026-10-30. Open Traction in the capacity workspace, retain the current instance and station scheme, and select a saved route. Arrival stops at the endpoint; departure starts at rest. A standalone Through route selects through running without requiring a continuation. Through runs can also join a second route whose start node matches the first route's end node. Through calculations add an entry braking reserve like arrivals and a first departure section like departures; their lengths are accounted for separately, and a zero departure-section length adds nothing. Single and batch calculation, persistence and copying share this behavior. Shunting uses the original route without an entry braking reserve or first departure section; both desired boundary speeds default to zero and remain editable. Entry and exit speeds are desired upper bounds; vehicle and line limits, braking, traction and stops may lower the actual values. The run summary shows the calculated entry and exit speeds.

The toolbar uses small, labeled station and route selectors, followed by a single-line run summary. The summary, speed-position chart and occupancy chart fill the workspace. Drag the line between the charts to change their heights, or focus it and use the up/down arrow keys; double-click to restore equal heights. Each area scrolls independently. Use the Track circuit occupancy details toolbar button to open the circuit timing table in a dialog. The Relative occupancy start and Relative occupancy end columns preview the exact integer-second values that will be saved. Circuits still beneath a terminally stopped train end occupancy at first terminal arrival; their end offsets are that time minus each route’s end reference. Undetermined values show an em dash. Route IDs distinguish offsets for consecutive routes. The speed chart status bar always keeps a fixed height, showing placeholders when no position is selected.

The upper dark chart shows the current line speed limits, the last calculated running speed, and route-bound turnouts, curves and signals. Turnout numbers have a prefix; signals show only their own names. Insulation markers are omitted from this chart. Track circuit extents and names appear on the position axis. The braking reserve is labelled “Approach distance”, using the same range-marker style as the first departure section. Show outside station is enabled by default. Turning it off hides the approach before the station entrance in both charts and expands the station route across the position axis, retaining original position and time coordinates. The switch changes only the view and does not calculate. The lower chart uses the same position coordinates for head/tail passage and track-circuit occupation. Occupancy runs from head entry to tail exit; a separate red rectangle spans the time from tail exit to release, with the same circuit width. No red rectangle is drawn for zero release delay or unknown timing. Move the pointer or use arrow keys to inspect both charts; use the timing details button to open exact values in a dialog. Circuits still beneath a train at its terminal stop end occupancy at first arrival, excluding terminal dwell and extra release delay; physical tail-clearance and joint-release events may remain unknown. If a route endpoint remains inside a circuit, the actual boundary lies beyond the calculation range and its entry or clearance time remains unknown; shading covers only the known spatial range. Continuations that immediately reverse over the same link are rejected.

Click the permitted-speed line to enter editing, then double-click the line to insert an anchor at the existing limit. Drag an anchor to adjust its position and speed. Right-click an anchor for the delete menu, or press Delete on a selected anchor. Escape or clicking elsewhere in the charts exits editing and hides the handles and menu. No editing buttons or numeric input toolbar are shown. The 0 m origin remains fixed in position, with an editable limit. Each anchor applies from its position up to the next anchor, or the route end. Edits synchronize with the section table and save as individual database rows for the current set and route. They never trigger calculation: running-speed and occupancy results remain unchanged until Calculate is clicked. The limit curve can also be edited before the first calculation.

The Calculation set selector switches between independent inputs and results within the same station; the selection is saved in the database. Manage supports new sets, copies including saved results, renaming and deletion. New sets have no result until Calculate or Batch calculate is clicked. Each set can contain many route results. Every primary route and optional continuation pair keeps its train selection, signalling, stops and line inputs. Train definitions share one project-wide library. Calculate replaces only that route record. Switching routes restores their own inputs and results. Route results lists all records in the current set and supports viewing, switching and deleting individual records. Set management shows route/result counts; copying a set includes every route. Keep 1–100 uniquely named sets; existing single-set data migrates into Default calculation set.

The Batch calculate tab in Route results lists all station routes, including routes without a result, and saved continuation pairs. Search, filter and select routes, then click a row to edit its train, movement, desired speeds, extensions, signalling, line and stop inputs. Set selected parameters applies only the checked groups. Existing routes retain their own inputs; new routes start with current workspace defaults and movement-specific endpoint speeds. Batch calculate saves and calculates each selected route in sequence, with progress and individual status. A failure leaves its previous result intact and continues with the remaining routes. Edit or reload failed inputs and retry failed items. Stop after current route waits for its commit and preserves completed results. The current workspace route remains selected. Circuit offsets are still written separately through Update calculation parameters.

Saved results also supports selecting current calculated records and a target calculation parameter set, then applying their operation times and circuit occupancy offsets with Apply to calculation parameters. Standalone through results apply to that route; continuation results include both routes. Uncalculated or pending records must be calculated first. Inputs, saved versions and current station geometry are checked before any write; incomplete circuit times retain their existing values. If all circuit times are unknown, only the known operation time is applied. Matching duplicate route parameters are applied once; conflicting results for the same route require selecting one corresponding combination. The completion message lists applied routes and circuit counts and reports partial failures.

All stations, calculation sets and routes within a project share one train library, managed through Manage project train parameters, with up to 1000 presets. Routes keep independent train selections. Physical changes mark results using that train as pending while retaining their saved curves; renaming alone does not invalidate results. Legacy libraries merge identical definitions and preserve divergent same-name variants and route selections. Batch calculation uses the same library.

The Train section selects a short passenger, long passenger or freight example preset and summarizes its basic parameters. Manage train parameters opens one dialog to add, edit or delete presets, including name, length, mass, maximum speed, rotating mass coefficient γ, and the traction, service-braking and resistance tables. Enter γ directly from 0 to 2: for example, 0.1 means an effective inertial mass of 1.1 times the train mass. Existing multipliers are displayed as coefficients, so a stored 1.08 appears as 0.08 without changing its physical meaning. Keep at least one preset. All three characteristics use editable speed–force points. Constant service force and Davis A/B/C inputs remain as table generators: Generate and replace table samples every 10 km/h through maximum speed. Calculations interpolate the stored points; editing generator inputs does not replace existing table data. Edits remain drafts until saved; Cancel leaves the calculation unchanged. Saving applies the selected preset; click Calculate to recalculate. Train definitions are saved once per project (instance); each route independently saves its chosen train. Other calculation inputs save automatically; Save to database retries or saves explicitly. When no database workspace exists, existing browser presets and parameters migrate once after a successful database write. Database data takes precedence on later visits. All three initial presets are editable examples, not real vehicle specifications. Edit gradients, limits and extra resistance opens the separate line table. Line edits apply immediately and save automatically to the database. Force is in kN, mass in t and speed in km/h; resistance is R=A+Bv+Cv². Traction speeds start at zero and strictly increase; forces are nonnegative and nonincreasing, interpolate linearly, and remain at the final force beyond the last point. Route setting, reaction and release delay are in seconds: time zero is the route request, head entry is setting plus reaction, and release delay follows tail passage.

Signal times in both the route editor and batch editor apply when confirmed with Enter or by leaving the input. Decimals and zero are supported. Clearing an input and leaving it restores its previous value; temporary empty values are never saved.

Project train parameters provides Download Excel template and Import Excel. The template has three sheets named 牵引特性 (traction), 制动特性 (braking) and 阻力特性 (resistance). Columns A and B contain speed in km/h and the corresponding force in kN; keep row 1 as the header and enter values from row 2. Each sheet requires 1–128 points with speeds starting at zero and strictly increasing, nonnegative forces, and nonincreasing traction force. Decimals, zero and blank rows are supported; paste formula results as values before importing. Selecting an `.xlsx` file up to 2 MB automatically validates all three sheets before replacing the selected train's three characteristic tables, preserving its name, basic parameters and other trains. Errors identify the sheet and row and leave existing data intact. Imported values remain editable drafts until Save to project; Cancel does not commit them.

Distance uses supplied link lengthM extensions first, then declared file units and display transforms. If units are absent, explicitly enable and calibrate the manual metres-per-drawing-unit scale. Geometric lengths replace curve tangents with arc lengths. The initial scale of 1 does not establish surveyed metres. Missing speed limits use an editable default and missing gradients assume level track. Each link can override speed and gradient; positive gradient is uphill in the travel direction. Equipment types do not automatically determine turnout or curve speed limits; enter limits from line data.

The calculation uses spatial discretization, a backward braking envelope and forward traction integration. The default step is 2 m, with speed-limit, device and tail-clearance boundaries inserted. Speed-dependent force points interpolate linearly; force balance includes quadratic resistance, gradient and rotating mass. Gradient is weighted over a uniformly distributed train mass. Acceleration beyond a low-speed section waits for the complete train to clear it. Tail passage at x is head passage at x plus train length, with interval time inverted from acceleration. Departure/through runs integrate motion within the first departure section; tail clearance beyond the calculated range assumes constant final speed and is identified in the assumptions; the first gradient extends upstream. Adhesion, variable wind drag, brake propagation/build-up, signal enforcement curves and actual off-route motion are outside this model.

Page load and refresh read the saved database result. Editing inputs does not calculate. Calculate and Batch calculate submit new runs and replace each stored result after a successful commit; errors retain the previous plot. Selected consecutive routes, train presets and traction nodes, signal parameters, stops, distance settings and section overrides are stored in normalized database tables per instance and scheme. Each route record within a traction calculation set retains its latest complete calculation input and result, including speed samples, devices, joint times, circuit occupancy and warnings. Reload restores the saved result even when its inputs are older. Changed inputs show a pending marker; running-speed and occupancy charts and exports use the saved snapshot while the limit curve shows the current edits, and occupancy updates require matching current inputs. Revisions prevent concurrent pages from silently overwriting one another, and transactions keep prior data intact when a write fails. No traction JSON document is stored in a database column; see [relational storage](../zh-CN/traction-database.md). Export speed samples as CSV or the full parameters, profile, assumptions and timing record as JSON. In the occupancy dialog, select the parameter set shared with Calculation parameters and click Update calculation parameters to save public circuit occupancy offsets for the selected route and its continuation. For arrival and through calculations, route start is the first head arrival at the station route entrance, and route end is the first head arrival at the route destination. Each traversed circuit's start offset is its earliest reservation time (the green route-setting rectangle begins at zero) minus route start, including setting, reaction and approach time. Its end offset is release time minus route end. In every movement mode, circuits still beneath the train at its terminal stop end their reservation at first terminal arrival, including circuits clipped by the route end. The end offset is that stop time minus each route’s own end reference; it is zero when the two coincide. Charts, totals, summaries, details and parameter transfers share this rule, excluding terminal dwell and extra release delay while preserving saved physical clearance events. Departure calculations retain physical circuit entry relative to departure from the route origin. Through reservations include setting, reaction and braking approach; a continuation uses departure after connection dwell as its own start reference. The first departure section participates in clearance and release calculations without creating a fictitious station Cell parameter. Offsets are stored in integer seconds: start rounds down and a known release offset rounds up. Circuits with an undetermined occupancy state and other existing rows retain their values. Interruption circuits follow the existing parameter default rules. The Calculation parameters page refreshes the matching set and route after saving. Existing plan occupations and simulation timing are not recalculated. Consecutive routes save one at a time; partial failure reports completed routes and remaining failures so the update can be retried.

For arrival and through results, yellow rectangles in the track circuit occupancy plot show approaching time: all circuits share the instant when the head first enters the full calculated route’s braking-distance range, and each interval ends at head entry into its own circuit. The rectangles have aligned top edges and each spans its circuit on the position axis; hover shows both times and duration. Green route-setting and gray reaction-time rectangles precede the yellow interval, using signal settings saved with the calculation. The three intervals are contiguous. Rendering interpolates the saved run using its saved braking distance and does not trigger recalculation.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Empty lists or disabled actions | Check instance status, permissions, and scheme/plan selection |
| No dwelling candidate or track change fails | Create actual dwelling routes and check types and associated arrival/departure/shunting routes |
| Changed parameters do not change occupations | Saved Cell times are retained; use recalculation after reviewing its overwrite effect |
| The next solve returns to an older reference | Movement editing and process snapshots are separate; check the source and snapshot |
| Agent unavailable | Check connection, authorization, slots, remaining CPU quota, and model version; memory does not restrict submission |
| No feasible solution | Check tolerances, durations, exact precedences, route candidates, anchors, and offsets |
| Simulation unchanged after solving | Use View plan in task information to open the generated plan chart |
| Utilization differs from the Operation plan report | Check the window. Results analysis measures occupied time. The report adjusts for fixed work and its allowance coefficient. |

## Further reading

- [Four models for railway station capacity (Chinese)](../../doc/capacity-solver-models.zh-CN.md) describes each solver’s objective and constraints and uses a two-train example to derive the capacity estimate. A [Word edition](../assets/capacity/capacity-solver-models.zh-CN.docx) is also available.
- [Preserved capacity guide](../archive/guides/Capacity.md): historical instructions; this chapter updates its 2.0.0 model claim and some older chart/read-only descriptions.
- [Preserved operation-process guide](../archive/guides/operation-process.md): detailed graphical operations, Cell persistence, and API behavior.
- [CapacityAgent guide](../archive/development/capacity-agent.md): installation, authentication, resources, and execution.
- [Station layout module](../archive/development/station-layout.md): reusable editor integration.
- Implementation: [Operation plan page](../../switchyard-vue/src/capacity/OperationPlan.vue), [input builder](../../SwitchYard.WebApi/SwitchYard.Service/Services/StationCapacityInputBuilder.cs), and [solver model](../../SwitchYard.WebApi/SwitchYard.CapacitySolver/Solvers/MIPCapacitySolver.cs).
