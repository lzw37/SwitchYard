# HTTP API inventory

[Documentation](README.md) · [中文](../zh-CN/appendix-api-routes.md) · [API and data reference](10-api-data-reference.md)

This reference lists main service controller operations, including the operation process agent endpoints added on 25 November 2026. Routes are expanded from their attributes; `{...}` denotes a path parameter. Follow the action links for query/body bindings and DTOs. One path may support different methods. SignalR negotiation, Swagger, and static-file endpoints are excluded.

These are not all anonymous endpoints or a list to execute automatically as tests. See the API and data reference for authentication, scope, revisions, errors, and examples.

## Authentication and sessions

| Method | Path | Action implementation |
| --- | --- | --- |
| POST | `/api/Auth/login` | [Login](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L38) |
| POST | `/api/Auth/refresh` | [Refresh](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L108) |
| POST | `/api/Auth/logout` | [Logout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L163) |
| POST | `/api/Auth/createuser` | [CreateUser](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L191) |
| GET | `/api/Auth/userinfo` | [GetUserInfo](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L295) |
| PUT | `/api/Auth/userinfo` | [UpdateUserInfo](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L333) |
| POST | `/api/Auth/changepassword` | [ChangePassword](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AuthController.cs#L378) |

## User administration

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/api/Admin/users` | [GetUsers](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L31) |
| GET | `/api/Admin/users/paged` | [GetUsersPaged](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L57) |
| POST | `/api/Admin/users` | [CreateUser](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L89) |
| PUT | `/api/Admin/users/{id}` | [UpdateUser](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L175) |
| POST | `/api/Admin/users/{id}/reset-password` | [ResetUserPassword](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L266) |
| DELETE | `/api/Admin/users/{id}` | [DeleteUser](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L301) |
| GET | `/api/Admin/users/import-template` | [DownloadImportTemplate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L350) |
| POST | `/api/Admin/users/import` | [ImportUsers](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/AdminController.cs#L397) |

## System information

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/api/System/version` | [GetVersion](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SystemController.cs#L16) |

## Course resources

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/Course/GetVideoManifest` | [GetVideoManifest](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CourseController.cs#L41) |
| GET | `/Course/GetTeachingManifest` | [GetTeachingManifest](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CourseController.cs#L62) |
| GET | `/Course/StreamVideo` | [StreamVideo](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CourseController.cs#L83) |
| GET | `/Course/StreamTeachingFile` | [StreamTeachingFile](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CourseController.cs#L95) |

## Hump

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/Hump/GetInstances` | [GetInstances](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L282) |
| GET | `/Hump/GetInstancePage` | [GetInstancePage](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L304) |
| POST | `/Hump/CreateInstance` | [CreateInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L357) |
| POST | `/Hump/CopyHumpInstance` | [CopyHumpInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L440) |
| PUT | `/Hump/EditInstance` | [EditInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L511) |
| DELETE | `/Hump/DeleteInstance` | [DeleteInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L572) |
| GET | `/Hump/GetSlopeLines` | [GetSlopeLines](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L619) |
| POST | `/Hump/CreateSlopeLine` | [CreateSlopeLine](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L640) |
| PUT | `/Hump/EditSlopeLine` | [EditSlopeLine](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L671) |
| DELETE | `/Hump/DeleteSlopeLine` | [DeleteSlopeLine](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L707) |
| POST | `/Hump/CopySlopeLine` | [CopySlopeLine](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L759) |
| GET | `/Hump/GetFlatLayout` | [GetFlatLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1269) |
| PUT | `/Hump/EditFlatLayout` | [EditFlatLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1366) |
| DELETE | `/Hump/DeleteFlatLayout` | [DeleteFlatLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1447) |
| GET | `/Hump/GetWagonConcept` | [GetWagonConcept](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1481) |
| POST | `/Hump/CreateWagonConcept` | [CreateWagonConcept](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1503) |
| PUT | `/Hump/EditWagonConcept` | [EditWagonConcept](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1569) |
| DELETE | `/Hump/DeleteWagonConcept` | [DeleteWagonConcept](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1635) |
| GET | `/Hump/GetOperationConditions` | [GetOperationConditions](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1716) |
| POST | `/Hump/CreateOperationCondition` | [CreateOperationCondition](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1747) |
| PUT | `/Hump/EditOperationCondition` | [EditOperationCondition](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1804) |
| DELETE | `/Hump/DeleteOperationCondition` | [DeleteOperationCondition](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1860) |
| GET | `/Hump/GetSlopeLayout` | [GetSlopeLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1911) |
| POST | `/Hump/CreateSlopeLayout` | [CreateSlopeLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L1989) |
| PUT | `/Hump/EditSlopeLayout` | [EditSlopeLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2056) |
| DELETE | `/Hump/DeleteSlopeLayout` | [DeleteSlopeLayout](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2126) |
| POST | `/Hump/ExecuteEnergyHeightCalculation` | [ExecuteEnergyHeightCalculation](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2159) |
| POST | `/Hump/GetKineticEnergyHeight` | [GetKineticEnergyHeight](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2264) |
| POST | `/Hump/GetResistanceEnergyHeight` | [GetResistanceEnergyHeight](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2345) |
| POST | `/Hump/GetResistanceEnergyHeightDetail` | [GetResistanceEnergyHeightDetail](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2394) |
| POST | `/Hump/GetBreakingEnergyHeight` | [GetBreakingEnergyHeight](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2427) |
| POST | `/Hump/GetVelocityCurve` | [GetVelocityCurve](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2525) |
| POST | `/Hump/GetTimeCurve` | [GetTimeCurve](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2549) |
| GET | `/Hump/GetHumpSchemes` | [GetHumpSchemes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2608) |
| POST | `/Hump/CreateHumpScheme` | [CreateHumpScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2632) |
| PUT | `/Hump/EditHumpScheme` | [EditHumpScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2753) |
| DELETE | `/Hump/DeleteHumpScheme` | [DeleteHumpScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2798) |
| POST | `/Hump/CopyHumpScheme` | [CopyHumpScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2849) |
| GET | `/Hump/GetHumpCalculations` | [GetHumpCalculations](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2930) |
| POST | `/Hump/CreateHumpCalculation` | [CreateHumpCalculation](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L2973) |
| PUT | `/Hump/EditHumpCalculation` | [EditHumpCalculation](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3028) |
| DELETE | `/Hump/DeleteHumpCalculation` | [DeleteHumpCalculation](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3086) |
| GET | `/Hump/GetHumpCalculationById` | [GetHumpCalculationById](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3138) |
| GET | `/Hump/GetHeadwayCheckSchemes` | [GetHeadwayCheckSchemes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3438) |
| POST | `/Hump/CreateHeadwayCheckScheme` | [CreateHeadwayCheckScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3462) |
| PUT | `/Hump/EditHeadwayCheckScheme` | [EditHeadwayCheckScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3531) |
| DELETE | `/Hump/DeleteHeadwayCheckScheme` | [DeleteHeadwayCheckScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3606) |
| GET | `/Hump/GetHeadwayCheckSchemeById` | [GetHeadwayCheckSchemeById](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3673) |
| GET | `/Hump/CalculateSpeedProfile` | [CalculateSpeedProfile](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3703) |
| GET | `/Hump/CalculateRunningTime` | [CalculateRunningTime](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/HumpController.cs#L3764) |

## Capacity instances

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/Capacity/GetInstances` | [GetInstances](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L29) |
| GET | `/Capacity/GetInstancePage` | [GetInstancePage](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L58) |
| POST | `/Capacity/CreateInstance` | [CreateInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L109) |
| POST | `/Capacity/CopyCapacityInstance` | [CopyCapacityInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L166) |
| PUT | `/Capacity/EditInstance` | [EditInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L246) |
| DELETE | `/Capacity/DeleteInstance` | [DeleteInstance](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityController.cs#L308) |

## Station layouts and routes

| Method | Path | Action implementation |
| --- | --- | --- |
| POST | `/StationLayout/GetOperationPlanChartResources` | [GetOperationPlanChartResources](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutChartDataController.cs#L9) |
| POST | `/StationLayout/RepairJson` | [RepairJson](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L66) |
| POST | `/StationLayout/SaveJson` | [SaveJson](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L83) |
| POST | `/StationLayout/GetJson` | [GetJson](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L122) |
| POST | `/StationLayout/SearchRoutes` | [SearchRoutes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L153) |
| POST | `/StationLayout/ValidateStationRoutes` | [ValidateStationRoutes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.RouteValidation.cs#L17) |
| GET | `/StationLayout/GetStationRoutes` | [GetStationRoutes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L286) |
| POST | `/StationLayout/GenerateStationRouteInterruptCells` | [GenerateStationRouteInterruptCells](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L322) |
| POST | `/StationLayout/CreateStationRoute` | [CreateStationRoute](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L394) |
| GET | `/StationLayout/GetStationRouteTimes` | [GetStationRouteTimes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L397) |
| POST | `/StationLayout/CreateStationRouteTimes` | [CreateStationRouteTimes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L449) |
| PUT | `/StationLayout/SaveStationRouteTimes` | [SaveStationRouteTimes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L512) |
| PUT | `/StationLayout/BatchSetStationRouteTimes` | [BatchSetStationRouteTimes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L601) |
| PUT | `/StationLayout/EditStationRoute` | [EditStationRoute](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L705) |
| POST | `/StationLayout/GenerateStationRouteDescription` | [GenerateStationRouteDescription](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L708) |
| DELETE | `/StationLayout/DeleteStationRoute` | [DeleteStationRoute](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L760) |
| GET | `/StationLayout/GetStationRouteEnds` | [GetStationRouteEnds](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L818) |
| POST | `/StationLayout/CreateStationRouteEnd` | [CreateStationRouteEnd](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L853) |
| PUT | `/StationLayout/EditStationRouteEnd` | [EditStationRouteEnd](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L916) |
| DELETE | `/StationLayout/DeleteStationRouteEnd` | [DeleteStationRouteEnd](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L993) |
| GET | `/StationLayout/GetStationSchemes` | [GetStationSchemes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L1040) |
| POST | `/StationLayout/CreateStationScheme` | [CreateStationScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L1068) |
| POST | `/StationLayout/CopyStationScheme` | [CopyStationScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L1120) |
| PUT | `/StationLayout/EditStationScheme` | [EditStationScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L1143) |
| DELETE | `/StationLayout/DeleteStationScheme` | [DeleteStationScheme](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L1189) |
| POST | `/StationLayout/ExtractDwgFile` | [ExtractDwgFile](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.cs#L3363) |
| POST | `/StationLayout/GenerateStationDwellingRoutes` | [GenerateStationDwellingRoutes](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/StationLayoutController.DwellingRoutes.cs#L9) |

## Operation processes

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/OperationProcess/GetTemplates` | [GetTemplates](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L24) |
| GET | `/OperationProcess/GetTemplate` | [GetTemplate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L34) |
| GET | `/OperationProcess/GetCatalog` | [GetCatalog](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L38) |
| GET | `/OperationProcess/AgentContext` | [AgentContext](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.Agent.cs) |
| POST | `/OperationProcess/PreviewAgentDraft` | [PreviewAgentDraft](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.Agent.cs) |
| POST | `/OperationProcess/CompileAgentDraft` | [CompileAgentDraft](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.Agent.cs) |
| POST | `/OperationProcess/SaveGeneratedDrafts` | [SaveGeneratedDrafts](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.Agent.cs) |
| POST | `/OperationProcess/GenerateDraft` | [GenerateDraft](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.Agent.cs) |
| POST | `/OperationProcess/CreateTemplate` | [CreateTemplate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L41) |
| PUT | `/OperationProcess/UpdateTemplate` | [UpdateTemplate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L70) |
| DELETE | `/OperationProcess/DeleteTemplate` | [DeleteTemplate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L82) |
| GET | `/OperationProcess/{templateID}/{collection}` | [GetEntities](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L94) |
| GET | `/OperationProcess/{templateID}/{collection}/{id}` | [GetEntity](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L98) |
| POST | `/OperationProcess/{templateID}/{collection}` | [CreateEntity](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L106) |
| PUT | `/OperationProcess/{templateID}/{collection}/{id}` | [UpdateEntity](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L110) |
| DELETE | `/OperationProcess/{templateID}/{collection}/{id}` | [DeleteEntity](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationProcessController.cs#L114) |

## Operation plans

| Method | Path | Action implementation |
| --- | --- | --- |
| POST | `/OperationPlan/DeleteTrains` | [DeleteTrains](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanBatchDeletionController.cs#L10) |
| POST | `/OperationPlan/PreviewCellOccupancyImport` | [PreviewCellOccupancyImport](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanCellOccupancyController.cs#L21) |
| POST | `/OperationPlan/ImportCellOccupancy` | [ImportCellOccupancy](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanCellOccupancyController.cs#L26) |
| POST | `/OperationPlan/RecalculateCellOccupations` | [RecalculateCellOccupations](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanCellOccupationRecalculationController.cs#L11) |
| GET | `/OperationPlan/GetOperationPlans` | [GetOperationPlans](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L30) |
| POST | `/OperationPlan/CreateOperationPlan` | [CreateOperationPlan](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L60) |
| PUT | `/OperationPlan/EditOperationPlan` | [EditOperationPlan](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L102) |
| POST | `/OperationPlan/CopyOperationPlan` | [CopyOperationPlan](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L164) |
| DELETE | `/OperationPlan/DeleteOperationPlan` | [DeleteOperationPlan](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L252) |
| GET | `/OperationPlan/GetTrainOperationPlan` | [GetTrainOperationPlan](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L311) |
| POST | `/OperationPlan/CreateTrain` | [CreateTrain](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L342) |
| PUT | `/OperationPlan/EditTrain` | [EditTrain](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L386) |
| DELETE | `/OperationPlan/DeleteTrain` | [DeleteTrain](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L431) |
| POST | `/OperationPlan/CreateMovement` | [CreateMovement](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L517) |
| PUT | `/OperationPlan/EditMovement` | [EditMovement](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L576) |
| PUT | `/OperationPlan/UpdateMovementOrder` | [UpdateMovementOrder](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L616) |
| DELETE | `/OperationPlan/DeleteMovement` | [DeleteMovement](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L666) |
| GET | `/OperationPlan/GetBottleneckSummaryCategories` | [GetBottleneckSummaryCategories](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L736) |
| PUT | `/OperationPlan/SaveBottleneckSummaryCategories` | [SaveBottleneckSummaryCategories](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L767) |
| GET | `/OperationPlan/GetOperationAnalysisResult` | [GetOperationAnalysisResult](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L802) |
| POST | `/OperationPlan/GetResultAnalysis` | [GetResultAnalysis](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanResultAnalysisController.cs#L24) |
| POST | `/OperationPlan/CompareResultAnalysis` | [CompareResultAnalysis](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanResultAnalysisController.cs#L27) |
| PUT | `/OperationPlan/SaveOperationAnalysisResult` | [SaveOperationAnalysisResult](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L833) |
| GET | `/OperationPlan/GetOperationOccupationTimeSubTables` | [GetOperationOccupationTimeSubTables](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L869) |
| PUT | `/OperationPlan/SaveOperationOccupationTimeSubTables` | [SaveOperationOccupationTimeSubTables](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanController.cs#L904) |
| POST | `/OperationPlan/GenerateTrainOperationPlanFromProcess` | [GenerateTrainOperationPlanFromProcess](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanFromProcessController.cs#L14) |
| PUT | `/OperationPlan/EditMovements` | [EditMovements](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanMovementBatchController.cs#L13) |
| POST | `/OperationPlan/PreviewProcessTrain` | [PreviewProcessTrain](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanProcessTrainCreationController.cs#L13) |
| POST | `/OperationPlan/CreateProcessTrain` | [CreateProcessTrain](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanProcessTrainCreationController.cs#L16) |
| GET | `/OperationPlan/GetResourceOccupancyCharts` | [GetResourceOccupancyCharts](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanResourceOccupancyController.cs#L13) |
| PUT | `/OperationPlan/SaveResourceOccupancyCharts` | [SaveResourceOccupancyCharts](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanResourceOccupancyController.cs#L36) |
| GET | `/OperationPlan/GetStationPlanCharts` | [GetStationPlanCharts](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanStationChartsController.cs#L13) |
| PUT | `/OperationPlan/SaveStationPlanCharts` | [SaveStationPlanCharts](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanStationChartsController.cs#L42) |
| GET | `/OperationPlan/GetStationPlanViewSettings` | [GetStationPlanViewSettings](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanStationViewController.cs#L13) |
| PUT | `/OperationPlan/SaveStationPlanViewSettings` | [SaveStationPlanViewSettings](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanStationViewController.cs#L36) |
| POST | `/OperationPlan/CreateTrainWithMovements` | [CreateTrainWithMovements](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/OperationPlanTrainCreationController.cs#L11) |

## Agents and jobs

| Method | Path | Action implementation |
| --- | --- | --- |
| POST | `/api/capacity-agents/authenticate` | [Authenticate](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L44) |
| GET | `/api/capacity-agents` | [GetAgents](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L68) |
| GET | `/api/capacity-agents/presets` | [GetPresets](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L78) |
| POST | `/api/capacity-agents/presets` | [CreatePreset](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L88) |
| PUT | `/api/capacity-agents/presets/{presetId}` | [UpdatePreset](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L95) |
| DELETE | `/api/capacity-agents/presets/{presetId}` | [DeletePreset](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L102) |
| POST | `/api/capacity-agents/preview-input` | [PreviewInput](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L115) |
| POST | `/api/capacity-agents/jobs` | [SubmitJob](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L147) |
| POST | `/api/capacity-agents/saturated-plan-jobs` | [SubmitSaturatedPlanJob](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L180) |
| GET | `/api/capacity-agents/jobs` | [GetJobs](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L262) |
| GET | `/api/capacity-agents/jobs/{jobId}` | [GetJob](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/CapacityAgentsController.cs#L270) |

## Sketch layout analysis

| Method | Path | Action implementation |
| --- | --- | --- |
| GET | `/SketchLayout/schemes` | [List](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L26) |
| GET | `/SketchLayout/schemes/{id}` | [Get](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L27) |
| POST | `/SketchLayout/schemes` | [Create](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L28) |
| PUT | `/SketchLayout/schemes/{id}` | [Update](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L34) |
| DELETE | `/SketchLayout/schemes/{id}` | [Delete](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L49) |
| POST | `/SketchLayout/schemes/{id}/analysis` | [Analyze](../../SwitchYard.WebApi/SwitchYard.Service/Controllers/SketchLayoutController.cs#L55) |

## Standalone station layout module

The standalone module defines ten mountable operations through `MapSwitchYardStationLayout`, with `/StationLayout` as the default prefix: `GET GetStationSchemes`, `POST CreateStationScheme`, `POST CopyStationScheme`, `PUT EditStationScheme`, `DELETE DeleteStationScheme`, `POST GetJson`, `POST RepairJson`, `POST SaveJson`, `POST SearchRoutes`, and `POST ExtractDwgFile`.

The current main service serves these paths through legacy controllers and adapter services. Do not register the module endpoints again at the same prefix. See [development and integration](09-development-integration.md) and the [endpoint definitions](../../SwitchYard.StationLayout/backend/StationLayoutEndpointExtensions.cs) for standalone hosting and contract differences.

## Non-HTTP operations

`/hubs/capacity-agent` is a SignalR Hub. Agents call `RegisterAgent`, `ReportStatus`, `ReportProgress`, and `CompleteJob`; the server sends `Solve` to an agent. These Hub methods are not ordinary `POST /method-name` endpoints.
