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
| **Independent `dependency-audit` Job (`AUDIT-NEW-29`)** | **VERIFIED (`Run #54`: `BLOCKED` Policy Enforced Independently)** | `needs: []` ran completely independent of Docker builds & integration tests in **Run `#54` (`159609627918`)**, writing 8 JSON reports (`dependency-audit-reports` `15,961` B), passing API/Web/dev (`0/0`), and cleanly exiting `1` on unapproved `@fleetos/mobile` `tar`/`image-size`. |
| **Independent `build-api-image` & `build-web-image` Jobs** | **VERIFIED (`Run #54`: Both `success`)** | Separate `needs: []` jobs (`159609628109` & `159609627803`) verified `.dockerignore`, `USER node`, `HEALTHCHECK`, `/app` secret scan, AND live HTTP probes (`GET /api/v1/health/live` `200` + `/ready` `503` on API; `GET /` `200` on Web). |
| **Independent `trivy-api` & `trivy-web` Jobs** | **VERIFIED (`Run #54`: `0/0` & `0/0`)** | `needs: [build-*-image]`, `if: ${{ !cancelled() }}` (`159610146453` & `159610490834`). Both scanned their isolated built image and passed **`critical=0, high=0`**, uploading `trivy-api-reports` (`16,657` B) & `trivy-web-reports` (`12,059` B); `ci-policy-gates.spec.ts` also tests `BLOCKED` mode on missing builds. |
| **Mandatory `release-gate` Job** | **VERIFIED (`Run #54`: `BLOCKED` Policy Enforced)** | `needs: [app-verify, dependency-audit, build-api-image, build-web-image, trivy-api, trivy-web]`, `if: ${{ !cancelled() }}` (`159611291242`). Zero `continue-on-error` anywhere; evaluated all 6 jobs, uploaded `release-gate-decision` (`1,116` B), and exited `1` strictly due to `dependency-audit` blocking on `AUDIT-NEW-31`. |
| **Secret Access & Rotation** | **VERIFIED (`Run #51`–`#53`)** | Zero static CI secrets; `app-verify` & `build-api-image` generate ephemeral credentials per run via `openssl rand` and mask with `::add-mask::`. |
| **Pull-Request & Fork Safety** | **VERIFIED** | Triggered on `push`/`pull_request` to `main` with `contents: read` (`pull_request_target` is NOT used). |
| **Deployment Secrets / Environment Protection** | **PENDING (`M-06`)** | Future staging/production CD workflows must use protected GitHub Environments with required manual approvers and OIDC/secret manager auth (never static `.env` secrets). |
