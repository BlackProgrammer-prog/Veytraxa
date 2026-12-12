# Contributing to the Veytraxa SDK

Use the repository-pinned Node and pnpm versions. Run `pnpm install --frozen-lockfile`, `pnpm --filter veytraxa build` and `pnpm test`. For public API changes, pack the package and run the external-app checks in the SDK integration handoff. Report the exact browser/backend and whether the GPU was physical or software. Keep benchmark observations, analysis and protocol changes reviewable.

Keep compiler code behind Node-only imports, framework peers optional, and research optimizers off stable execution paths. Coordinate format changes with the repository contracts and their tests. Preserve upstream license notices. Use the security reporting process for vulnerabilities rather than including sensitive reproductions in issues.
