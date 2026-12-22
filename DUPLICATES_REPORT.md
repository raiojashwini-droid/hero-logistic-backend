# Duplicate Controller Exports Report

All duplicate `exports.<name>` definitions in `src/controllers/` and `src/routes/` were audited side-by-side. In each case, the last active copy was kept as the base, important tenant/validation/query logic from earlier copies was merged into the kept copy, and earlier/redundant copies were deleted.

## 1. `src/controllers/CompanyAdminPortalController.js` (14 duplicates resolved)

| Export Name | Lines Before | What Differed | What Was Merged / Kept |
| --- | --- | --- | --- |
| `getWarehouses` | L2593, L5650 | L2593 returned raw `sendList`; L5650 returned formatted `warehouses` + `stats` with `companyId` branch scoping. | Kept L5650; deleted L2593. |
| `createWarehouse` | L2611, L5728 | L2611 was a minimal create; L5728 handled branch resolution/auto-creation, `code` validation, and `photoUrl` fallback. | Kept L5728; deleted L2611. |
| `getDriverLoadSchedule` | L3224, L3470 | L3224 read `driver.loadPaySchedule`; L3470 used `driverLoadScheduleStore` with `await resolveCompanyId(req)` and search/status/licenseClass filters. | Kept L3470; deleted L3224. |
| `createDriverLoadSchedule` | L3275, L3504 | L3275 looped over drivers; L3504 validated `origin`, `destination`, `rate` and returned 400 on missing fields. | Kept L3504; deleted L3275. |
| `updateDriverLoadSchedule` | L3319, L3533 | L3319 updated driver JSON; L3533 updated `driverLoadScheduleStore` and returned 404 when not found. | Kept L3533; deleted L3319. |
| `deleteDriverLoadSchedule` | L3362, L3562 | L3362 filtered driver JSON; L3562 deleted from `driverLoadScheduleStore`. | Kept L3562; deleted L3362. |
| `getDocumentStats` | L3958, L4332 | L3958 included `DRIVER_TYPES` and unlinked document category fallbacks; L4332 only matched exact `type` strings. | Merged `DRIVER_TYPES` & fallback counts from L3958 into L4332; deleted L3958. |
| `createDocument` | L4054, L4369 | Identical copies. | Kept L4369; deleted L4054. |
| `deleteDocument` | L4098, L4413 | Identical copies. | Kept L4413; deleted L4098. |
| `getReports` | L4113, L4428 | Identical copies. | Kept L4428; deleted L4113. |
| `getSupportAndKb` | L4307, L4462 | Identical copies. | Kept L4462; deleted L4307. |
| `updateWarehouse` | L5202, L5831 | L5202 passed raw `req.body`; L5831 explicitly mapped allowed fields and returned `include: { branch: true }`. | Kept L5831; deleted L5202. |
| `deleteWarehouse` | L5228, L5875 | Nearly identical (`id` delete). | Kept L5875; deleted L5228. |
| `getWarehouseLocations` | L5236, L5883 | L5236 returned raw `loadLane` rows; L5883 returned formatted locations + capacity stats. | Kept L5883; deleted L5236. |

## 2. `src/controllers/WarehousePortalController.js` (41 duplicates resolved)

| Export Name | Copies Before | What Differed | What Was Merged / Kept |
| --- | --- | --- | --- |
| `moveStock` | L659, L5894 | L659 enforced `req.tenantId` check; L5894 lacked tenant scoping. | Merged `req.tenantId` check into L5894; deleted L659. |
| `scanBarcode` | L1134, L2213, L4537 | L1134/L2213 scoped by tenant and validated `code`; L4537 lacked `req.tenantId` & `code` check. | Merged `code` validation & `req.tenantId` scoping into L4537; deleted L1134, L2213. |
| `stageItemsToLane` | L1396, L3858 | L1396 checked lane `companyId` against `req.tenantId`; L3858 did not. | Merged `req.tenantId` lane check into L3858; deleted L1396. |
| `dispatchLoad` | L1519, L3956 | L1519 verified `existingLoad.companyId === req.tenantId` and logged `itemMovement`; L3956 lacked both. | Merged tenant verification and `itemMovement` audit log into L3956; deleted L1519. |
| `getHoldingAreas` | L1572, L3984 | L1572 filtered `stagingArea` by `req.tenantId`; L3984 queried all tenants. | Merged `req.tenantId` filter into L3984; deleted L1572. |
| `getSafetyChecklists` | L2408, L4594 | L2408 queried Prisma `preStartChecklist` with `req.tenantId` check; L4594 was an empty stub. | Replaced L4594 body with L2408 Prisma + tenant-scoped query; deleted L2408. |
| `getInboundReceipts`, `createInboundReceipt`, `getLoadLanes`, `createLoadLane`, `updateLoadLaneStatus`, `assignDriverToLane`, `getDispatchReady`, `moveHoldingAreaStock`, `assignHoldingAreaToLane`, `getYardMap`, `getReportsOverview`, `getLabels`, `printLabel`, `getSpoolerQueue`, `submitSafetyChecklist`, `getStaffProfile`, `reportIssue`, `getReportedIssues`, `resolveReportedIssue`, `getSupportDashboard`, `sendMessage`, `createSupportTicket` | 2-3 copies each | Section 4-15 functions duplicated between earlier and later sections. | Kept last active implementation; deleted earlier duplicate copies. |
| `getCurrentShift`, `clockInShift`, `clockOutShift`, `getShiftHistory`, `getShiftStatus`, `clockIn`, `clockOut`, `getTasks`, `getTaskById`, `updateTaskStatus`, `completeTask`, `getMovements`, `updateStaffProfile` | 2-3 copies (incl. bottom `fallbackHandler` / alias lines) | Earlier real implementations were shadowed or redundantly re-assigned by `\|\| fallbackHandler` / alias lines at bottom (L5617, L5942-L5953) and earlier stubs (L2336-L2407). | Removed bottom redundant alias/fallback lines and earlier stubs so only the single real implementation remains for each export. |
