# API and data reference

[Documentation](README.md) · [中文](../zh-CN/10-api-data-reference.md)

Use this chapter when integrating a client, maintaining data, or diagnosing API failures. The [API inventory](appendix-api-routes.md) provides a route index; current request fields and methods are defined by the linked DTOs and controller signatures. In Development, `/swagger` exposes the running service's OpenAPI description. Swagger is not enabled by default in Production.

## Addresses and protocols

Set frontend `VITE_API_BASE_URL` to the API root, such as `http://localhost:7297`, without adding a universal `/api` suffix. Authentication and agent endpoints use `/api/...`; hump, station layout, operation plan, process, and course endpoints use their own prefixes. Scope identifiers such as `instanceID` and `stationSchemeID` must refer to business objects accessible to the authenticated user.

Default JSON serialization uses camelCase. Depending on whether a DTO declares `InstanceID` or `InstanceId`, an output key may be `instanceID` or `instanceId`; do not rewrite all returned keys into a single spelling. Some legacy endpoints return strings or raw JSON rather than a uniform `{ data, code }` envelope. Course file endpoints stream binary data. Uploads use `multipart/form-data`.

The hump controller uses `[controller]/[action]` routing. An attribute's `Name` is only its route name: `[HttpPost(Name = "ExecuteCalculation")]` actually maps to `/Hump/ExecuteEnergyHeightCalculation`. Station layout `GetJson` is a **POST**, so do not infer the HTTP method from an action's name.

## Authentication and authorization

### Login and sessions

The web client hashes a password with SHA-256 and sends its hexadecimal representation. The server verifies stored password data using Argon2id. Follow the same convention when integrating the ordinary login endpoint. Deploy HTTPS for transport: the password digest itself is a reusable login credential.

```http
POST /api/Auth/login
Content-Type: application/json

{
  "username": "<existing-username>",
  "password": "<SHA256_HEX_OF_PASSWORD>"
}
```

A successful response contains `token`, `tokenType`, `expiresIn`, `refreshToken`, `refreshTokenExpiresIn`, `userID`, `name`, `role`, and `mustChangePassword`. Subsequent business requests use:

```http
Authorization: Bearer <token>
```

`POST /api/Auth/refresh` accepts `{ "refreshToken": "<refresh-token>" }` and returns a new access token and a rotated refresh token. Replace both in the client. `POST /api/Auth/logout` uses the same request shape to revoke the refresh token. Do not repeatedly retry expired, disabled, or already rotated credentials.

Login, refresh, and agent authentication use the `auth` policy, allowing five requests per minute per remote IP. Registration uses `register`, allowing three requests per ten minutes. Controller attributes determine which actions use each policy; exceeding a limit returns 429. Reverse proxy settings affect the client IP observed by the service.

### Access scope

| API family | Authorization |
| --- | --- |
| `/api/Auth/login`, `refresh`, `logout`, `createuser` | No existing JWT required; credentials, tokens, or registration data are still validated |
| `/api/Auth/userinfo`, `changepassword` | JWT required |
| `/api/Admin/...` | `Admin` role required |
| `/Hump/...` | JWT; owners, shared users and administrators can read/write instance data; only owners/admins can delete whole instances, transfer ownership or manage sharing |
| `/Capacity/...`, `/StationLayout/...`, `/OperationPlan/...`, `/OperationProcess/...` | JWT and instance/scheme scope validation; identifiers cannot be combined across scopes |
| `/SketchLayout/schemes...` | Each request checks the active user and current role in HumpDatabase; owners, shared users and admins can read/write/analyze; whole-scheme deletion, ownership and sharing changes require owner/admin access |
| `/Course/...`, `/api/System/version` | Anonymous access allowed |
| `/api/capacity-agents/...` | Authentication validates an account; other endpoints require JWT and apply agent access rules or job ownership checks |
| `/hubs/capacity-agent` | Dedicated `CapacityAgent` authorization policy; a browser login token is not an agent token |

Authorization is not identical across modules. Sketch checks current account status on every request, while older endpoints also rely on JWT claims. Hiding frontend controls does not replace server authorization.

## API families and contracts

| Family | Main purpose | Field definitions and implementation |
| --- | --- | --- |
| Auth / Admin | Login, refresh, registration, profile, user import, and administration | [Authentication models](../../SwitchYard.WebApi/SwitchYard.Service/Models), [AuthController](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs), [AdminController](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs) |
| Hump | Instances, rolling lines, planar and vertical layouts, wagons, conditions, calculations, and headway checks | [Hump models](../../SwitchYard.WebApi/SwitchYard.Hump), [HumpController](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs) |
| Capacity | Create, read, update, delete, and copy capacity instances | [CapacityInstance](../../SwitchYard.WebApi/SwitchYard.Capacity/Database/CapacityInstance.cs) |
| StationLayout | Schemes, JSON, repair, DWG, routes, dwelling routes, and timing | [Layout requests](../../SwitchYard.WebApi/SwitchYard.Capacity/StationLayout/StationLayoutRequests.cs), [module contracts](../../SwitchYard.StationLayout/backend) |
| OperationPlan | Plans, trains, movements, batch edits, occupancy import/recalculation, charts, and analysis persistence | [Controller](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs), [occupancy import models](../../SwitchYard.WebApi/SwitchYard.Service/Models/CellOccupancyImportModels.cs) |
| OperationProcess | Templates, catalog, activity/event entities, and revision control | [Process models](../../SwitchYard.WebApi/SwitchYard.Service/Models/OperationProcessModels.cs), [process controller](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs) |
| CapacityAgents | Available agents, presets, solve inputs, jobs, and saturated plans | [Shared agent contracts](../../SwitchYard.WebApi/SwitchYard.Capacity/Contracts/CapacityAgentContracts.cs) |
| SketchLayout | Scheme document CRUD and analysis of the saved revision | [Sketch models](../../SwitchYard.WebApi/SwitchYard.SketchLayout/Models.cs), [validation rules](../../SwitchYard.WebApi/SwitchYard.SketchLayout/Validation.cs) |
| Course | Resource manifests and file streaming with range support | [CourseController](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CourseController.cs) |

Paged endpoints accept `pageNumber` and `pageSize`, defaulting to 1 and 10; the maximum page size is 100. User pagination also accepts `keyword`. Read totals from the paged responses of `GetInstancePage` or `/api/Admin/users/paged`; ordinary list endpoints do not implicitly paginate.

Profile, login and administrator user responses include nullable `displayName`. Registration, administrator creation/update and profile update accept it: up to 100 characters after trimming. On update, omission or `null` preserves the existing value; an empty string clears it. Display falls back to `name` / `username`; login and JWT names remain usernames. Hump and Capacity ownership/sharing store usernames, while SketchLayout stores user IDs and accepts usernames at its API boundary. Project lists return `ownerDisplayName`. `GET /Capacity/GetProjectMemberDetails?instanceID=...` returns `{ username, displayName }[]` and requires access to that project.

Project owners and administrators can add one user with `POST /Capacity/AddProjectMember` and `{ instanceID, username }`, or remove one with `DELETE /Capacity/RemoveProjectMember?instanceID=...&username=...`. Both return the current `{ username, displayName }[]` on success. Repeated operations do not duplicate entries or alter other members. Add accepts usernames only: an unknown account returns 404 with `code: "user_not_found"`; adding the project owner returns 400 with `code: "project_owner"`, since the owner already has access.

Use `PUT /Capacity/SetProjectOwner` with `{ instanceID, username }` to change ownership; only the current owner or an administrator may call it. The endpoint accepts exact usernames and returns 404 with `code: "user_not_found"` for an unknown account. Success returns the updated project including `ownerDisplayName`, `canManage` and `canDelete`. It changes only ownership and removes the new owner’s redundant membership; other project data and members are preserved. Submitting the current owner is idempotent.

### Hump and SketchLayout ownership and sharing

Members can read the shared-user list. Adding/removing members or transferring ownership requires the current owner or an administrator. User-facing labels use **display name (username)**; requests use the exact login username, with leading/trailing whitespace trimmed. User IDs and display names are not accepted as substitutes.

| Method and path | Input | Successful response |
| --- | --- | --- |
| `GET /Hump/GetProjectMemberDetails` | Query `instanceID` | Current `{ username, displayName }[]` |
| `POST /Hump/AddProjectMember` | `{ instanceID, username }` | Current `{ username, displayName }[]` |
| `DELETE /Hump/RemoveProjectMember` | Query `instanceID`, `username` | Current `{ username, displayName }[]` |
| `PUT /Hump/SetProjectOwner` | `{ instanceID, username }` | Updated instance with `owner`, `ownerDisplayName`, `canManage`, `canDelete` |
| `GET /SketchLayout/schemes/{id}/members` | Scheme ID in path | Current `{ username, displayName }[]` |
| `POST /SketchLayout/schemes/{id}/members` | `{ username }` | Current `{ username, displayName }[]` |
| `DELETE /SketchLayout/schemes/{id}/members` | Query `username` | Current `{ username, displayName }[]` |
| `PUT /SketchLayout/schemes/{id}/owner` | `{ username }` | Updated scheme summary with `ownerId`, `ownerName`, `ownerDisplayName`, `canManage`, `canDelete` |

Adding an unknown username or transferring to one returns 404 with `code: "user_not_found"`; adding the current owner returns 400 with `code: "project_owner"`. Adding an existing member and removing an already absent membership are idempotent and preserve other members. Hump removal can also clear a stale username after account deletion. SketchLayout removal resolves the username to a user ID, so an unknown account returns 404 with `code: "user_not_found"`.

Hump list responses and SketchLayout summaries/details expose `canManage` and `canDelete` for the current caller. Shared users can edit project data, run calculations/analysis and copy, but cannot delete the entire instance/scheme or change ownership/sharing. Revocation is checked by the server on subsequent operations; hiding controls alone is insufficient.

Owner changes preserve other project data and members, remove the new owner's redundant membership, and do not automatically retain the old owner as a member. Setting the current owner again is idempotent. The SketchLayout owner endpoint changes only `OwnerId` and `OwnerName`: it does not save `DocumentJson`, increment `revision`, or overwrite pending drawing edits. Both Hump and SketchLayout copies start without inherited shared users.

## Common request examples

Identifiers, tokens, and revisions below are placeholders. Read the relevant lists to obtain actual IDs and current revisions before making changes.

### Read capacity instances and a station document

```http
GET /Capacity/GetInstancePage?pageNumber=1&pageSize=10
Authorization: Bearer <token>
```

```http
GET /StationLayout/GetStationSchemes?instanceID=<instance-id>
Authorization: Bearer <token>
```

```http
POST /StationLayout/GetJson?instanceID=<instance-id>&stationSchemeID=<scheme-id>
Authorization: Bearer <token>
```

`GetJson` returns the station document. `SaveJson` accepts a `json` string, scope fields, and `expectedRevision`; `RepairJson` serves the repair workflow. The standalone module's Gateway helps handle these contracts consistently; see [development and integration](09-development-integration.md). Always pass an explicit instance and scheme for production business reads instead of relying on the legacy file fallback without an instance.

### Generate an initial plan from multiple processes

```http
POST /OperationPlan/GenerateTrainOperationPlanFromProcess
Authorization: Bearer <token>
Content-Type: application/json

{
  "instanceID": "<instance-id>",
  "stationSchemeID": "<scheme-id>",
  "operationPlanID": "<plan-id>",
  "processes": [
    { "processTemplateID": "<process-a>", "revision": 3, "trainCount": 2 },
    { "processTemplateID": "<process-b>", "revision": 1, "trainCount": 3 }
  ],
  "startTime": "08:00",
  "endTime": "09:00"
}
```

Processes with positive counts must exist and match the supplied revisions. A transaction writes trains, movements, and process snapshots for the batch; failure rolls back these business writes. There is no batch idempotency key: submitting the same successful request again creates another batch. If a response is lost, reload the plan before retrying. See [operation processes](05-operation-process.md) for constraints and count limits.

### Query results analysis

Post this body to `/OperationPlan/GetResultAnalysis` to analyze 07:00–09:00 on the first plan day in half-hour buckets.

```json
{"instanceId":"I","stationSchemeId":"S","operationPlanId":"P","startSeconds":25200,"endSeconds":32400,"stepMinutes":30}
```

`bins` contains the bucket boundaries in seconds. Both `templates[].counts` and `cells[].binPercentages` follow that order. To compare plans, post to `/OperationPlan/CompareResultAnalysis` with the same instance and time parameters and a `plans` array of `stationSchemeId` and `operationPlanId` pairs. Each `items[].summary` uses the same metrics as a single plan.

### Preview solver input

```http
POST /api/capacity-agents/preview-input
Authorization: Bearer <token>
Content-Type: application/json

{
  "instanceId": "<instance-id>",
  "stationSchemeId": "<scheme-id>",
  "operationPlanId": "<plan-id>"
}
```

The returned input includes a `stationLayout` base-data snapshot containing every record in the current instance and station scheme, without filtering by operation plan:

| Field | Contents |
| --- | --- |
| `stationSchemeId` | The layout's station scheme; records in the layout collections no longer repeat this field |
| `cells` | Cell data, excluding `instanceId`, `stationSchemeId`, and `extraProperties` |
| `routes` | Route data, including train types, node and link lists, interrupt Cells, tags, and endpoints; excludes `instanceId` and `stationSchemeId` |
| `calculationParameterSets.sets` | Parameter set IDs, names, and default flags; excludes `instanceId` and `stationSchemeId` |
| `calculationParameterSets.routeOccupations` | A dictionary keyed by `calculationParameterSetId`, with occupation-row arrays as values; rows exclude `instanceId`, `stationSchemeId`, and the repeated `calculationParameterSetId` |
| `routeOperationTimes` | Operation duration `operationTimeS` for each parameter set, route, and train type; excludes `instanceId` and `stationSchemeId` |
| `links`, `nodes` | Topology Link and Node data, excluding `instanceId`, `stationSchemeId`, and `extraProperties` |

Read occupation parameters from `stationLayout.calculationParameterSets.routeOccupations[parameterSetId]`; the layout no longer has a flat `routeOccupations` array. The dictionary key supplies the parameter set ID, which is not repeated in each row. Sets with no occupation rows have empty arrays. Legacy rows whose parameter set ID is `null` are grouped under the `default` key. If the scheme has no saved parameter sets yet, `sets` includes the effective `default` set supplied by the system.

Snapshot field names use camelCase. Retained fields preserve their database values, including `null` and original list strings. The existing top-level `routes` and `routeOccupations` remain the projections used by the solver, with occupation parameter set IDs taken from the dictionary keys. The snapshot supplies base data without adding solver constraints. The Agent also accepts the former parameter-set array for compatibility with saved job inputs. Retrying an older job with its original input does not add the current layout.

The top-level input also includes an `operationProcesses` array alongside `stationLayout`. It contains every saved operation process template in the current instance and station scheme (the template library uses `OperationPlanID = ''`), including templates unused by the current plan and incomplete drafts. Unsaved browser edits are not included. Templates do not repeat the instance, scheme, or plan identifiers.

| Fields within `operationProcesses` | Contents |
| --- | --- |
| `id`, `name`, `description`, `revision` | Template identity, name, description, and revision |
| `activities`, `events` | Complete activities and events, including candidate routes, selected resources, durations, and diagram positions |
| `precedences`, `anchors`, `routeAnchors` | Event ordering, anchors, and route-endpoint anchor associations |

Nested fields use camelCase, including `nodeId`, `automaticAnchorIds`, `dwellingActivityId`, `routeIds`, and `routeId`. Template times, durations, and precedence intervals remain in minutes; activity `x` and `y` retain their diagram coordinates. Event `nodeList` values are refreshed from current routes when read, matching the editor API. Older inputs without `operationProcesses` are read with an empty array.

Generated trains reference the current saved template in that array through `trains[].operationProcessId`. Duration bounds, fixed times, precedences, and anchor constraints use the latest template version. Each train carries the execution origin `processOriginSeconds` in seconds; `movements[].activityId` maps each movement to its template activity. Original event times are recovered from each movement's `originalStartSeconds`, `originalEndSeconds`, and start/end event IDs, without a `processEventTimes` dictionary. Standalone fixed events use the execution origin plus the template time; standalone events without a fixed time are determined by process constraints. Original times may violate subsequently edited constraints and are adjusted by the solver. Ordinary trains have no process reference. A deleted template or activities that no longer correspond one-to-one with existing movements require regenerating the operation plan.

New inputs omit `trains[].processConstraints`; the Solver invokes shared domain graph construction to reconstruct constraints from the reference. Legacy jobs containing that field remain readable, and older inputs' `processEventTimes` fields are ignored. Solver results retain `eventTimes`. Inputs with process references require model version `2.5.0` or later, so update CapacityAgent and its bundled Solver before using them. Inputs containing only ordinary trains continue to require `2.4.0`.

Movement fields `startLocationsByRoute` and `endLocationsByRoute` are keyed by candidate route ID, with each location in their lists represented as an object. `nodeId` identifies the node, `anchorId` the anchor, and `dwellingRouteId` the dwelling route selected for that anchor. Absent values are explicitly `null`. For example:

```json
{
  "startLocationsByRoute": {
    "R1": [{ "nodeId": "N1", "anchorId": null, "dwellingRouteId": null }]
  },
  "endLocationsByRoute": {
    "R1": [{ "nodeId": "N2", "anchorId": "A1", "dwellingRouteId": "D1" }]
  }
}
```

The former names `startLocationIdsByRoute` and `endLocationIdsByRoute` remain readable; output uses only the new names. Agent still accepts legacy encoded-array strings (such as `"[\"N1\",null,null]"`) and plain node strings in these lists. Serialization always writes objects; malformed encoded arrays are rejected. Inputs containing location objects also require model version `2.5.0` or later, even without a process reference.

Submit a generic job to `POST /api/capacity-agents/jobs` with `{ "agentId": "...", "modelId": "...", "input": { ... } }`. Successful acceptance returns 202 and a job object. Read status and results from `GET /api/capacity-agents/jobs/{jobId}`. The dedicated `saturated-plan-jobs` endpoint builds input from the scope and `presetId` and associates it with the new-plan persistence workflow; a generic job does not automatically perform that workflow.

For a draft or a finished task, post the current revision (for example, `{ "revision": 3 }`) to `POST /api/capacity-agents/jobs/{jobId}/start`. Acceptance returns 202 and the updated task under its original ID. An active task or a stale revision returns 409. The existing `POST /api/capacity-agents/jobs/{jobId}/retry` endpoint also reruns a finished task with its saved input.

### Shared capacity domain model

The current domain model lives in `SwitchYard.Capacity/Domain`, with public types in the `SwitchYard.Capacity` namespace. Object assembly belongs to the shared library's `CapacityProblem.Build(input)`, called directly by the Agent job handler. `SwitchYard.CapacitySolver` accepts the assembled `CapacityProblem` and returns a `StationCapacitySolveResult`; it neither parses JSON nor assembles the object graph. The Agent handles JSON only at the Service network boundary and passes assembled objects directly to the Solver without files or subprocesses. Routes, cells, links, nodes, and parameter sets share canonical entity instances; occupation records directly reference their `Route`, `Cell`, and `ParameterSet`. Original fields remain available through each entity's `Input` or `Layout`, and graph construction does not change the transport JSON.

`Train.OperationProcess` references the shared template, while `Train.Process` contains that train's execution graph. `Movement.Activity`, `StartEvent`, `EndEvent`, `CandidateRoutes`, and `RouteOptions` are object references. Locations link their `Node`, `Anchor`, and `DwellingRoute`. Template activities, events, and anchors resolve within their template; execution events, anchors, and locations remain isolated per train, with candidate locations additionally scoped by event. Solver constraints use these relationships; IDs remain at input resolution, solver variable keys, and result output boundaries.

Unreferenced drafts and missing layout metadata produce `problem.Issues` entries containing the source path, target type, and ID. Legacy inputs can supply basic entities through their solver projections. Missing required activities, events, anchors, or occupation parameters still fail explicitly. The payload contains no switch or signal definitions, so their IDs remain unresolved and are reported; train-type codes and tags remain values.

Types used to communicate with CapacityAgent are grouped in `SwitchYard.Capacity/Contracts`, including authentication, registration, resource status, solve commands, progress, results, and layout, parameter-set, process, and location input DTOs. Their JSON converters live in the same directory. Public names, the `SwitchYard.Capacity` namespace, and JSON formats remain unchanged.

Types mapped directly from database queries are grouped in `SwitchYard.Capacity/Database`, covering capacity instances, calculation parameter sets, layout rows, operation plans, and analysis results. The Service queries database rows and maps them to Agent input DTOs in `Contracts`; domain objects and graph-building logic live in `Domain`.

Other shared types are grouped by feature: `SwitchYard.Capacity/StationLayout` contains layout JSON, read/write requests, coordinate transforms, DWG import, route search, and calculation parameter-set requests. `SwitchYard.Capacity/OperationPlans` contains operation-plan API types, occupation data serialization and validation, and station-plan and resource-occupancy chart settings. All types retain the `SwitchYard.Capacity` namespace; the project file is the only file at the project root.

### Save and analyze a sketch scheme

1. Read the document and its `revision` with `GET /SketchLayout/schemes/{id}`.
2. Submit `{ "revision": <current-revision>, "document": { ...complete scheme... } }` to `PUT /SketchLayout/schemes/{id}`.
3. Update the client with the returned revision after a successful save.
4. Call `POST /SketchLayout/schemes/{id}/analysis` to analyze the server's saved document. It does not read unsaved browser edits.
5. Only the owner or an administrator can delete using `DELETE /SketchLayout/schemes/{id}?revision=<current-revision>`.

The Sketch controller request limit is 8 MiB; DWG import allows up to 20 MiB. A reverse proxy must also permit the corresponding request size; both limits apply.

<a id="process-agent-v1"></a>

## Operation process agent API v1

The generation endpoint reads the authorized scheme and returns the model output. The explicit compile endpoint remains available for callers that need validation.

| Entry point | Input | Result |
| --- | --- | --- |
| `GET /OperationProcess/AgentContext` | `instanceID`, `stationSchemeID`, optional `calculationParameterSetID` and `schemaVersion=1` | Returns `catalog`, `layout`, `routeTimings`, `parameterSets`, `references`, registered agent IDs, the default ID and `contextVersion`. |
| `POST /OperationProcess/GenerateDraft` | Scope, string `schemaVersion: "1"`, `description`, optional `allowMultiple`, `stationType`, `agentID`, `contextVersion` and string array `answers` | Retrieves applicable Markdown memories and runs the selected provider. Returns the actual provider in `agentID`, the call attempt count in `generationAttempts`, memory revisions and the generated draft or batch. One model call serves the entire request. |
| `POST /OperationProcess/PreviewAgentDraft` | Scope, version, optional parameter set and `contextVersion`, and the provider’s `intent` | Returns `processingMode: "asGenerated"`, the submitted intent, its name and an optional editable `template`. The client can draw activity relationships from `intent` when `template` is null. |
| `POST /OperationProcess/PreviewAgentBatchOutput` | Station scope, `schemaVersion`, original batch text in `rawOutput`, and optional `contextVersion` | Reads the supplied output and returns individual draft previews in order. Handles surplus closing braces after complete batch items. This read-only endpoint makes no model request. |
| `POST /OperationProcess/CompileAgentDraft` | Scope, version, optional parameter set and `contextVersion`, and the provider's `intent` | Explicitly compiles the intent and returns the compiler’s draft, questions, diagnostics and feasibility result. |
| `POST /OperationProcess/CheckFeasibility` | One drawable `template` and the selected `calculationParameterSetID` | The editor’s feasibility button calls this endpoint. It returns `status`, `summary`, `issues` and `schedule` among other fields. |
| `POST /OperationProcess/SaveGeneratedDrafts` | Authorized scope, a UUID `requestId` and `drafts` | Saves all results from the generation request to the scheme and returns `templates`. |
| `POST /OperationProcess/CreateTemplate` | User-approved `template` with `revision=0` | Saves the template, assigns persistent IDs and returns revision 1. Subsequent edits use the existing revision-checked update API. |

Send `Accept: application/x-ndjson; previews=1; reasoning=1` to receive draft previews and model reasoning during generation. Each `preview` identifies its one-based `itemIndex` and carries the generated `draft`. Append each `reasoningDelta` to its matching `requestNumber`. The terminal `result` contains the whole receipt. Disconnecting cancels generation.

With `allowMultiple: true`, `drafts` preserves the number and order of processes actually returned. An as-generated receipt and each draft carry `processingMode: "asGenerated"`. The intent is available for inspection, and `template` holds the editable projection when representable. The same entry carries DeepSeek’s original public output in `rawOutput`, including entries that cannot be drawn. The generation receipt contains no feasibility verdict or assignment.

When the final receipt contains multiple entries, the editor submits each returned `template` to `CheckFeasibility` once, in order, using the calculation parameter set selected for the batch. Each entry displays its own status and details. An entry without an editable template retains the original output and gives the reason the check could not run. These checks use the program’s solver without calling DeepSeek. The results are separate from the generation receipt, and `SaveGeneratedDrafts` still saves every original draft.

The layout contains node coordinates, surveyed X coordinates where available, named links and endpoints, cells, signals, route-end tags and per-route paths. To match left and right ends, compare the diagram coordinates (`layout.nodes[].x`) of the relevant throat nodes and check the route paths. Filter arrivals and departures independently using the station’s up/down designations. Use `catalog.routes[].id` for activity resources. Route operation times and cell occupation offsets in `routeTimings` use seconds for the selected parameter set. Intent durations, intervals and fixed event times use relative minutes. Send the `contextVersion` from the read operation to detect changes to the layout, routes, parameters or references. On HTTP 409, fetch and review the current context.

An external agent can submit the following request to `PreviewAgentDraft` to draw its intent. Callers can submit the same request to `CompileAgentDraft` when they need the original feasibility check. Substitute the scope, version and resource IDs returned by the read operation.

```json
{
  "schemaVersion": "1",
  "instanceID": "demo",
  "stationSchemeID": "east",
  "contextVersion": "<AgentContext.contextVersion>",
  "calculationParameterSetID": "passenger",
  "intent": {
    "name": "Left-to-right through movement",
    "activities": [
      {"key": "pass", "name": "Through", "type": "Through", "routeIDs": ["R-through"],
       "minDuration": 3, "maxDuration": 3, "sourceText": "Pass through without stopping from the left end to the right end in 3 minutes"}
    ],
    "precedences": [],
    "questions": []
  }
}
```

Each activity has a unique local `key`. Optional `startTime` and `endTime` pin its events. A precedence uses `key.start` or `key.end` in `leadingEvent` and `followingEvent`, an `interval` in minutes and an `isExact` flag to distinguish equality from a minimum. Each activity and precedence carries a source phrase in `sourceText`. `GenerateDraft` supplies the station data, timing parameters and retrieved memories to the model. The model applies business defaults such as dwell duration and describes assumptions in `description`. Movement activities use configured route times from the selected parameter set first. The model fills missing activity duration bounds using an applicable convention or a matching example for the station type and operation stage. It preserves supplied bounds, including zero, and leaves a bound null when it lacks a basis for that value. The host reports its station-type preset in `assumptions`. Calling `CompileAgentDraft` separately returns the compiler's questions, diagnostics and feasibility result.

Each precedence generated by an agent goes from the end of one activity to the start of a different activity (`A.end → B.start`). The `interval` and `isExact` fields describe the time between those events. The optional `eventAnchorBindings` array expresses shared locations. For a locomotive change, `[{"event":"oldFirst.start","dwellingKey":"main"},{"event":"newLast.end","dwellingKey":"main"}]` attaches the two coupling points to the anchor owned by the train’s receiving or departure track dwell, keyed `main`. Both events retain their own times.

**Embed another agent.** Implement `IOperationProcessAgent` with a unique `Id` and register it, for example with `AddScoped<IOperationProcessAgent, MyProcessAgent>()`. Set `OperationProcessAgent__DefaultProvider` to change the default ID. An independent integration can use the user’s JWT to read the station and preview an intent. The editor’s `previewAgentIntent(intent, context)` method uses `PreviewAgentDraft` to draw the intent within the authorized scope and station version. Preview and adoption both skip business validation. [C# provider interface](../../SwitchYard.WebApi/SwitchYard.Service/Services/IOperationProcessAgent.cs) · [Frontend contract](../../switchyard-vue/src/capacity/processAgent.ts)

**Enable DeepSeek.** The API container accepts the same `NSTD_DEEPSEEK_ENABLED`, `NSTD_DEEPSEEK_ENDPOINT`, `NSTD_DEEPSEEK_API_KEY`, `NSTD_DEEPSEEK_MODEL`, `NSTD_DEEPSEEK_REQUIRE_API_KEY` and `NSTD_DEEPSEEK_TIMEOUT_SECONDS` settings as nstd.ui. Set `NSTD_DEEPSEEK_ENABLED=true`, provide the credential in the deployment environment and recreate the API container. Native .NET deployments use the `DurationPredictionAgent__` prefix with `Enabled`, `Endpoint`, `ApiKey`, `Model`, `RequireApiKey` and `TimeoutSeconds`. Defaults are `https://api.deepseek.com/chat/completions` and `deepseek-v4-flash`. The host includes up to three opted-in references from the current scheme with their source revisions. [Deployment example](../../.env.docker.example) · [Context DTO](../../SwitchYard.WebApi/SwitchYard.Service/Models/ProcessAgentContext.cs) · [Intent DTO](../../SwitchYard.WebApi/SwitchYard.Service/Models/ProcessAgentIntent.cs)

`stationType` accepts `high-speed`, `district` (district station), or `other`. When omitted, the host first checks the description and clarifications for an explicit station type, then the scheme’s `LayoutMetadata.stationType`. The built-in DeepSeek provider also supports the `OperationProcessAgent:NamedStopoverStationType` deployment preset for “A到B方向停站列车” requests. Development and Docker Compose default to `high-speed`. All registered providers receive matching procedures and domain rules in `context.Memories`. The generation receipt lists the retrieved `{id, revision, kind}` entries in `memoryUses`. The generation UI displays the model draft and the selected station preset. Independent compilation returns an empty list. The prompt asks for a user quotation in each `sourceText`. The generation receipt retains the supplied text. [Retrieval and publishing](../assets/process-agent-memory/v1/README.md) · [Memory index](../assets/process-agent-memory/v1/index.md)

The built-in provider sends every generation request to DeepSeek, including short requests such as “保定到邯郸方向停站列车”. The model matches both directions to station labels, connects the routes through the physical track and returns the activities, durations and precedences. The generation endpoint returns the proposal as generated. An unavailable model service returns a call error.

Run `dotnet run --project tools/ProcessAgentChecks` locally to compare the same request. In the test station, tracks 3 and 4 are both reachable. Arrival times of 90 and 120 seconds give an arrival range of 1.5–2 minutes. Dwell is 2–30 minutes, and departure times of 150 and 180 seconds give 2.5–3 minutes. For a live station, compare against that scheme’s route IDs and the times in the selected calculation parameter set. [Test case](../../tools/ProcessAgentChecks/NamedStopChecks.cs)

## Concurrent edits and errors

| Status | Common cause | Client handling |
| --- | --- | --- |
| 400 | Missing fields, invalid scope, infeasible graph constraints, invalid file or JSON | Show validation details and correct the input |
| 401 | Missing or invalid credentials, unavailable account | Refresh once when appropriate, otherwise log in again |
| 403 | Authenticated user lacks scope access | Check the user, instance, and role |
| 404 | Object missing or unavailable within the scope | Reload the list and check selection and IDs |
| 409 | Revision conflict, missing dependency, unavailable agent allocation, or similar conflict | Reload or restore dependencies according to the response; do not force an overwrite |
| 413 | Application or proxy rejects the request size | Check the file size and both limits |
| 429 | Authentication or registration rate limit | Wait for the window to expire; avoid login retry loops |
| 500 | Schema, storage, or calculation failure | Record operation scope, time, and error, then inspect service logs |
| 503 | Job dispatch failure or another unavailable service | Inspect the returned job's status before retrying |

Process template updates and entity operations use the template `revision`. New templates are submitted at 0 and created at 1. Entity `collection` must be a collection supported by the controller, and a mutation returns the complete template. Station documents use `expectedRevision`; Sketch uses the scheme revision. These counters belong to different objects and are not interchangeable.

Missing hump dependencies can return 409 with `code: HUMP_REFERENCE_MISSING`, compatibility field `legacyCode: HUMP_CALCULATION_DEPENDENCY_MISSING`, and `missingDependencies`. This is not a concurrent editing conflict; reselect or restore the listed dependencies.

Not every GET is free of side effects. A legacy operation-plan list read can create a default plan, and some legacy data paths prepare or migrate structures. Validate integrations against a prepared test database rather than automatically traversing production endpoints.

## Database responsibilities and hierarchy

| Configuration section | Main objects | Relationships and identity |
| --- | --- | --- |
| `HumpDatabase` | `user`, `refreshtoken`, `humpinstance`, `humpprojectmember`, `slopeline`, planar/vertical geometry, wagons, conditions, calculations, and headway results | Account source for all modules; instance Owner and shared memberships use usernames |
| `CapacityDatabase` | `capacityinstance`, `stationscheme`, Node/Link/Cell layout, `stationroute`, `stationroutetime`, plans, trains, movements, processes, charts, and analysis | Instance → station scheme → operation plan → train → movement |
| `SketchLayoutDatabase` | `sketchlayoutscheme`, `sketchlayoutschememember` | Ownership by `OwnerId`; sharing by `(SchemeID, UserID)`; `DocumentJson` stores the scheme, alongside name, description, and revision |

Capacity operation process templates belong to the **station scheme's shared library**. The compatibility schema still includes `OperationPlanID`, but the shared key is `''`. Deleting an operation plan does not delete the scheme's shared templates.

The train template module has been removed. On startup, an idempotent migration drops the legacy `movementtemplate` and `traintemplate` tables and the `TrainTemplateID` columns in `train` and `movement`. Existing generated trains, movements, process snapshots, and scheme-shared operation process templates are preserved. Fresh databases do not create the retired tables or columns.

A process train's `trainprocesssnapshot` is keyed by instance, scheme, plan, and train. It stores the source template ID and revision, complete process copy, origin in seconds, activity-to-movement mapping, event times, `SelectedRouteIDs`, and execution precedence. Dwelling activities now reference real StationRoute records. `SelectedTrackIDs` and temporary dwelling resources in older reviews describe an earlier implementation.

Through routes use `stationroute.Type="Through"` and process activity `type="Through"`, with distinct home-signal boundaries. Route writes validate both endpoints and the complete connecting path. `TrainTypes` uses `PassengerTrain` and `FreightTrain`, as for arrivals and departures; existing text columns require no new type column. Search results include a string `type`, and generic scheme/process copying and import/export preserve it. Traction uses lowercase mode `through`, applying both the entry braking distance and exit `departureSectionLengthM` while retaining the original station route event boundaries.

Base schemas are in [Database](../../SwitchYard.WebApi/SwitchYard.Service/Database). Further schema and legacy data changes are handled by [OperationPlanSchemaMigration](../../SwitchYard.WebApi/SwitchYard.Service/Services/OperationPlanSchemaMigration.cs), [StationLayoutSchemaMigration](../../SwitchYard.WebApi/SwitchYard.Service/StationLayout/StationLayoutSchemaMigration.cs), and [OperationProcessRouteMigration](../../SwitchYard.WebApi/SwitchYard.Service/Services/OperationProcessRouteMigration.cs). Running only the base SQL does not complete every upgrade. See [deployment and operations](08-deployment-operations.md) for migration and rollback.

Sharing tables are initialized idempotently at startup by [HumpProjectAccess](../../SwitchYard.WebApi/SwitchYard.Service/Services/HumpProjectAccess.cs) and [SketchLayoutAccessMigration](../../SwitchYard.WebApi/SwitchYard.Service/Services/SketchLayoutAccessMigration.cs). Existing project data and SketchLayout document revisions are preserved; no initial shared users are inferred.

## Deletion and related data

The application primarily maintains relationships using transactions and scoped conditions, rather than a single cross-database foreign-key cascade. Maintenance scripts must not delete by display name or an isolated local identifier alone.

| Operation | Current effects |
| --- | --- |
| Delete a capacity instance | Removes its schemes, layouts, routes, timing, templates, plans, trains, movements, snapshots, charts, and analysis before deleting the instance |
| Delete a hump instance | Owner/admin only; removes its design/calculation data and shared memberships in the deletion transaction |
| Delete a station scheme | Removes its layout, routes, shared templates, and all plan-related data |
| Delete an operation plan | Removes its trains, movements, snapshots, chart settings, and analysis; retains scheme-shared templates |
| Delete a train | Removes its movements and snapshot and invalidates associated plan analysis |
| Delete a route | Checks references from actual movements, process templates, and snapshots; refuses while referenced, then removes timing and related analysis once references are resolved |
| Change hump geometry | May clear affected calculation curves, retarder states, and related headway results while retaining editable calculation settings for recalculation |
| Delete a sketch scheme | Owner/admin only; removes the scheme, shared memberships and facilities, routes, workflows, and settings within its JSON; requires the matching revision |
| Delete a user | The current user deletion service deletes the user record; it is not a cascade across business data in all three databases |

Capacity instance copy uses `CapacityInstanceCopyService` to duplicate all project data in one transaction, including layouts, templates, plans, analysis, traction, solve records, and logs. Object IDs are reassigned by entity type and ownership scope; relational references, JSON dictionary keys and values, and composite segment references are remapped together, preventing collisions between reused legacy short IDs. Active solve jobs become drafts and appear in the job list immediately after commit; account-level solver preset references are retained. Any failure rolls back the entire copy, leaving no empty project or partial child data.

Check ownership before deletion and back up or copy usable schemes when needed. If an analysis becomes empty after editing or deleting data, check whether related results were invalidated and need recalculation. [hump-orphan-cleanup.sql](../../SwitchYard.WebApi/SwitchYard.Service/Database/hump-orphan-cleanup.sql) is an administrator maintenance tool for historical orphan data, not an ordinary user workflow.

Implementation: [CapacityDataLifecycle](../../SwitchYard.WebApi/SwitchYard.Service/Services/CapacityDataLifecycle.cs), [HumpDataLifecycle](../../SwitchYard.WebApi/SwitchYard.Service/Services/HumpDataLifecycle.cs), [SketchLayoutStore](../../SwitchYard.WebApi/SwitchYard.Service/Services/SketchLayoutStore.cs), and [UserService](../../SwitchYard.WebApi/SwitchYard.Service/Services/UserService.cs).

## Agent communication

Solve input trains carry a stable `id` and `trainNumber`. The Service captures source-plan data before dispatch and transactionally saves a task-named plan after `CompleteJob` supplies a complete feasible result. Returned train/movement identities must match the input. Task fields `resultOperationPlanId` and `resultOperationPlanName` identify the saved plan; completion replay does not create another plan.

Agents connect to `/hubs/capacity-agent` and call `RegisterAgent`, `AcknowledgeJob`, `ReportStatus`, `ReportProgress`, and `CompleteJob`. The server dispatches work with `Solve`. Registration includes models, access policy, resource capacity, and IDs of running jobs and pending results. `AcknowledgeJob(jobId)` confirms receipt and returns whether execution should proceed; the Service persists `acceptedAt` and rejects execution of terminal or cancelling jobs. Active task responses include `agentConnected` and `agentLastSeenAt` for recovery display, with `requiresAcknowledgement` and `acceptedAt` distinguishing dispatched work from confirmed receipt. The server sends cancellation requests through `CancelJob`; the Agent passes cancellation to the model. Stopping the Agent cancels all active jobs and waits for model cleanup.

See [CapacityAgentContracts.cs](../../SwitchYard.WebApi/SwitchYard.Capacity/Contracts/CapacityAgentContracts.cs) for registration, job, result, and model input structures, and [installation](07-installation.md) for execution. API in-memory job state is not a database queue that can be backed up and resumed.
