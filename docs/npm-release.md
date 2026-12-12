# npm releases

The packed SDK uses portable JavaScript and WebAssembly. Installing the tarball
requires Node.js but does not invoke Rust or any native build hook. Building
from source requires Node.js 24.17.0, Corepack/pnpm, and Rustup for the pinned Rust
toolchain and wasm32 target. The CI release gate tests the packed distribution
on Linux, Windows and macOS. Browser graphics depend on capabilities such as
WebGPU and secure origins, independently of the host operating system.

## Register the npm package and publisher

Confirm ownership of `veytraxa` before using the public registry. If the package
does not exist, sign in with `npm login` and publish the first verified tarball
with your npm account and 2FA. For the existing RC source version, use
`npm publish ./veytraxa-0.1.0-rc.2.tgz --access public --tag next`. npm package
versions are immutable. If that version is already present, move to a new one.

In npm package settings, add a GitHub Actions Trusted Publisher:

| Field | Value |
| --- | --- |
| Owner | BlackProgrammer-prog |
| Repository | Veytraxa |
| Workflow | ci.yml |
| Environment | npm |
| Allowed action | npm publish |

See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).
The workflow exchanges a GitHub OIDC token for publication and attaches
provenance. No long-lived npm token is stored in the repository.

## Publish from a Git tag

1. Set the version in `packages/veytraxa/package.json` and commit it on `main`.
2. Wait for branch CI to pass.
3. Tag that exact commit with the corresponding version.
4. Push the tag. The workflow verifies the tag, tests the SDK, and publishes
   the verified Linux tarball after all three operating-system jobs succeed.

```bash
git tag -a v0.1.0-rc.3 -m "Veytraxa 0.1.0-rc.3"
git push origin v0.1.0-rc.3
```

Versions such as `v0.1.0-rc.3` go to the npm `next` dist-tag. Stable tags
such as `v0.1.0` go to `latest`. Verify with `npm view veytraxa dist-tags`.
