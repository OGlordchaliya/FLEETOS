# FleetOS — Container Security & Trivy Scanning Report

**Report Date:** 2026-12-24  
**Local Host Constraint:** Docker CLI / daemon is **not installed** on the local Windows workstation (`B-12` `ACCEPTED_RISK`). Local container builds and Trivy image execution therefore run inside **GitHub Actions CI** (`ubuntu-latest`). **`apps/web` runtime (`node node_modules/next/dist/bin/next start apps/web`) was verified locally (`HTTP 200`, `7,125` bytes) on `2026-12-24`.**

---

## 1. Container Hardening Controls Implemented

| Control | `apps/api/Dockerfile` | `apps/web/Dockerfile` | Evidence / Verification |
|---|---|---|---|
| **Base Image** | `node:22-alpine` (`apk upgrade --no-cache`) | `node:22-alpine` (`apk upgrade --no-cache`) | Multi-stage build; `apk upgrade` added `2026-12-24` after Run `#49` caught `busybox/ssl_client` `1.38.0-r9->r12` |
| **Root `.dockerignore`** | Applied (created `2026-12-21`) | Applied (created `2026-12-21`) | Blocks `.git`, `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.crt`, `*.p12`, `*.pfx`, `*.jks`, `secrets/`, `backups/`, `*.dump`, `node_modules/`, `dist/`, `.next/` |
| **Dev-Dep Pruning & Tooling Removal** | `prod-deps` (`--omit=dev`) + stripped `npm`/`corepack`/`yarn` | **`prod-deps` (`--omit=dev`)** + stripped `npm`/`corepack`/`yarn` + **`node ... next start`** | Eliminates dev deps AND removes base-image global `npm`/`yarn` `brace-expansion@2.0.2` CVEs found by Trivy in Run `#49` |
| **Non-Root Runtime User** | `USER node` (UID != 0) | `USER node` (UID != 0) | Verified by `grep "^USER node"` + runtime `id -u` check in CI Run `#49` Step `15` |
| **Healthcheck & Runtime Boot** | `GET /api/v1/health/ready` (`wget`) | **`GET /` (`wget`)** + live container smoke test | Verified `next start` locally (`HTTP 200`) & live CI boot check added in `.github/workflows/ci.yml` |
| **Exposed Ports** | `4000` (API/WS; TCP `5027` disabled by default) | `3000` (Next.js) | `docker-compose.yml` binds all local service ports to `127.0.0.1:` |
| **Image Secret Hygiene** | Verified clean in Run `#49` Step `15` | Verified clean in Run `#49` Step `15` | Fails CI if `.env`/`.pem`/`.key` exists in `/app` |

---

## 2. Automated Trivy Scan Evidence (`Run #49` Diagnosed -> `Run #51` Clean `0/0`)

- **Pinned Scanner Digest:** `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`.
- **Run `#49` (`50744475562`, `a90868d`, `2026-12-21`) Actual Scan Output (Baseline Diagnosis):**
  - `fleetos-api:ci-check`: `critical=1 (fixable=1), high=37 (fixable=37)`
  - `fleetos-web:ci-check`: `critical=1 (fixable=1), high=37 (fixable=37)`
  - Previewed CVEs: Alpine `CVE-2026-124747` (`busybox`, `busybox-binsh`, `ssl_client` `1.38.0-r9 -> 1.38.0-r12`) and global base-image `brace-expansion@2.0.2`. Artifact `trivy-container-reports` (`79,506` bytes) uploaded.
- **Run `#51` (`51608110313`, `ce32096`, `2026-12-24`) Post-Remediation Verified Clean Output:**
  - `fleetos-api:ci-check`: **`critical=0 (fixable=0), high=0 (fixable=0)`**
  - `fleetos-web:ci-check`: **`critical=0 (fixable=0), high=0 (fixable=0)`**
  - `trivy-container-reports` artifact uploaded (`27,990` bytes, `expired=False`), live `fleetos-web:ci-check` booted and returned HTTP `200`, zero `/app` leaked env/key files, non-root `USER node` (`UID != 0`).
- **Runs `#52` (`51626354389`, `97f1f6d`) & `#53` (`51630243343`, `512bb7a`, `2026-12-24`) Trivy Results:** Passed `22/22` steps with separate `Trivy Scan (fleetos-api)` and `Trivy Scan (fleetos-web)` notices (**`critical=0(fixable=0), high=0(fixable=0)`** each) and `trivy-container-reports` (`28,002` / `27,982` B).
- **Isolated Container Build & Trivy Architecture Verified (`Run #54` / `51636871026`, `61aba79`):** `build-api-image` (`159609628109`, live `/api/v1/health/live` `200` & fail-closed `/ready` `503`) and `build-web-image` (`159609627803`, live HTTP `200`) both succeeded independently; `trivy-api` (`159610146453`) and `trivy-web` (`159610490834`) both passed **`critical=0(fixable=0), high=0(fixable=0)`** (`trivy-api-reports` `16,657` B, `trivy-web-reports` `12,059` B), proving `AUDIT-NEW-29` & `AUDIT-NEW-30` end-to-end.
