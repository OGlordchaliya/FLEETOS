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
5. Commit `97f1f6dfe87ff4c5b963e369791535e020d40764` (**Run `#52` / `51626354389`**) **passed all `22/22` steps** (`27/27` live specs, split `fleetos-api` & `fleetos-web` Trivy `critical=0, high=0`, `trivy-container-reports` `28,002` B, `M-01` restore drill `postgis=3.4 rls_tables=29 force_rls=29 roles=10`).
6. Commit `512bb7a5faaff50bea00fcefa5032de98fb9cc1a` (**Run `#53` / `51630243343`**) **passed all `22/22` steps** (`27/27` live specs, Trivy `0/0`, `trivy-container-reports` `27,982` B, `M-01` green) — last legacy monolithic CI run.
7. Commit `61aba79e1eadbdeaf5211abe85d743360c531403` (**Run `#54` / `51636871026`**) **executed and proved the 7-job isolated CI architecture**: `5/7` independent jobs **PASSED** (`app-verify` w/ `27/27` live specs + `M-01`, `build-api-image` w/ live `/health/live` `200` + `/ready` `503` in Docker, `build-web-image` w/ live `GET /` `200`, `trivy-api` `0/0`, `trivy-web` `0/0`), while `dependency-audit` and `release-gate` **cleanly enforced `BLOCKED` (`failure`)** on unapproved `@fleetos/mobile` `tar@7.5.24` & `image-size@1.2.1` (`AUDIT-NEW-31`), uploading all **6** distinct job/report artifacts.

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
| **`#52`** | **`51626354389`** | **`97f1f6dfe87ff4c5b963e369791535e020d40764`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | **`22/22` steps passed** (`Job 159574462969`, `2026-12-24T16:37:16Z`–`16:42:41Z`, ZIP 21 code commit): `@fleetos/mobile` `3/3`, **`total=27 passed=27 failed=0 skipped=0 todo=0`**, split API/Web Trivy **`0/0`**, **`trivy-container-reports` (`28,002` B)**, `M-01` **`postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`** | Historical *(ZIP 21 Baseline)* |
| **`#53`** | **`51630243343`** | **`512bb7a5faaff50bea00fcefa5032de98fb9cc1a`** | `FleetOS CI` | `main` / `push` | **`completed / success`** | `22/22` steps (`Job 159587464915`, `2026-12-24T17:01:37Z`–`17:06:39Z`): `27/27` live specs, API/Web Trivy **`0/0`**, **`trivy-container-reports` (`27,982` B)**, `M-01` green | Legacy Monolithic CI Baseline |
| **`#54`** | **`51636871026`** | **`61aba79e1eadbdeaf5211abe85d743360c531403`** | `FleetOS CI` | `main` / `push` | **`completed / failure`** *(Expected Policy Gate Block on `AUDIT-NEW-31`)* | **7 isolated jobs (`2026-12-24T17:43:06Z`–`17:46:41Z`, `3m35s`):** `app-verify` (`159609627425`, **`success`**, `27/27` live specs + `M-01`), `build-api-image` (`159609628109`, **`success`**, Docker `/health/live` `200` + `/ready` `503`), `build-web-image` (`159609627803`, **`success`**, Docker `GET /` `200`), `trivy-api` (`159610146453`, **`success`**, **`0/0`**), `trivy-web` (`159610490834`, **`success`**, **`0/0`**); `dependency-audit` (`159609627918`, **`failure`**, `BLOCKED` on `@fleetos/mobile` `tar`/`image-size`); `release-gate` (`159611291242`, **`failure`**, `BLOCKED`). **6 artifacts uploaded:** `dependency-audit-reports` (`15,961` B), `trivy-api-reports` (`16,657` B), `trivy-web-reports` (`12,059` B), `release-gate-decision` (`1,116` B), `fleetos-api-image` (`120,322,777` B), `fleetos-web-image` (`188,773,126` B) | **Latest Verified 7-Job Isolated CI Run** |

> **Unauthenticated `/logs` API Limitation:** Public unauthenticated requests to `/actions/runs/{id}/logs` return `HTTP 403`. Step conclusions, live test counts, Trivy notices, artifacts, and warnings are verified directly from `/jobs/{id}`, `/check-runs/{id}/annotations`, and `/artifacts`.

---

## 3. Isolated 7-Job Pipeline & Release-Gate Hardening (Verified in `Run #54`)

1. **Why `AUDIT-NEW-29` Was Reclassified (`VERIFIED` → `IMPLEMENTED` → `VERIFIED` in `Run #54`):** Runs `#52` and `#53` ran all steps in one job where `npm audit` and Docker validation shared Step 15 and API/Web Trivy shared Step 16. That prevented independent dependency auditing on Docker failure and prevented API Trivy execution if Web image build failed.
2. **Verified in **Run `#54` (`51636871026`)** via `.github/workflows/ci.yml` + `infra/scripts/ci-*.mjs`:** 7 isolated jobs (`app-verify`, `dependency-audit`, `build-api-image` w/ live `/health/live` `200` + `/health/ready` `503` smoke, `build-web-image` w/ live `GET /` `200` smoke, `trivy-api`, `trivy-web` w/ explicit `BLOCKED` recording if build fails, and mandatory `release-gate`) executed with `5/7` passing independently while `dependency-audit` & `release-gate` strictly failed closed on `AUDIT-NEW-31`, preserving all **6** artifacts. Also verified `jsdom@^29.1.1` / `parse5@8.1.1` remediation (`devOnlyHighOrCrit=0`) and production DI fixes on `PrismaService`/`EncryptionService`/`RedisService`/`AuthService` (`AUDIT-NEW-30`).
