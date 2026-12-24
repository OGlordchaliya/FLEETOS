# FleetOS — CI/CD Pipeline Security Review

**Review Date:** 2026-12-24  
**Workflow Reviewed:** [.github/workflows/ci.yml](./.github/workflows/ci.yml) (`FleetOS CI`)  
**Scope:** Permissions, token isolation, action pinning, secrets hygiene, build/test coverage, Trivy container scanning, and artifact handling.

---

## 1. GitHub Actions Security Checklist

| Control | Implementation Status | Evidence / Details |
|---|---|---|
| **Least-Privilege `GITHUB_TOKEN`** | **VERIFIED** | Top-level `permissions: contents: read` restricts workflow write access globally. |
| **Immutable SHA Pinning (`AUDIT-NEW-12`)** | **VERIFIED (`Run #51`)** | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`, `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`, `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`. |
| **Node.js 24 Action Runtime** | **VERIFIED (`Run #49` & `#51`)** | Upgrading to `@v7.0.1`/`@v7.2.0` eliminated Node.js 20 deprecation warnings (`0` warnings in Runs `#49`–`#51`). |
| **Secret Access & Rotation** | **VERIFIED (`Run #51`)** | Zero static CI secrets stored or needed; Steps `5` & `14` rotate ephemeral PostgreSQL (`fleetos`, `fleetos_app`, `fleetos_auth`), JWT, AES-256, and MinIO credentials per run via `openssl rand` and mask every value with `::add-mask::`. |
| **Pull-Request & Fork Safety** | **VERIFIED** | Triggered on `push`/`pull_request` to `main` with `contents: read` and zero privileged deploy secrets exposed to PR workflows (`pull_request_target` is NOT used). |
| **Independent Blocking Step Execution (`AUDIT-NEW-29`)** | **IMPLEMENTED *(Run `#52` Pending)*** | Steps `15` (`docker_audit`, gated on `install`), `16` (`trivy_scan`, gated on `docker_audit`), `17` (`upload_trivy`, `!cancelled()`), and `18` (`restore_drill`, gated on `migrate`) run independently with **zero `continue-on-error: true`** so integration failures do not blind Docker/Trivy/backup visibility while any failure still fails the workflow cleanly. |
| **Docker Build & Secret-Hygiene Checks** | **VERIFIED (`Run #51`)** | Verifies `.dockerignore`, `USER node` (UID != 0), `HEALTHCHECK`, `docker compose config --quiet`, `/app` scan for `.env`/`.pem`/`.key`, `apps/api/dist/main.js` entrypoint presence, and boots `fleetos-web:ci-check` live returning `HTTP 200` cleanly. |
| **Trivy Container Vulnerability Gate** | **VERIFIED (`Run #51`: `0/0`)** | **Run `#49`** failed cleanly on base-image CVEs (`critical=1, high=37`); **Run `#51` (`51608110313`)** passed with **`critical=0(fixable=0), high=0(fixable=0)`** on both `fleetos-api:ci-check` and `fleetos-web:ci-check` (`trivy-container-reports`, `27,990` B). Now outputs separate `fleetos-api` and `fleetos-web` notices/summaries (`Run #52`). |
| **Dependency Audit Gate** | **VERIFIED (`Run #51`)** | Fails on any `critical` prod or full advisory; emits non-suppressed `::notice::` and `::warning::` when `2` mobile build-time `high` advisories remain. |
| **Skipped-Test Honesty** | **VERIFIED (`Run #51`)** | Step `12` executes workspace unit/component suites (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`) while Step `14` requires `passed >= 27`, `failed=0`, `skipped=0`, `todo=0` across live PostGIS, Redis, and MinIO. |
| **Deployment Secrets / Environment Protection** | **PENDING (`M-06`)** | Future staging/production CD workflows must use protected GitHub Environments with required manual approvers and OIDC/secret manager auth (never static `.env` secrets). |
