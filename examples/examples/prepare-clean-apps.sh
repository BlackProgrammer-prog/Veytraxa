#!/usr/bin/env bash
set -euo pipefail

bundle=$(cd "$(dirname "$0")/.." && pwd)
tarball=$(realpath "${1:-$bundle/package/veytraxa-0.1.0-rc.2.tgz}")
work=$(realpath -m "${2:-$(mktemp -d)}")
mkdir -p "$work"
echo "$work"
for app in standalone react three next; do
  if [[ -e "$work/$app" ]]; then
    echo "Use an empty test directory: $work/$app already exists" >&2
    exit 1
  fi
  mkdir "$work/$app"
  (
    cd "$work/$app"
    cp -R "$bundle/examples/$app/." .
    cp "$bundle/examples/shared/"*.mjs .
    cp "$tarball" veytraxa-sdk.tgz
    dependencies=()
    case "$app" in
      react) dependencies+=(react@19.3.1 react-dom@19.3.1) ;;
      three) dependencies+=(three@0.182.0) ;;
      next) dependencies+=(next@16.5.1 react@19.3.1 react-dom@19.3.1 three@0.182.0 @types/react@19.3.3 @types/react-dom@19.3.0) ;;
    esac
    if [[ -f "$bundle/example-locks/$app/package-lock.json" ]]; then
      cp "$bundle/example-locks/$app/"{package.json,package-lock.json} .
      version=$(tar -xOf veytraxa-sdk.tgz package/package.json | node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).version")
      node "$bundle/tests/pin-example-tarball.mjs" "$version" veytraxa-sdk.tgz
      npm ci --no-audit --no-fund
    else
      npm init -y >/dev/null
      npm pkg set type=module
      npm install --save-exact --no-audit --no-fund ./veytraxa-sdk.tgz "esbuild@0.25.0" "typescript@5.9.3" "@types/node@24.19.4" "${dependencies[@]}"
    fi
    if [[ "$app" == three ]]; then node fixtures.mjs --comparison; else node fixtures.mjs; fi
    if [[ "$app" != next ]]; then
      cp index.html public/index.html
      input=main.mjs
      if [[ "$app" = react ]]; then input=main.jsx; fi
      ./node_modules/.bin/esbuild "$input" --bundle --format=esm --splitting --minify --metafile=graph.json --outdir=public
      if [[ "$app" = three ]]; then
        cp compare.html webgpu.html public/
        mkdir -p public/wasm
        cp node_modules/veytraxa/dist/wasm/*.wasm public/wasm/
        ./node_modules/.bin/esbuild compare.mjs webgpu.mjs --bundle --format=esm --splitting --minify --metafile=comparison-graph.json --outdir=public
      fi
      if [[ "$app" = standalone ]]; then
        cp "$bundle/tests/native-lifecycle.mjs" .
        cp "$bundle/tests/native-lifecycle.html" public/
        ./node_modules/.bin/esbuild native-lifecycle.mjs --bundle --format=esm --minify --outdir=public
        ./node_modules/.bin/esbuild animation.mjs --bundle --format=esm --minify --metafile=animation-graph.json --outdir=public
      fi
    fi
  )
done
