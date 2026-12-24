# FleetOS — CI/CD Evidence Reconciliation Report

**Reconciliation Date:** 2026-12-24  
**Repository:** `OGlordchaliya/FLEETOS` (`https://github.com/OGlordchaliya/FLEETOS.git`)  
**Source of Truth:** Live GitHub Actions REST API (`/actions/runs`, `/jobs/{id}`, `/check-runs/{id}/annotations`, `/artifacts`), verified directly against `git log`.

---

## 1. Why Earlier Documentation Varied & Full Run History

1. Inside commit `c44f26f`, pre-push markdown cited **Run `#47`** while the post-push completion summary reported **Run `#48`** (`50739709979`).
2. Inside commit `a90868d` (ZIP 17 / ZIP 18), markdown cited **Run `#48`**; **Run `#49` (`50744475562`)** ran on `a90868d` and **failed cleanly in Step `16` (Trivy container scan)** after Steps `1`–`15` passed!
3. Commit `8b4475a` (**Run `#50` / `51606785452`**) passed Steps `1`–`13` and failed Step `14` (`phase-g-auth.integration.spec.ts:181` concurrent reset password selection).
4. Commit `ce32096` (**Run `#51` / `51608110313`**) **passed all `22/22` steps**, including `27/27` live specs, Trivy **`critical=0, high=0`** on both images, and `M-01` restore drill.
5. Commit `97f1f6d` (**Run `#52` / `51626354389`**) **passed all `22/22` steps** (`27/27` live specs, split `fleetos-api` & `fleetos-web` Trivy `critical=0, high=0`, `trivy-container-reports` `28,002` B, `M-01` restore drill `postgis=3.4 rls_tables=29 force_rls=29 roles=10`).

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
| **`#48`** | **`50739709979`** | **`c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `20/20` (Job `156571820544`), `27/27` live specs (`0` skipped), `M-01` `postgis=3.4 rls_tables=29 force_rls=29 roles=10` (`2026-12-21T06:01:58Z`–`06:06:59Z`) | Historical |
| **`#49`** | **`50744475562`** | **`a90868dafbec072501023626891ab902141d9816`** | `FleetOS CI` | `main` / `push` | **`completed / failure`** *(Step `16` Trivy gate)* | **Steps `1`–`15` & `17` PASSED** (`0` Node 20 warnings, `27/27` live specs `0` skipped); **Step `16` (Trivy)** caught `critical=1(fixable=1), high=37(fixable=37)` per image; **Step `18` (`M-01`)** skipped due to Step `16` failure (`2026-12-21T06:37:58Z`–`06:42:32Z`, Job `156587012595`, ZIP 18 HEAD) | Historical |
| **`#50`** | **`51606785452`** | **`8b4475a7f3daaa0b43785182f199f8084e69d252`** | `FleetOS CI` | `main` / `push` | **`completed / failure`** *(Step `14` test fixture)* | Steps `1`–`13` PASSED (`26/27` live specs; `phase-g-auth.integration.spec.ts:181` failed on concurrent reset winner `'A'` vs `'B'`). Steps `15`–`16`/`18` skipped (`2026-12-24T14:40:29Z`–`14:43:38Z`, Job `159508786580`). | Historical |
| **`#51`** | **`51608110313`** | **`ce32096b1c89fff5cccd6ef3c9b80ae7630dd2af`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | **`22/22` steps passed** (`Job 159513250223`, `2026-12-24T14:48:23Z`–`14:54:18Z`, ZIP 19 HEAD): **`total=27 passed=27 failed=0 skipped=0 todo=0`**, Trivy `0/0` API & Web (`trivy-container-reports` `27,990` B), `M-01` green | Historical |
| **`#52`** | **`51626354389`** | **`97f1f6dfe87ff4c5b963e369791535e020d40764`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | **`22/22` steps passed** (`Job 159574462969`, `2026-12-24T16:37:16Z`–`16:42:41Z`): includes `@fleetos/mobile` `3/3` in Step `12`, **`total=27 passed=27 failed=0 skipped=0 todo=0`** in Step `14` (incl. `AUDIT-NEW-27` live PG concurrent reset check in `phase-g-auth`), Step `15` API `main.js` + live `fleetos-web` HTTP `200` + `npm audit` (`prod crit=0 high=2`, `full crit=0 high=4`), Step `16` split `Trivy Scan (fleetos-api)` & `Trivy Scan (fleetos-web)` **`critical=0(fixable=0), high=0(fixable=0)`**, Step `17` **`trivy-container-reports` (`28,002` B, `expired=false`)**, Step `18` `M-01` **`postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**. | **Verified Code + CI Baseline (`97f1f6d`)** |

> **Unauthenticated `/logs` API Limitation:** Public unauthenticated requests to `/actions/runs/{id}/logs` return `HTTP 403`. Step conclusions, live test counts, Trivy notices, artifacts, and warnings are verified directly from `/jobs/{id}`, `/check-runs/{id}/annotations`, and `/artifacts`.

---

## 3. Remediations Verified in Runs `#51` & `#52` (`97f1f6d`)

1. **Verified in Run `#51` (`ce32096`):** `apk upgrade --no-cache` + stripping `npm`/`corepack`/`yarn` reduced Trivy findings from `critical=1, high=37` per image to **`critical=0, high=0`** on both `fleetos-api` and `fleetos-web`; live `fleetos-web` HTTP `200` boot check passed; atomic `/auth/refresh` CWE-362 race test (`phase-g-auth`) & suspended-org refresh deny passed in CI (`27/27`).
2. **Verified in Run `#52` (`97f1f6d`):** Concurrent `requestPasswordReset`/`confirmPasswordReset` user-row lock (`AUDIT-NEW-27`, verified live in `phase-g-auth`), Web & Mobile single-flight refresh mutexes (`AUDIT-NEW-02`/`03` incl. `@fleetos/mobile` `3/3` in Step `12`), DNS-pinned outbound OEM SSRF transport (`AUDIT-NEW-28`), and independent CI security step execution + split `Trivy Scan (fleetos-api)` / `Trivy Scan (fleetos-web)` notices (`AUDIT-NEW-29`).
