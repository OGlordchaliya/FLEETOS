# FleetOS — Testing Report

**Report Date:** 2026-12-05  
**Phase:** Phase 1 — Project Inspection

---

## 1. Executed Commands & Observed Results

| Check | Command | Exit Code | Result | Notes |
|---|---|---|---|---|
| Workspace Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | `@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types` all passed `tsc --noEmit`. |
| Workspace Lint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` ESLint (`0` errors) and `@fleetos/web` `next lint` (`No ESLint warnings or errors`). |
| Workspace Build | `npm.cmd run build` | `1` | **FAIL** | `@fleetos/api` `nest build` failed (`apps/api/tsconfig.build.json` has stray ` m{` on line 1 + Windows path separator mismatch `D:/... === D:\...`). `@fleetos/web`, `@fleetos/map-core`, and `@fleetos/shared-types` builds succeeded. |
| Unit Tests | `npm.cmd test` | `0` | **PASS (1 test)** | `@fleetos/api` Vitest ran `test/health.service.spec.ts` (1/1 passed). No tests exist yet for web, mobile, auth, tenant isolation, or fleet modules. |
| Dependency Security Audit | `npm.cmd audit --omit=dev` | `1` | **WARN (32 vulns)** | 29 moderate, 3 high vulnerabilities reported in transitive packages (`tar`, `postcss`, `glob`, `uuid`, `minimatch`). Blocked inside offline sandbox; succeeded outside sandbox. |

---

## 2. Coverage Gaps

- **Integration tests:** Not yet implemented (0%).
- **Cross-tenant & RBAC security tests:** Not yet implemented (0%).
- **E2E tests (Playwright):** Not yet implemented (0%).
- **Mobile runtime/device tests:** Not yet executed (no Expo emulator/device run yet).
- **Backup & recovery tests:** Not yet implemented (no database active yet).
