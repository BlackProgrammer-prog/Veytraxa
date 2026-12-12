# Runnable packed examples

Use Node 24.17.0, Bash and npm. The delivered lockfiles pin the example tools and transitive dependencies. From the extracted handoff, run:

```sh
work=$(mktemp -d)
bash examples/prepare-clean-apps.sh package/veytraxa-0.1.0-rc.1.tgz "$work"
(cd "$work/standalone" && PORT=4301 node server.mjs)
```

Open `http://127.0.0.1:4301/`. The standalone setup produces the same synthetic scene and timeline used by the independent checks. Repeat with `react` or `three` and another port. The Three app also exposes `/webgpu.html` and the companion comparison at `/compare.html?mode=companion`.

For Next, run `cd "$work/next"`, `node fixtures.mjs`, `NEXT_TELEMETRY_DISABLED=1 npx --no-install next build --webpack`, and `npx --no-install next start -p 4304`. Open the dashboard for the combined Next + React + Three.js + Veytraxa path. The catalog defers its decorative graphics until requested. Set `VTX_STATIC_EXPORT=1` for the Webpack static build and serve `out/` with the provided static server and content headers. The development server also supports the configured loopback origin.

- [Standalone entry](standalone/main.mjs)
- [React entry](react/main.jsx)
- [Next client views](next/app/viewers.tsx)
- [Three companion entry](three/main.mjs)
