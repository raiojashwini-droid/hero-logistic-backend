# HERO – Role Permission Matrix (RBAC)

**Where the rules live:** `src/config/rbacPolicy.js`
**Where they are enforced:** `src/middlewares/rbacGuard.js`, mounted in `index.js` before every API router (`/api/v1` and `/api`, including the warehouse-inventory mount).

## How a request is decided
1. No token, or an invalid token: the guard lets the request through, and the router still returns 401 or serves the public route. Login and public pages behave as before.
2. `SUPER_ADMIN`: always allowed.
3. The role is listed for the route group in `ROUTER_POLICY`: allowed.
4. The exact method and route are listed for the role in `ROUTE_EXCEPTIONS`: allowed.
5. Anything else gets `403 { success:false, error:{ message:"You do not have permission to perform this action." } }`.

The policy was generated from every API call the frontend actually makes, per portal, so every screen keeps working.

## Who can use what (summary)
| Area | Roles |
|---|---|
| Platform (`/companies`, `/subscription-plans`, `/billing-records`, `/features`, `/promo-codes`, …) | SUPER_ADMIN, PLATFORM_OWNER, PLATFORM_ADMIN |
| CRM / Sales routes | SALES, ONBOARDING, PLATFORM_OWNER, PLATFORM_ADMIN, COMPANY_ADMIN |
| `/driver-portal` | DRIVER |
| `/company-admin`, `/users`, `/drivers` | COMPANY_ADMIN, DISPATCHER, ACCOUNTS, WAREHOUSE, YARD |
| `/loads`, `/vehicles`, `/branches` | COMPANY_ADMIN, DISPATCHER, WAREHOUSE, YARD |
| `/customer-invoices` | COMPANY_ADMIN, DISPATCHER |
| `/accounts` | COMPANY_ADMIN, ACCOUNTS |
| `/auth`, `/upload` | any logged-in user |
| Other company routers no screen uses | COMPANY_ADMIN only |

Exact-route exceptions (only the calls their screens make):
- **CUSTOMER:** portal data, company documents, company loads (view, book, edit), own users, invoices list, support, messages, and `DELETE /loads/:id`.
- **DRIVER:** `GET /loads/:id`, asset maintenances, leave requests, offline sync, issue reporting.
- **SALES:** messages and broadcasts, notification templates, `GET /users`.
- **All company roles:** `GET /audit-logs` (header notifications), `GET /themes`, `GET /white-label-configs`.

See `src/config/rbacPolicy.js` for the full list.

## Extra checks inside controllers
- **Users (`UserController`):** only COMPANY_ADMIN and SUPER_ADMIN can create, promote, edit or delete a COMPANY_ADMIN user.
  - Other staff must send a valid role.
  - No one except COMPANY_ADMIN and SUPER_ADMIN can change their own role.
  - A CUSTOMER can only see, create, edit and delete CUSTOMER-role users.
- **Loads:** a CUSTOMER can delete a load only while it is DRAFT, REQUESTED or PLANNED.

## Adding a new screen or API
Add the role to the router group in `ROUTER_POLICY`, or add an exact `{ method, path, roles }` entry to `ROUTE_EXCEPTIONS`. If you skip this, the new API returns 403 for every role except COMPANY_ADMIN and SUPER_ADMIN.
