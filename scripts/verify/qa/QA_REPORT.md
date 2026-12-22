# HERO Logistics Final QA Report

**Run:** 2026-12-22  
**Backend:** `http://localhost:5050` (`NODE_ENV=development`, `ENABLE_DEMO_SEED` unset)  
**Scope:** Verification only. No existing project files were modified, no browser automation or deployment was used, and no database records were deleted or reset.

## Summary

| Section | Checks | PASS | FAIL |
|---|---:|---:|---:|
| Static | 7 | 7 | 0 |
| Lifecycle | 49 | 47 | 2 |
| Tenant isolation | 20 | 18 | 2 |
| Security | 22 | 19 | 3 |
| **Total** | **98** | **91** | **7** |

The initial Accounts invoice assertion used the wrong response key. A targeted follow-up verified the account invoice by `realId`; the lifecycle script was updated accordingly and that check is counted as PASS. The payroll assertion was also improved to read the actual `payHistory` response; the endpoint values still disagree.

## Static

| Test | Result | Evidence |
|---|---|---|
| `node --check` all backend source JS, `index.js`, and QA scripts | PASS | `PASS: node --check 231 backend JavaScript files`; `PASS: node --check all 4 QA scripts` |
| `npm run lint:dupes` | PASS | `OK: 0 duplicate exports found in src/controllers and src/routes.` |
| `node scripts/check_api_contract.js` | PASS | `Checked 745 frontend API calls against 1384 mounted backend routes. 0 mismatches found!` |
| Search `fallback-secret` in `src` and `index.js` | PASS | `PASS: no fallback-secret matches in src or index.js` |
| Frontend pattern scan | PASS (inventory completed) | No match for `success: true } }))`. Business-write catches and business-data `localStorage.setItem` hits are listed below. `123456` remains in the website demo-login UI. |
| `npx vite build --outDir ../qa-build-tmp` | PASS | Build succeeded; Vite printed a large-chunk warning. `qa-build-tmp` was removed. |
| Backend startup on `PORT=5050`, development, demo seed unset | PASS | `/api/v1/auth/me` became reachable and returned HTTP 401 without a token; the backend served the API test suites. |

### Frontend write-path pattern hits

These are static findings only; no frontend UI was opened or exercised.

| File and line | Finding |
|---|---|
| `components/CompanyAdmin/Loads.jsx:3096` | A failed load-import POST is swallowed; the following code still displays “Successfully imported…” at line 3098. |
| `components/CompanyAdmin/Customers.jsx:1338` | Customer invoice POST errors are swallowed while the invoice is assembled into local UI state. |
| `components/CompanyAdmin/CreateLoad.jsx:1808, 1843, 1992` | Remote draft delete/save failures are swallowed; auto-save still sets the draft status to `saved` at line 1844. |
| `components/Dispatcher/CommunicationDepot.jsx:524` | Message POST failure is swallowed and the UI still shows the success toast at line 528. |
| `components/Dispatcher/FleetMonitor.jsx:158` | Driver location-message POST failure is swallowed before the local active event is added. |
| `components/Dispatcher/Loads.jsx:442` | Trailer-attach POST failure is swallowed after load assignment. |
| `components/DriverDashboard/PickupLoading.jsx:508` | Alert-message POST failure is swallowed before the item-flag update is attempted. |

### Frontend business-data `localStorage.setItem` hits

| File | Lines | Data cached |
|---|---|---|
| `services/dispatcherRepository.js` | 70, 85, 91, 97, 113, 122, 131, 140 | Loads, drivers, vehicles, customers |
| `services/crmRepository.js` | 109, 111, 119, 147, 149, 194, 196, 228, 231, 238, 241, 268, 303, 345, 349, 353, 357, 401, 435, 458, 577, 586, 709 | CRM records, demos, handovers, proposals, follow-ups, representatives, plans, terminals, stages and sources |
| `components/CompanyAdmin/WarehouseInventory.jsx` | 163, 411, 438, 456 | Warehouse stock |
| `components/CompanyAdmin/CreateLoad.jsx` | 1841, 1868 | Load drafts |
| `components/CompanyAdmin/Drivers.jsx` | 1033, 1049, 1064 | Driver-form custom-field configuration |
| `components/SuperAdminDashboard/RolesPermissions.jsx` | 296, 297, 302 | Role-permission configuration and session |
| `components/SuperAdminDashboard/PlatformDashboard.jsx` | 53 | Dashboard metrics |
| `components/Dispatcher/TerminalWorkspace.jsx` | 44 | Unassigned loads |
| `components/DriverDashboard/DriverDashboard.jsx` | 55, 88 | Driver duty status |

The frontend search also found `pages/Website/Login.jsx:128-129` setting and submitting the demo password `123456`, and line 198 displaying the demo credentials.

## Lifecycle

| Test | Result | Evidence |
|---|---|---|
| Super Admin login | PASS | HTTP 200 |
| Create Alpha company and admin | PASS | HTTP 201 |
| Company Admin login | PASS | HTTP 200 |
| Create Alpha branch | PASS | HTTP 201 |
| Create Alpha customer | PASS | HTTP 201 |
| Create customer rate card | PASS | HTTP 201 |
| Create Alpha truck | PASS | HTTP 201 |
| Create Alpha trailer | PASS | HTTP 201 |
| Create driver without password; return non-default temporary password | PASS | HTTP 201; temporary password present and not `123456` |
| Duplicate driver email rejected | PASS | HTTP 409 |
| Duplicate driver creates no extra User row | PASS | User count remained 1 |
| Driver login with temporary password | PASS | HTTP 200 |
| Driver submits pre-start checklist with one failed item | PASS | HTTP 200 |
| Admin checklist list includes driver checklist and `driverId` filter | PASS | HTTP 200; one matching record |
| Create full Alpha load | PASS | HTTP 201 |
| GET load preserves customer, driver, truck, two stops and one item | PASS | HTTP 200; 2 stops, 1 item |
| Duplicate `loadRef` rejected | PASS | HTTP 400 after waiting beyond the 15-second idempotency window |
| Dispatch Alpha load | PASS | HTTP 200 |
| Driver jobs include dispatched load | PASS | HTTP 200 |
| Driver timesheet today | PASS | HTTP 200 |
| Driver clock-in | PASS | HTTP 200 |
| Driver break start | PASS | HTTP 200 |
| Driver break end | PASS | HTTP 200 |
| Driver timesheet note | PASS | HTTP 200 |
| Driver clock-out | PASS | HTTP 200 |
| Driver timesheet submit | PASS | HTTP 200 |
| Driver notifications list | PASS | HTTP 200 |
| Driver notification read | PASS | HTTP 200 |
| Driver notifications read-all | PASS | HTTP 200 |
| Driver sends message | PASS | HTTP 201 |
| Driver messages mark-all-read | PASS | HTTP 200 |
| Driver trailer swap | PASS | HTTP 200 |
| Driver pickup confirmation | PASS | HTTP 200 |
| Driver delivery POD confirmation | PASS | HTTP 200 |
| Load GET reports status `DELIVERED` | FAIL | HTTP 200, but returned `COMPLETED`; a later read-only DB query showed stored status `DELIVERED` |
| Customer invoice subtotal 1500, GST 150, total 1650 | PASS | HTTP 200; totals were 1500 / 150 / 1650 |
| Invoice visible in Accounts portal | PASS | HTTP 200; matching `realId` and invoice `INV-2026-15577` in `data.invoices` |
| Driver and Company Admin payroll show the same 1500 credit | FAIL | Both endpoints returned HTTP 200 but disagree; follow-up showed driver pay-period 4500 and Company Admin driver-pay 30, rather than 1500 on both |
| Driver payroll history | PASS | HTTP 200 |
| Driver payslip | PASS | HTTP 200 |
| Driver payroll summary | PASS | HTTP 200 |
| Create Alpha customer portal user | PASS | HTTP 201 |
| Customer portal user login | PASS | HTTP 200 |
| Customer user sends message to dispatch | PASS | HTTP 201 |
| Alpha admin can see customer message | PASS | HTTP 200 |
| Create Alpha warehouse | PASS | HTTP 201 |
| Create warehouse sub-location | PASS | HTTP 201 |
| Add stock at warehouse sub-location | PASS | HTTP 201 |
| Submit warehouse safety checklist | PASS | HTTP 200 |

## Tenant isolation

| Test | Result | Evidence |
|---|---|---|
| Alpha admin login | PASS | HTTP 200 |
| Super Admin login for Beta setup | PASS | HTTP 200 |
| Create Beta company and admin | PASS | HTTP 201 |
| Beta admin login | PASS | HTTP 200 |
| Create Beta customer | PASS | HTTP 201 |
| Create Beta truck | PASS | HTTP 201 |
| Create Beta driver with non-default temporary password | PASS | HTTP 201 |
| Beta loads list contains no Alpha records | PASS | HTTP 200; 0 rows |
| Beta drivers list contains no Alpha records | PASS | HTTP 200; 1 Beta row, 0 Alpha references |
| Beta customers list contains no Alpha records | PASS | HTTP 200; 1 Beta row, 0 Alpha references |
| Beta vehicles list contains no Alpha records | PASS | HTTP 200; 1 Beta row, 0 Alpha references |
| Beta invoices list contains no Alpha records | PASS | HTTP 200; 0 rows |
| Beta admin cannot GET Alpha load | FAIL | HTTP 200 for Alpha load `e165277a-34cc-4d3f-ad78-787791da0240` |
| Beta admin cannot GET Alpha driver | PASS | HTTP 404 |
| Beta load using Alpha customer/driver/truck IDs is rejected | PASS | HTTP 400 |
| Beta admin cannot PUT Alpha load | FAIL | HTTP 200; the QA Alpha load notes were changed by the probe |
| Beta driver login | PASS | HTTP 200 |
| Beta driver jobs do not include Alpha load | PASS | HTTP 200; 0 jobs |
| Alpha cannot create a driver using Beta user email | PASS | HTTP 409 |
| Cross-tenant duplicate creates no extra User row | PASS | User count remained 1 |

No DELETE was sent against an existing Alpha record; that destructive check is blocked by the no-delete rule.

## Security

| Test | Result | Evidence |
|---|---|---|
| POST `/auth/ensure-demo` with demo seeding disabled | PASS | HTTP 404 |
| `Origin: https://evil.example` is blocked | PASS | HTTP 500 and no `Access-Control-Allow-Origin` header |
| `Origin: http://localhost:5173` is allowed | PASS | HTTP 401 unauthenticated response with matching `Access-Control-Allow-Origin` |
| Unauthenticated GET `/drivers` | PASS | HTTP 401 |
| Unauthenticated GET `/company-admin/loads` | PASS | HTTP 401 |
| Unauthenticated GET `/customer-invoices` | PASS | HTTP 401 |
| Obtain Alpha driver token | PASS | HTTP 200 |
| Driver cannot create company-admin load | FAIL | HTTP 201; created QA load `d517f168-d850-4edb-9d75-4e5df0217912` |
| Driver cannot update Alpha load | FAIL | HTTP 200; QA Alpha load notes were changed |
| Driver cannot delete a guaranteed-nonexistent driver record | FAIL | HTTP 204 for a newly generated UUID; no existing record was targeted or deleted |
| Wrong-password logins 1–10 | PASS | Each returned HTTP 401 |
| 11th quick wrong-password login | PASS | HTTP 429 |
| Existing `/uploads` image has cross-origin-friendly CORP | PASS | HTTP 200; `Cross-Origin-Resource-Policy: cross-origin` |

## Bugs found

### High — Company Admin load reads and writes are not tenant-scoped

- **Files:** `src/controllers/CompanyAdminPortalController.js:635` and `:4851`; routes are mounted at `src/routes/CompanyAdminPortalRoutes.js:8, 37`.
- **Reproduce:** Create the Alpha QA load, log in as Beta admin, then GET and PUT `/api/v1/company-admin/loads/e165277a-34cc-4d3f-ad78-787791da0240`.
- **Expected:** 403 or 404; Beta must not read or change Alpha data.
- **Actual:** Both returned HTTP 200. The PUT changed the QA load's notes.
- **Suggested fix:** Apply tenant scoping to both lookup and update queries and deny cross-tenant IDs.

### High — Driver tokens can call Company Admin write routes

- **Files:** `src/routes/CompanyAdminPortalRoutes.js:8, 23, 37, 51`; handlers include `src/controllers/CompanyAdminPortalController.js:293, 635, 4503` and `src/controllers/DriverController.js:911`.
- **Reproduce:** Use the Alpha driver's token to POST `/company-admin/loads`, PUT the Alpha QA load, and DELETE a newly generated UUID at `/company-admin/drivers/:id`.
- **Expected:** 403 for all three operations.
- **Actual:** POST returned 201 and created QA load `d517f168-d850-4edb-9d75-4e5df0217912`; PUT returned 200 and changed the Alpha QA load; DELETE returned 204 for the nonexistent UUID. No existing driver was targeted or deleted.
- **Suggested fix:** Add role authorization to the router and enforce the role again in sensitive controller handlers.

### Medium — Load status API response normalizes `DELIVERED` to `COMPLETED`

- **File:** `src/controllers/CompanyAdminPortalController.js:4877`.
- **Reproduce:** Complete pickup and delivery POD, then GET the load as Company Admin.
- **Expected:** `status: DELIVERED` per this QA requirement.
- **Actual:** HTTP 200 returned `COMPLETED`; a read-only DB query showed the stored status was `DELIVERED`.
- **Suggested fix:** Align the API response contract with the intended status vocabulary, or update the consuming contract if `COMPLETED` is canonical.

### High — Driver and Company Admin payroll disagree

- **Files:** `src/controllers/DriverPortalController.js:3463, 3470`; `src/controllers/CompanyAdminPortalController.js:3072, 3076, 3129-3142`.
- **Reproduce:** Deliver the QA load, then compare `/driver-portal/payroll` or `/driver-portal/payroll/history` with `/company-admin/payroll/driver-pay` for the same driver/pay period.
- **Expected:** Both portals show the same 1500 load credit.
- **Actual:** Both endpoints returned HTTP 200 but reported different amounts: follow-up showed driver pay-period 4500 and Company Admin driver-pay 30. The saved pay-period row also read 4500.
- **Suggested fix:** Reconcile both endpoints against one shared payroll calculation and verify whether reading payroll should update persisted amounts.

### Medium — Load import reports success when API writes fail

- **File:** `Hero-Frontend-frontend/src/components/CompanyAdmin/Loads.jsx:3096-3098`.
- **Reproduce:** Import a syntactically valid load file while the POST is rejected or the API is unavailable.
- **Expected:** Show the failed row/request and report partial or failed import.
- **Actual:** Each POST failure is swallowed and the UI still shows “Successfully imported”.
- **Suggested fix:** Collect per-row failures and only report successful imports that the API confirms.

### Medium — Customer invoice persistence failures are hidden

- **File:** `Hero-Frontend-frontend/src/components/CompanyAdmin/Customers.jsx:1338` (local list assembled at `:1341-1362`).
- **Reproduce:** Make the customer-invoice POST fail while viewing customer invoices.
- **Expected:** Report the persistence failure and avoid presenting the invoice as saved.
- **Actual:** The rejection is swallowed while the invoice is still assembled into local UI state.
- **Suggested fix:** Await and check the response before presenting the invoice as persisted.

### Medium — Dispatcher message can show success after a failed POST

- **File:** `Hero-Frontend-frontend/src/components/Dispatcher/CommunicationDepot.jsx:524-528`.
- **Reproduce:** Send a dispatcher message while `/messages` returns an error.
- **Expected:** Show an error and retain/retry the unsent message.
- **Actual:** The failed POST is swallowed and the UI still shows a success toast.
- **Suggested fix:** Only show success after a confirmed API response.

### Low — Remote load-draft status can diverge from local state

- **File:** `Hero-Frontend-frontend/src/components/CompanyAdmin/CreateLoad.jsx:1808, 1843-1844, 1992`.
- **Reproduce:** Make the remote draft save/delete endpoint fail while local storage remains available.
- **Expected:** Indicate that only local persistence succeeded, or that remote deletion failed.
- **Actual:** Remote errors are swallowed and the UI reports saved/discarded.
- **Suggested fix:** Surface the remote sync result and distinguish local-only drafts from server-persisted drafts.

### Low — Additional swallowed operational writes

- `Hero-Frontend-frontend/src/components/Dispatcher/FleetMonitor.jsx:158`: failed driver location-message POST is swallowed before adding a local active event.
- `Hero-Frontend-frontend/src/components/Dispatcher/Loads.jsx:442`: failed trailer-attach POST is swallowed after load assignment.
- `Hero-Frontend-frontend/src/components/DriverDashboard/PickupLoading.jsx:508`: failed compromised-item alert message is swallowed before attempting the item flag update.

For each, a rejected write can leave the UI or related records out of sync; surface the failure or explicitly mark the action as partially completed.

## Re-check later

- Perform the manual UI checklist below after the other agent's frontend/archiving-script work has settled. No browser or browser automation was used in this QA.
- Re-run the Vite build after concurrent frontend edits are complete.
- Tenant DELETE isolation was not probed against an existing QA record because database deletion is prohibited. A fresh nonexistent driver UUID was used only for the driver-role authorization probe.

## Manual click-test checklist

1. **Company Admin → Drivers:** Add a driver without a password; confirm the temporary password is shown and is not `123456`.
2. **Company Admin → Loads → Create Load:** Enter a customer, two stops, one item, rate 1500, driver and truck; save and verify every field persists after reopening.
3. **Dispatch:** Dispatch the load and confirm it appears in the assigned driver's jobs.
4. **Driver Portal → Jobs/POD:** Confirm pickup, submit delivery POD, then verify the load status and POD.
5. **Customer Invoices and Accounts Portal:** Verify subtotal 1500, GST 150 and total 1650 in both screens.
6. **Company Admin Payroll and Driver Portal Payroll:** Compare the same driver's pay period; investigate the discrepancy listed above.
7. **Customer Portal → Messages / Dispatcher Communication Depot:** Send a customer message and confirm dispatch can see it.
8. **Warehouse:** Submit a safety checklist and add stock under a warehouse sub-location.
9. **Fleet Monitor / Command Centre:** Confirm displayed drivers, vehicles and depots are real records; verify no dummy names such as John Smith, Scania or Sydney Depot appear.
10. **Logout/login persistence:** Log out and back in; confirm the correct account, tenant and server-backed data remain.
11. **Second-company isolation:** Log in as the Beta admin and verify Alpha loads, drivers, customers, vehicles and invoices are not visible or editable.

## QA records created

All records below belong to this run (`20261222085342db4d` for Alpha and the corresponding Beta run suffix). They were not deleted. The unauthorized PUT probes changed the Alpha QA load's notes; that record is explicitly identified below.

| Group | Record | Name/reference | ID |
|---|---|---|---|
| Alpha | Company | QA-Alpha Transport | `523cb7d2-fdca-4a2a-b51c-bd64bdb601a5` |
| Alpha | Company admin user | QA-Alpha Transport Admin | `17a5432b-6fb8-48ac-8dc0-ff18574b3c69` |
| Alpha | Driver user | QA-Alpha Driver | `ee52c068-5e4f-4bb6-a556-3bf1520532cb` |
| Alpha | Branch | QA-Alpha Branch | `ba512b02-613b-4bc8-811f-9f5883a9316b` |
| Alpha | Customer | QA-Alpha Customer | `0d3a634f-4116-4ea0-82c2-b8b0f0ace394` |
| Alpha | Rate card | QA-Alpha Freight Rate | `ca1beeaf-fddb-4cfe-b459-7f9b67241692` |
| Alpha | Truck | QA-Alpha Truck | `4b0c94ec-1cce-4efc-a845-becbc04f9cd3` |
| Alpha | Trailer | QA-Alpha Trailer | `45a40099-e243-4b57-a100-5f33eff8ac11` |
| Alpha | Driver | QA-Alpha Driver | `b9dc0530-9d3d-4e1f-b3b5-7f103b01d42c` |
| Alpha | Pre-start checklist | QA-Alpha Checklist | `aa85e40c-4b9d-439b-bd52-ddb9bb5f1297` |
| Alpha | Load | QA-ALPHA-LOAD-20261222085342DB4D | `e165277a-34cc-4d3f-ad78-787791da0240` |
| Alpha | Auto-created invoice | QA invoice; invoice number `INV-2026-15577` | `59713b38-6d40-4bed-a56d-a6086e172e37` |
| Alpha | Pay period | QA-Alpha Pay Period | `c9cf55f7-8637-4044-a6e8-c5db0141e224` |
| Alpha | Customer portal user | QA-Alpha Customer User | `ed221ac4-96c2-49cb-bd21-5b35ad547308` |
| Alpha | Customer message | QA-Alpha Customer Message | `66199b63-9295-457a-b3cc-0a3410938309` |
| Alpha | Driver message | QA-Alpha Driver Message | `e0586560-cf04-43d0-8e69-d686c7c061ee` |
| Alpha | Dispatch conversation | QA-Alpha Dispatch Conversation | `21d3fe5b-bd0c-4133-b59a-855a7af256f7` |
| Alpha | Warehouse | QA-Alpha Warehouse | `a9b34ff2-4460-46de-97bf-a468d1bf2fb3` |
| Alpha | Warehouse sub-location | QA-Alpha Sub-location | `9b3eeec7-aff7-4b53-b709-554c9b559e22` |
| Alpha | Warehouse stock | QA-Alpha Stock | `b3d2e61f-c319-4372-98f8-2a54ea86775e` |
| Alpha | Warehouse safety checklist | QA-Alpha Warehouse Checklist | `a02fbef8-7231-4b07-8e94-b150f8f5ad2a` |
| Alpha | Unauthorized driver-created load | QA-SECURITY-DENIED-20261222085342db4d | `d517f168-d850-4edb-9d75-4e5df0217912` |
| Beta | Company | QA-Beta Logistics | `59b2c355-9644-4961-a7e1-94aeaadfd585` |
| Beta | Company admin user | QA-Beta Logistics Admin | `158f03ae-0405-4403-a020-40d03ae8d3f7` |
| Beta | Driver user | QA-Beta Driver | `446417cb-a59d-4f69-b7a8-ba46f22e6572` |
| Beta | Customer | QA-Beta Customer | `3c096060-bd91-4d22-9d39-c7c1f2223575` |
| Beta | Truck | QA-BETA-TRUCK-202612220855085eb3 | `29480276-0c2f-4c9d-804b-ce39f15a958c` |
| Beta | Driver | QA-Beta Driver | `fdf73817-b95b-49fd-8267-d72ad285b927` |

Additional child/related rows verified with read-only database queries:

| Parent | Related record | ID |
|---|---|---|
| Alpha load | Pickup stop | `201662b5-cf79-48a0-9748-a65840b80ae9` |
| Alpha load | Delivery stop | `d82dd680-72b0-4ab5-a7c1-6b527d4ae99a` |
| Alpha load | Freight item | `4fc6d44b-865a-4a79-9b49-3c9612320867` |
| Alpha pre-start checklist | Failed checklist item | `a2aa6d19-b534-40e5-b3c8-cebc4ab7ca89` |
| Alpha driver | Timesheet | `5ae60a06-176a-44bd-94fe-d1d744a78d28` |
| Alpha timesheet | Clock-in event | `68be43a1-0e7f-40e8-bcd8-7688fb78369a` |
| Alpha timesheet | Break-start event | `418c3140-5dd2-4459-8235-5f5117e6d024` |
| Alpha timesheet | Break-end event | `e6753e02-516d-4eca-ba0e-2522abb532f5` |
| Alpha timesheet | Clock-out event | `3e6e8bef-679a-434c-a9b4-48688a12b715` |
| Alpha timesheet | Note event | `0d66b4cb-adf4-4ed6-bf96-29403b416cee` |
| Alpha driver | Dispatch notification | `1efbc5b5-cc4f-445f-881f-09a98505d1d0` |
| Alpha load | Delivery POD | `00136d99-9910-4df7-9938-e9ac631cf6da` |

The duplicate-driver, duplicate-load, cross-tenant relationship and wrong-password probes created no additional application records. The driver DELETE probe used a fresh nonexistent UUID and deleted nothing.
