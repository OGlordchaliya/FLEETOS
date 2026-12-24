# FleetOS — CI/CD Pipeline Security Review

**Review Date:** 2026-12-24  
**Workflow Reviewed:** [.github/workflows/ci.yml](./.github/workflows/ci.yml) (`FleetOS CI` — 7-Job Isolated Security & Quality Pipeline)  
**Scope:** Permissions, job independence, action/scanner pinning, secrets hygiene, independent dependency policy enforcement, independent API/Web container HTTP smoke, independent Trivy gates (`BLOCKED` state when build fails), and mandatory `release-gate`.

---

## 1. GitHub Actions Security Checklist

| Control | Implementation Status | Evidence / Details |
|---|---|---|
| **Least-Privilege `GITHUB_TOKEN`** | **VERIFIED** | Top-level `permissions: contents: read` restricts workflow write access globally. |
| **Immutable SHA Pinning (`AUDIT-NEW-12`)** | **VERIFIED (`Run #51`–`#53` + `v8.0.2`)** | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`, `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`, `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2`, `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`. |
| **Independent `dependency-audit` Job (`AUDIT-NEW-29`)** | **IMPLEMENTED *(Local Script Tested `task-7081`; CI Run `#54` Pending)*** | `needs: []` runs completely independent of Docker builds and PostgreSQL/integration tests via `infra/scripts/ci-dependency-audit.mjs`, writing `audit-root-prod.json`, `audit-root-full.json`, `audit-api-prod.json`, `audit-web-prod.json`, `audit-mobile-prod.json`, `audit-shared-types-prod.json`, `audit-map-core-prod.json`, and `dependency-audit-summary.json` (`retention-days: 30`, uploaded `if: ${{ !cancelled() }}`), failing on critical or unapproved high prod vulnerabilities per `security/owner-security-exceptions.json`. |
| **Independent `build-api-image` & `build-web-image` Jobs** | **IMPLEMENTED *(Local API/Web Boot Verified; CI Run `#54` Pending)*** | Separate `needs: []` jobs ensure Web failures never mask API container verification (or vice versa). Both check `.dockerignore`, `USER node` (`uid != 0`), `HEALTHCHECK`, `docker compose config --quiet`, `/app` secret scan, AND run live container HTTP probes (`GET /api/v1/health/live` `200` + fail-closed `/ready` `503` on API; `GET /` `200` on Web). |
| **Independent `trivy-api` & `trivy-web` Jobs** | **IMPLEMENTED *(Local Unit Tested `ci-policy-gates.spec.ts`; CI Run `#54` Pending)*** | `needs: [build-*-image]`, `if: ${{ !cancelled() }}`. Scan saved container images ONLY after their respective build succeeds, fail on **both `CRITICAL > 0` AND `HIGH > 0`**, upload separate `trivy-api-reports` / `trivy-web-reports` artifacts, and explicitly write `scanStatus: "BLOCKED"` (exit `1` — never `CLEAN`) when the upstream image build fails. |
| **Mandatory `release-gate` Job** | **IMPLEMENTED *(Local Unit Tested; CI Run `#54` Pending)*** | `needs: [app-verify, dependency-audit, build-api-image, build-web-image, trivy-api, trivy-web]`, `if: ${{ !cancelled() }}`. Zero `continue-on-error` anywhere; `infra/scripts/ci-release-gate.mjs` evaluates all 6 jobs + downloaded JSON reports, uploads `release-gate-decision`, and exits `1` whenever any gate or dependency policy is `BLOCKED`/`FAILED`. |
| **Secret Access & Rotation** | **VERIFIED (`Run #51`–`#53`)** | Zero static CI secrets; `app-verify` & `build-api-image` generate ephemeral credentials per run via `openssl rand` and mask with `::add-mask::`. |
| **Pull-Request & Fork Safety** | **VERIFIED** | Triggered on `push`/`pull_request` to `main` with `contents: read` (`pull_request_target` is NOT used). |
| **Deployment Secrets / Environment Protection** | **PENDING (`M-06`)** | Future staging/production CD workflows must use protected GitHub Environments with required manual approvers and OIDC/secret manager auth (never static `.env` secrets). |
