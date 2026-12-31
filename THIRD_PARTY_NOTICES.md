# FleetOS Third-Party Open-Source Notices & License Inventory

**Last Audited:** 2026-12-31 (`package-lock.json`: `1,501` total entries evaluated via `infra/scripts/ci-license-policy.mjs`)

This document tracks non-trivial third-party licenses, dual-license elections, attribution notices, and restricted-license policy decisions across all FleetOS workspaces (`@fleetos/api`, `@fleetos/web`, `@fleetos/mobile`, `@fleetos/shared-types`, `@fleetos/map-core`).

---

## 1. Dual-Licensed Dependencies (Permissive Election)

| Package | Version | SPDX Expression | Selected License | Workspace Path | Notes |
|---|---|---|---|---|---|
| **`node-forge`** | `1.6.0` | `(BSD-3-Clause OR GPL-2.0)` | **`BSD-3-Clause`** | `@fleetos/mobile > expo > @expo/cli` | Permissive branch formally elected per SPDX `OR` semantics; dev/CLI packaging only. |

---

## 2. Attribution-Only Dependencies (`CC-BY-4.0`)

| Package | Version | License | Workspace Path | Attribution |
|---|---|---|---|---|
| **`caniuse-lite`** | `1.0.30001829` | `CC-BY-4.0` | `@fleetos/web > browserslist` (build/CSS) | Browser compatibility dataset based on "Can I Use" (https://caniuse.com), licensed under Creative Commons Attribution 4.0 International (CC-BY-4.0). |

---

## 3. Unmodified Weak File-Level Copyleft Build/Test Tools (`MPL-2.0`)

| Package(s) | Version(s) | License | Scope | Usage & Compliance Justification |
|---|---|---|---|---|
| **`lightningcss`** & platform packages | `1.27.0`, `1.33.0` | `MPL-2.0` | Web CSS bundling & `@expo/metro-config` | Used strictly unmodified as build/bundler tooling; no MPL-2.0 files modified or linked into proprietary modules. |
| **`axe-core`** | `4.14.1` | `MPL-2.0` | Dev/test only (`devDependencies`) | Accessibility verification engine; never shipped in production runtime artifacts. |

---

## 4. Legacy Package Metadata Verified on Disk (`package.json` `"licenses"` Array)

`package-lock.json` omits the modern `"license"` string for older packages declaring legacy `"licenses"`. Disk `node_modules/<pkg>/package.json` inspection verified all five are permissive:
- `busboy@1.6.0` — `MIT` (`@fleetos/api` transitive upload parser)
- `qrcode-terminal@0.11.0` — `Apache-2.0` (`@fleetos/mobile` CLI QR output)
- `requireg@0.2.2` — `MIT`
- `streamsearch@1.1.0` — `MIT`
- `xmlhttprequest-ssl@2.1.2` — `MIT` (`engine.io-client` dev/test polling helper)

---

## 5. Pending Restricted / Reciprocal License Review (`AUDIT-NEW-55` — `LGPL-3.0-or-later`)

Trivy filesystem scan (`trivy fs --scanners license`) flagged **14** high-severity entries, all originating from Next.js's optional image optimization dependency:

- **Parent Path:** `@fleetos/web -> next@15.5.31 -> optionalDependencies -> sharp@0.35.6`
- **Flagged Packages (`14` total):**
  - `10` x `@img/sharp-libvips-{darwin-arm64,darwin-x64,linux-arm,linux-arm64,linux-ppc64,linux-riscv64,linux-s390x,linux-x64,linuxmusl-arm64,linuxmusl-x64}@1.3.5` (`LGPL-3.0-or-later`)
  - `4` x `@img/sharp-{wasm32,win32-arm64,win32-ia32,win32-x64}@0.35.6` (`Apache-2.0 AND LGPL-3.0-or-later [AND MIT]`)
- **Runtime Applicability Assessment:**
  - `apps/web/src` contains **zero** imports of `next/image` or `sharp`.
  - `12` of `14` packages are non-Linux-x64 optional platform binaries absent from the Linux `node:22-alpine` Web runtime container.
  - `@img/sharp-libvips-linuxmusl-x64@1.3.5` / `linux-x64` are unmodified external N-API shared libraries dynamically loaded only if `/_next/image` is used at runtime.
  - **Policy Status (`security/license-policy.json`):** Currently **`approvedByOwner: false`** (fail-closed **`BLOCKED`** under `AUDIT-NEW-55`) pending Project Owner decision:
    1. Grant a time-boxed Owner exception accepting unmodified LGPL-3.0 SaaS optional linkage with upstream `libvips` attribution (`https://github.com/libvips/libvips`), **OR**
    2. Exclude optional `sharp` during Web container build (`--omit=optional` verified against build) with `images: { unoptimized: true }`.
