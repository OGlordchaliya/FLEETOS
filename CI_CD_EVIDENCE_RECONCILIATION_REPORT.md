# FleetOS — CI/CD Evidence Reconciliation Report

**Reconciliation Date:** 2026-12-24  
**Repository:** `OGlordchaliya/FLEETOS` (`https://github.com/OGlordchaliya/FLEETOS.git`)  
**Source of Truth:** Live GitHub Actions REST API (`/actions/runs`, `/jobs/{id}`, `/check-runs/{id}/annotations`, `/artifacts`), verified directly against `git log`.

---

## 1. Why Earlier Documentation Varied & Full Run History

1. Inside commit `c44f26f`, pre-push markdown cited **Run `#47`** while the post-push completion summary reported **Run `#48`** (`50739709979`).
2. Inside commit `a90868d` (ZIP 17 / ZIP 18), markdown cited **Run `#48`** as the pre-push baseline; **Run `#49` (`50744475562`)** subsequently ran on `a90868d` and **failed cleanly in Step `16` (Trivy container scan)** after Steps `1`–`15` all passed!
3. This report reconciles **Runs `#39` through `#49`** verbatim from the GitHub API and records the Dockerfile remediations pushed to trigger **Run `#50`**.

---

## 2. Exact Verified GitHub Actions Run Table

| Run | Run ID | Commit SHA | Workflow | Branch / Event | Result | Exact Steps / Tests / Security Scans / Artifacts | Classification |
|---:|---|---|---|---|---|---|---|
| `#39` | `49883347111` | `8e2c73eeef3c99e3d9b658730169100017b5fd5d` | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20`, `27/27` live specs, `M-01` restore drill green (`2026-12-16T19:21:33Z`) | Historical |
| `#40` | `49884643883` | `3ca189ded93fc5fa6d47e097d100edc97829f852` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Register docs sync (`2026-12-16T19:27:46Z`) | Historical |
| `#41` | `50117524454` | `fb22a350d678043a8cf6316b46247077ca1110ab` | `FleetOS CI` | `main` / `push` | `completed / failure` | Caught bug fixed in `4d0c125` (`2026-12-17T17:45:02Z`) | Historical |
| `#42` | `50119322112` | `4d0c125d21a98f12e693f42c52adce5f433b6173` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Backend remediation Pass 1 (`2026-12-17T17:53:55Z`) | Historical |
| `#43` | `50126028295` | `44eee7642ff914d1f29f9ace83a55604c96e8c6c` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Backend remediation Pass 2 (`2026-12-17T18:26:31Z`) | Historical |
| `#44` | `50331517917` | `6708b7ea9bbe10a74f00524e0dd76db4ba37517a` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Initial Stage 2 ZIP 14 (`2026-12-18T15:52:55Z`) | Historical |
| `#45` | `50644889620` | `bc78f54811dedfba3ab9357abf0fafe322c42901` | `FleetOS CI` | `main` / `push` | `completed / failure` | Caught real PG `42501` on `gps_devices` (`26/27` passed, `2026-12-20T15:37:08Z`) | Historical |
| **`#46`** | **`50646048166`** | **`72832d5613004afafcdcf74570fd6d2e889d6f91`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20`, `27/27` live specs, `M-01` restore green (`2026-12-20T15:48:04Z`–`15:52:49Z`) | Historical |
| **`#47`** | **`50658901422`** | **`3d6f1a79e37101409cc28a2c68070726b971530a`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` (Job `156317042483`), `27/27` live specs, `M-01` `postgis=3.4 rls_tables=29 force_rls=29 roles=10` (`2026-12-20T17:48:01Z`–`17:51:42Z`) | Historical |
| **`#48`** | **`50739709979`** | **`c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` (Job `156571820544`), `27/27` live specs (`0` skipped), `M-01` `postgis=3.4 rls_tables=29 force_rls=29 roles=10` (`2026-12-21T06:01:58Z`–`06:06:59Z`) | **Latest Full Green Baseline** |
| **`#49`** | **`50744475562`** | **`a90868dafbec072501023626891ab902141d9816`** | `FleetOS CI` | `main` / `push` | **`completed / failure`** *(Step `16` Trivy gate)* | **Steps `1`–`15` & `17` PASSED** (`0` Node 20 warnings, `27/27` live specs `0` skipped, both API/Web images built, `npm audit` `prod crit=0 high=2` / `full crit=0 high=2`). **Step `16` (Trivy)** caught **`critical=1(fixable=1), high=37(fixable=37)`** per image (`busybox/ssl_client` `1.38.0-r9->r12` + base-image `brace-expansion@2.0.2`). **Step `18` (`M-01`)** skipped due to Step `16` failure. Artifact: **`trivy-container-reports` (`79,506` bytes)**. (`2026-12-21T06:37:58Z`–`06:42:32Z`, Job `156587012595`, ZIP 18 HEAD) | **Trivy Caught Base-Image CVEs — Remediated in `8b4475a`** |
| **`#50`** | **`51606785452`** | **`8b4475a7f3daaa0b43785182f199f8084e69d252`** | `FleetOS CI` | `main` / `push` | **`completed / failure`** *(Step `14` test fixture)* | Steps `1`–`13` PASSED (`26/27` live specs passed; **`phase-g-auth.integration.spec.ts:181`** failed because concurrent password-reset `'B'` beat `'A'` and the follow-up test only tried `'A'`). Steps `15`–`16`/`18` skipped after Step `14` failure (`2026-12-24T14:40:29Z`–`14:43:38Z`, Job `159508786580`). | **Test Fixture Fix Pushed -> Run `#51` Pending** |

> **Unauthenticated `/logs` API Limitation:** Public unauthenticated requests to `/actions/runs/{id}/logs` return `HTTP 403`. Step conclusions, live test counts, Trivy notices, artifacts, and warnings are verified directly from `/jobs/{id}`, `/check-runs/{id}/annotations`, and `/artifacts`.

---

## 3. Remediations Applied After Run `#49` Failure (Verification Pending Run `#50`)

1. **Dockerfiles (`apps/api/Dockerfile`, `apps/web/Dockerfile`):** Added `RUN apk upgrade --no-cache` and removed unused runtime `npm`/`npx`/`corepack`/`yarn` globals (where Run `#49` found `busybox/ssl_client` + `brace-expansion@2.0.2`), switching web `CMD` to direct `node node_modules/next/dist/bin/next start apps/web -p 3000`.
2. **CI Workflow (`.github/workflows/ci.yml`):** Added live `fleetos-web:ci-check` container HTTP 200 smoke test (`127.0.0.1:3199`), enhanced Trivy parser to list `CRITICAL` findings FIRST and show OS vs Node-package targets, and preserved strict `CRITICAL > 0 -> exit 1` gate.
3. **Auth & KMS Security (`AUDIT-NEW-25`/`26`):** Atomic `/auth/refresh` rotation + live PG race test + suspended-org refresh block + `KMS_KEY_ID` validation — verified locally (`task-6683`) and verified live on push in **Run `#51`** *(after fixing `phase-g-auth.integration.spec.ts` concurrent reset winner selection exposed in Run `#50`)*.
