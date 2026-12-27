# FleetOS — CI/CD Pipeline Security Review

**Review Date:** 2026-12-27  
**Workflow Reviewed:** [.github/workflows/ci.yml](./.github/workflows/ci.yml) (`FleetOS CI` — 7-Job Isolated Security & Quality Pipeline w/ `AUDIT-NEW-32` & `AUDIT-NEW-33` Hardening)  
**Scope:** Permissions, job independence, action/scanner pinning, secrets hygiene, strict 11-field exception validation (`AUDIT-NEW-32`), fault-resilient release-gate evaluation (`AUDIT-NEW-33`), independent API/Web container HTTP smoke, and explicit `BLOCKED`/`MISSING_REPORT`/`INVALID_REPORT`/`NOT_RUN` decision state guarantees.

---

## 1. GitHub Actions Security Checklist

| Control | Implementation Status | Evidence / Details |
|---|---|---|
| **Least-Privilege `GITHUB_TOKEN`** | **VERIFIED** | Top-level `permissions: contents: read` restricts workflow write access globally. |
| **Immutable SHA Pinning (`AUDIT-NEW-12`)** | **VERIFIED (`Run #51`–`#53` + `v8.0.2`)** | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`, `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`, `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, `actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2`, `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`. |
| **Independent `dependency-audit` Job (`AUDIT-NEW-29`, `AUDIT-NEW-32`)** | **VERIFIED (`Runs #54`–`#56` + `task-7522`)** | `needs: []` ran completely independent of Docker builds & integration tests; fallback `--mode blocked` runs even if `npm ci` fails; strict 11-field exception binding (`AUDIT-NEW-32`) enforces exact `(workspace, package, installedVersion/range, advisoryIds, ownerApprovalRef, future expiresAt, reviewDate, controls)` (`task-7522` `exit=1` on `@fleetos/mobile:image-size@1.2.1` & `tar@7.5.24`). |
| **Independent `build-api-image` & `build-web-image` Jobs** | **VERIFIED (`Runs #54`–`#56`: Both `success`)** | Separate `needs: []` jobs verified `.dockerignore`, `USER node`, `HEALTHCHECK`, `/app` secret scan, AND live HTTP probes (`GET /api/v1/health/live` `200` + `/ready` `503` on API; `GET /` `200` on Web). |
| **Independent `trivy-api` & `trivy-web` Jobs (`AUDIT-NEW-33`)** | **VERIFIED (`Runs #54`–`#56`: `0/0` & `0/0` + `ci-policy-gates.spec.ts`)** | `needs: [build-*-image]`, `if: ${{ !cancelled() }}`. Emit `PASS`, `FAIL`, `BLOCKED`, `MISSING_REPORT`, or `INVALID_REPORT` on corrupt/empty/missing Trivy outputs and guarantee summary emission even on scanner crash before artifact upload. |
| **Mandatory `release-gate` Job (`AUDIT-NEW-33`)** | **VERIFIED (`Run #57`: `52090100473`, Job `161068039749` + `ci-policy-gates.spec.ts` `10/10`)** | `needs: [app-verify, dependency-audit, build-api-image, build-web-image, trivy-api, trivy-web]`, `if: ${{ !cancelled() }}`. Zero `continue-on-error`; evaluates all 6 jobs, artifact download status (`RESULT_DOWNLOAD_REPORTS`), and structured JSON schemas across all 6 canonical states (`PASS`, `FAIL`, `BLOCKED`, `NOT_RUN`, `MISSING_REPORT`, `INVALID_REPORT`) and ALWAYS writes/uploads `release-gate-decision.json` (verified live `1,873` B artifact uploaded on `BLOCKED` exit 1). |
| **Secret Access & Rotation** | **VERIFIED (`Run #51`–`#53`)** | Zero static CI secrets; `app-verify` & `build-api-image` generate ephemeral credentials per run via `openssl rand` and mask with `::add-mask::`. |
| **Pull-Request & Fork Safety** | **VERIFIED** | Triggered on `push`/`pull_request` to `main` with `contents: read` (`pull_request_target` is NOT used). |
| **Deployment Secrets / Environment Protection** | **PENDING (`M-06`)** | Future staging/production CD workflows must use protected GitHub Environments with required manual approvers and OIDC/secret manager auth (never static `.env` secrets). |
