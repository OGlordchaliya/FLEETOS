# FleetOS — CI/CD Evidence Reconciliation Report

**Reconciliation Date:** 2026-12-21  
**Repository:** `OGlordchaliya/FLEETOS` (`https://github.com/OGlordchaliya/FLEETOS.git`)  
**Source of Truth:** Live GitHub Actions REST API (`/actions/runs`, `/jobs/{id}`, `/check-runs/{id}/annotations`), verified directly against `git log`.

---

## 1. Why ZIP 16 Showed Inconsistent Run References

Previous documentation inside commit `c44f26f` (`PHASE_D_STAGE2_CI_VERIFICATION_REPORT.md`, `PHASE_D_STAGE2_GITHUB_PUSH_REPORT.md`, `PROJECT_STATUS.md`, `MASTER_ISSUE_REGISTER.md`) recorded **Run `#47` (`50658901422` on `3d6f1a7`)** as the latest verified baseline *inside the committed files*, because Run `#48` only starts **after** pushing `c44f26f` (avoiding an infinite self-referential commit loop). Meanwhile, the post-push completion summary correctly reported **Run `#48` (`50739709979`)**. This report permanently reconciles **Runs `#39` through `#48`** with exact API-verified metadata.

---

## 2. Exact Verified GitHub Actions Run Table

| Run | Run ID | Commit SHA | Workflow | Branch / Event | Result | Live Integration (`Step 14`) / Key Evidence | Classification |
|---:|---|---|---|---|---|---|---|
| `#39` | `49883347111` | `8e2c73eeef3c99e3d9b658730169100017b5fd5d` | `FleetOS CI` | `main` / `push` | **`completed / success`** | `27/27` live specs; `M-01` restore drill green (`2026-12-16T19:21:33Z`) | Historical |
| `#40` | `49884643883` | `3ca189ded93fc5fa6d47e097d100edc97829f852` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Register docs sync (`2026-12-16T19:27:46Z`) | Historical |
| `#41` | `50117524454` | `fb22a350d678043a8cf6316b46247077ca1110ab` | `FleetOS CI` | `main` / `push` | `completed / failure` | Caught bug fixed in `4d0c125` (`2026-12-17T17:45:02Z`) | Historical |
| `#42` | `50119322112` | `4d0c125d21a98f12e693f42c52adce5f433b6173` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Backend remediation Pass 1 (`2026-12-17T17:53:55Z`) | Historical |
| `#43` | `50126028295` | `44eee7642ff914d1f29f9ace83a55604c96e8c6c` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Backend remediation Pass 2 (`2026-12-17T18:26:31Z`) | Historical |
| `#44` | `50331517917` | `6708b7ea9bbe10a74f00524e0dd76db4ba37517a` | `FleetOS CI` | `main` / `push` | **`completed / success`** | Initial Stage 2 ZIP 14 (`2026-12-18T15:52:55Z`) | Historical |
| `#45` | `50644889620` | `bc78f54811dedfba3ab9357abf0fafe322c42901` | `FleetOS CI` | `main` / `push` | `completed / failure` | Caught real PG `42501` on `gps_devices` (`26/27` passed, `2026-12-20T15:37:08Z`) | Historical |
| **`#46`** | **`50646048166`** | **`72832d5613004afafcdcf74570fd6d2e889d6f91`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` steps, `27/27` live specs, `M-01` restore green (`2026-12-20T15:48:04Z`–`15:52:49Z`, ZIP 15 baseline) | Historical |
| **`#47`** | **`50658901422`** | **`3d6f1a79e37101409cc28a2c68070726b971530a`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` steps (Job `156317042483`), `27/27` live specs, `M-01` `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10` (`2026-12-20T17:48:01Z`–`17:51:42Z`) | Historical |
| **`#48`** | **`50739709979`** | **`c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` steps (Job `156571820544`), `27/27` live specs (`0` failed, `0` skipped, `0` todo), `M-01` `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10` (`2026-12-21T06:01:58Z`–`06:06:59Z`) — **ZIP 16 verified HEAD before this security hardening commit** | **Verified Current Baseline** *(superseded on push of this hardening pass by Run `#49`)* |

> **Unauthenticated `/logs` API Limitation:** Public unauthenticated requests to `/actions/runs/{id}/logs` return `HTTP 403`. Live test counts, warnings, and restore-drill metrics are verified directly from `/jobs/{id}` and `/check-runs/{id}/annotations` (`::notice::` / `::warning::` / `::error::` emitted by the workflow).

---

## 3. Workflow Hardening Applied (`2026-12-21` — Pending Verification on Run `#49`)

Changes to [.github/workflows/ci.yml](./.github/workflows/ci.yml):
1. **Immutable Action SHA Pinning (`AUDIT-NEW-12` + Node.js 24 upgrade):**
   - `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`
   - `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`
   - `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`
2. **Least-Privilege Permissions:** Preserved top-level `permissions: contents: read`.
3. **Both API & Web Container Builds + Secret Hygiene Gate:** Builds both `fleetos-api:ci-check` and `fleetos-web:ci-check`, verifies `.dockerignore`, `USER node`, `HEALTHCHECK`, non-root UID (`!= 0`), and scans `/app` inside both images for `.env`/`.pem`/`.key` leakage.
4. **Automated Trivy Container Scanning (`M-05`):** Scans both images using digest-pinned `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36` (`--scanners vuln --severity HIGH,CRITICAL --format json`, zero `--ignore-unfixed` suppression), fails (`exit 1`) on `CRITICAL`, warns on `HIGH`, emits `$GITHUB_STEP_SUMMARY` + `::notice::`, and uploads JSON artifacts (`trivy-container-reports`, 30 days).
5. **Dual Dependency Audits:** Runs both `npm audit --omit=dev --json` and `npm audit --json`, failing (`exit 1`) on any `CRITICAL` advisory and warning on remaining `HIGH` advisories (`2` mobile build-time deps).
6. **Skipped-Test Separation Preserved:** Step `14` still strictly requires `total >= 27`, `failed=0`, `skipped=0`, `todo=0`. Local Windows runs explicitly report the `27` skipped live-infra specs separately.
