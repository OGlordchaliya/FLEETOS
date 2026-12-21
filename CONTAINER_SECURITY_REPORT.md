# FleetOS — Container Security & Trivy Scanning Report

**Report Date:** 2026-12-21  
**Local Host Constraint:** Docker CLI / daemon is **not installed** on the local Windows workstation (`B-12` `ACCEPTED_RISK`). Local container builds and Trivy image execution therefore run inside **GitHub Actions CI** (`ubuntu-latest` — Run `#49` pending push).

---

## 1. Container Hardening Controls Implemented

| Control | `apps/api/Dockerfile` | `apps/web/Dockerfile` | Evidence / Verification |
|---|---|---|---|
| **Base Image** | `node:22-alpine` (maintained LTS line) | `node:22-alpine` (maintained LTS line) | Multi-stage build; monitor upstream minor/patch updates via Trivy |
| **Root `.dockerignore`** | Applied (created `2026-12-21`) | Applied (created `2026-12-21`) | Blocks `.git`, `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.crt`, `*.p12`, `*.pfx`, `*.jks`, `secrets/`, `backups/`, `*.dump`, `node_modules/`, `dist/`, `.next/` |
| **Dev-Dependency Pruning** | `prod-deps` stage (`npm ci --omit=dev`) | **`prod-deps` stage (`npm ci --omit=dev`) added `2026-12-21`** | Eliminates `typescript`, `vitest`, `eslint`, `tailwindcss`, `jsdom` from runtime images |
| **Non-Root Runtime User** | `USER node` (UID != 0) | `USER node` (UID != 0) | Verified by `grep "^USER node"` + runtime `id -u` check in CI Step `15` |
| **Healthcheck** | `GET /api/v1/health/ready` (`wget`) | **`GET /` (`wget`) added `2026-12-21`** | Verified by `grep "^HEALTHCHECK"` in CI Step `15` |
| **Exposed Ports** | `4000` (API/WS; TCP `5027` disabled by default) | `3000` (Next.js) | `docker-compose.yml` binds all local service ports to `127.0.0.1:` |
| **Image Secret Hygiene** | Checked post-build (`find /app ...`) | Checked post-build (`find /app ...`) | Fails CI if `.env`/`.pem`/`.key` exists in `/app` |

---

## 2. Automated Trivy Configuration (`.github/workflows/ci.yml`)

- **Pinned Scanner Digest:** `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36` *(verified live from Docker Hub v2 API on `2026-12-21`)*.
- **Targets Scanned:** `fleetos-api:ci-check` and `fleetos-web:ci-check` (OS packages + Node.js application libraries).
- **Flags:** `image --scanners vuln --severity HIGH,CRITICAL --format json --output /reports/trivy-<target>.json` (**NO** `--ignore-unfixed`, zero silent suppression).
- **Outputs & Thresholds:**
  - Machine-readable JSON artifacts uploaded via `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` (`trivy-container-reports`, `retention-days: 30`, `if: always()`).
  - Readable summary emitted to `$GITHUB_STEP_SUMMARY` and `::notice title=Trivy Scan Results::`.
  - **Failure threshold:** `CRITICAL > 0` fails the CI job (`exit 1`); `HIGH > 0` emits an explicit `::warning` annotation pending triage/remediation.

---

## 3. Scan Status Classification (Honest)

- **Local Execution:** *Skipped — Docker CLI/daemon unavailable on Windows host (`B-12`).*
- **CI Execution (`Run #49`):** *Pending push of this commit.* Do **not** treat Trivy scanning as passed until Run `#49` finishes and its `trivy-container-reports` JSON counts are inspected directly.
- **Note on `apps/web/Dockerfile`:** Because `apps/web/next.config.ts` exists, CI Run `#49` verifies `docker build -f apps/web/Dockerfile`; runtime `next start` under `--omit=dev` should also be smoke-verified in staging before production deployment.
