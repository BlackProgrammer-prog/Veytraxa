#!/usr/bin/env node
import { parseArgs } from "node:util";
import { compileScene } from "../dist/offline.js";

try {
  const { positionals, values } = parseArgs({
    options: {
      input: { type: "string" },
      out: { type: "string" },
      "bake-bytes": { type: "string" },
      "raw-curves": { type: "boolean" },
      "track-profile": { type: "string" },
      deployment: { type: "string" },
      gpu: { type: "boolean" },
      "dirty-tiles": { type: "boolean" },
      "segment-ticks": { type: "string" },
      "particle-layout": { type: "string" },
    },
    allowPositionals: true,
  });
  if (
    positionals.length !== 1 ||
    ![
      "compile",
      "compile-animation",
      "compile-particles",
      "compile-data",
      "compile-native-svg",
    ].includes(positionals[0]) ||
    !values.input ||
    !values.out
  ) {
    throw new Error(
      "Usage: veytraxa <compile|compile-animation|compile-particles|compile-native-svg|compile-data> --input FILE --out DIR",
    );
  }
  if (
    values["particle-layout"] !== undefined &&
    positionals[0] !== "compile-particles"
  )
    throw new Error("--particle-layout requires compile-particles");
  if (positionals[0] === "compile-data") {
    if (Object.keys(values).some((key) => !["input", "out"].includes(key)))
      throw new Error("Data compilation accepts only input and output");
    const { compileDataScene } =
      await import("../dist/execution/data-compiler.js");
    const { plan, ...receipt } = await compileDataScene(
      values.input,
      values.out,
    );
    console.log(
      JSON.stringify({
        buildId: plan.buildId,
        kind: plan.kind,
        pointCount: plan.pointCount,
        edgeCount: plan.edgeCount,
        ...receipt,
      }),
    );
  } else if (positionals[0] === "compile-native-svg") {
    if (Object.keys(values).some((key) => !["input", "out"].includes(key)))
      throw new Error("Native SVG accepts only input and output");
    const { compileNativeSvg } = await import("../dist/execution/native.js");
    console.log(
      JSON.stringify(await compileNativeSvg(values.input, values.out)),
    );
  } else if (positionals[0] === "compile-particles") {
    if (
      Object.keys(values).some(
        (key) => !["input", "out", "particle-layout"].includes(key),
      )
    )
      throw new Error(
        "Legacy compiler options cannot be used with compile-particles",
      );
    const { compileParticleScene } =
      await import("../dist/execution/compiler.js");
    const { plan, ...result } = await compileParticleScene(
      values.input,
      values.out,
      values["particle-layout"],
    );
    console.log(
      JSON.stringify({
        buildId: plan.buildId,
        layout: plan.data.layout,
        ...result,
      }),
    );
  } else if (positionals[0] === "compile-animation") {
    const { compileAnimation } = await import("../dist/animation/compiler.js");
    const rawBudget = values["bake-bytes"];
    if (rawBudget !== undefined && !/^\d+$/.test(rawBudget))
      throw new Error("Expected an integer --bake-bytes value");
    const result = await compileAnimation(values.input, values.out, {
      bakeByteBudget: rawBudget === undefined ? 0 : Number(rawBudget),
      optimize: !values["raw-curves"],
      profile: values["track-profile"],
      deployment: values.deployment,
      gpu: values.gpu,
      dirtyTiles: values["dirty-tiles"],
      segmentTicks:
        values["segment-ticks"] === undefined
          ? 0
          : Number(values["segment-ticks"]),
    });
    console.log(
      JSON.stringify({
        buildId: result.plan.buildId,
        ...result.stats,
        selection: result.selection,
        manifestBytes: result.manifestBytes,
        elapsedMs: result.elapsedMs,
      }),
    );
  } else {
    if (
      values["bake-bytes"] !== undefined ||
      values["raw-curves"] ||
      values["track-profile"] !== undefined ||
      values.deployment !== undefined ||
      values.gpu ||
      values["dirty-tiles"] ||
      values["segment-ticks"] !== undefined
    )
      throw new Error("Animation options require compile-animation");
    const { manifest, graph, elapsedMs } = await compileScene(
      values.input,
      values.out,
    );
    console.log(
      JSON.stringify({ buildId: manifest.buildId, ...graph, elapsedMs }),
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
