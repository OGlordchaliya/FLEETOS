# FleetOS — CI/CD Pipeline Security Review

**Review Date:** 2026-12-24  
**Workflow Reviewed:** [.github/workflows/ci.yml](./.github/workflows/ci.yml) (`FleetOS CI`)  
**Scope:** Permissions, token isolation, action pinning, secrets hygiene, build/test coverage, Trivy container scanning, and artifact handling.

---

## 1. GitHub Actions Security Checklist

| Control | Implementation Status | Evidence / Details |
|---|---|---|
| **Least-Privilege `GITHUB_TOKEN`** | **VERIFIED** | Top-level `permissions: contents: read` restricts workflow write access globally. |
| **Immutable SHA Pinning (`AUDIT-NEW-12`)** | **IMPLEMENTED (`2026-12-24` Run `#50` pending)** | `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`, `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0`, `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2`, `aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36`. |
| **Node.js 24 Action Runtime** | **VERIFIED (`Run #49`)** | Upgrading from `@v4` to `@v7.0.1`/`@v7.2.0` eliminated Node.js 20 deprecation warnings completely in Run `#49`. |
| **Secret Access & Rotation** | **VERIFIED** | Zero static CI secrets stored or needed; Step `5` & Step `14` rotate ephemeral PostgreSQL (`fleetos`, `fleetos_app`, `fleetos_auth`), JWT, AES-256, and MinIO credentials per run via `openssl rand` and mask every value with `::add-mask::`. |
| **Pull-Request & Fork Safety** | **VERIFIED** | Triggered on `push`/`pull_request` to `main` with `contents: read` and zero privileged deploy secrets exposed to PR workflows (`pull_request_target` is NOT used). |
| **Single Consolidated Pipeline Efficiency** | **VERIFIED** | Runs dependency install + PostGIS/Redis services once across all `20` steps without duplicate expensive jobs; uses `npm` cache safely. |
| **Docker Build & Secret-Hygiene Checks** | **IMPLEMENTED (`API` + `Web`)** | Verifies `.dockerignore`, `USER node` (UID != 0), `HEALTHCHECK`, `docker compose config --quiet`, `/app` scan for `.env`/`.pem`/`.key`, and boots `fleetos-web:ci-check` live against `http://127.0.0.1:3199/` returning `200 OK`. |
| **Trivy Container Vulnerability Gate** | **IMPLEMENTED (Caught `Run #49` CVEs!)** | **Proved functional in Run `#49` (`50744475562`):** detected `critical=1, high=37` per image (`busybox/ssl_client` `1.38.0-r9->r12` + base-image `brace-expansion@2.0.2`), failed the build with exit `1`, printed exact findings, and uploaded `79,506`-byte JSON artifact (`trivy-container-reports`). Enhanced in `apps/{api,web}/Dockerfile` (`apk upgrade` + stripped `npm`/`corepack`/`yarn`) + sorted CRITICAL-first reporting for Run `#50`. |
| **Dependency Audit Gate** | **VERIFIED** | Fails on any `critical` prod or full advisory; emits non-suppressed `::notice::` and `::warning::` when `2` mobile build-time `high` advisories remain. |
| **Skipped-Test Honesty** | **VERIFIED** | Unit step (`12`) runs unit specs while Step `14` explicitly requires `passed >= 27`, `failed=0`, `skipped=0`, `todo=0` across real PostGIS, Redis, and MinIO containers. |
| **Deployment Secrets / Environment Protection** | **PENDING (`M-06`)** | Future staging/production CD workflows must use protected GitHub Environments with required manual approvers and OIDC/secret manager auth (never static `.env` secrets). |
