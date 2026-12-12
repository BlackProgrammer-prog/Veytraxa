export type DrawMode = "full" | "dirty";
export type MotionDensity = "sparse" | "dense";

export interface PortfolioCalibration {
  readonly density: MotionDensity;
  readonly layers: number;
  readonly area: number;
  readonly fullMs: number;
  readonly dirtyMs: number;
}

export interface DrawPortfolio {
  readonly format: "veytraxa-draw-portfolio-v1";
  readonly layers: number;
  readonly area: number;
  readonly choices: Readonly<Record<MotionDensity, DrawMode>>;
  readonly entryMarginMs: number;
}

function middle(values: number[]): number {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return (
    ((values[Math.floor((values.length - 1) / 2)] ?? Infinity) +
      (values[mid] ?? Infinity)) /
    2
  );
}

/** Offline calibration. Unobserved and non-beneficial regimes retain the full renderer. */
export function compileDrawPortfolio(
  samples: readonly PortfolioCalibration[],
  layers: number,
  area: number,
  entryMarginMs: number,
): DrawPortfolio {
  if (
    ![layers, area].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    !Number.isFinite(entryMarginMs) ||
    entryMarginMs < 0
  )
    throw new RangeError("Invalid portfolio calibration");
  const choices: Record<MotionDensity, DrawMode> = {
    sparse: "full",
    dense: "full",
  };
  for (const density of ["sparse", "dense"] as const) {
    const matched = samples.filter(
      (sample) =>
        sample.density === density &&
        sample.layers === layers &&
        sample.area === area,
    );
    for (const sample of matched)
      if (
        ![sample.fullMs, sample.dirtyMs].every(
          (value) => Number.isFinite(value) && value >= 0,
        )
      )
        throw new RangeError("Invalid draw cost");
    if (
      matched.length >= 3 &&
      middle(matched.map((row) => row.fullMs - row.dirtyMs)) > entryMarginMs
    )
      choices[density] = "dirty";
  }
  return {
    format: "veytraxa-draw-portfolio-v1",
    layers,
    area,
    choices,
    entryMarginMs,
  };
}

export interface DrawObservation {
  readonly changedFraction: number;
  readonly compatible: boolean;
  readonly layers: number;
  readonly area: number;
  readonly availableScratchBytes: number;
}

/** Constant-sized decision on the control path. Compatibility and allocation caps override hysteresis. */
export function createDrawPortfolioSelector(
  portfolio: DrawPortfolio,
  confirmation = 2,
) {
  if (
    portfolio.format !== "veytraxa-draw-portfolio-v1" ||
    !Number.isSafeInteger(confirmation) ||
    confirmation < 1
  )
    throw new Error("Unsupported draw portfolio");
  let active: DrawMode = "full";
  let votes = 0;
  let violations = 0;
  let disabled = false;
  return {
    select(observation: DrawObservation): DrawMode {
      const {
        changedFraction,
        compatible,
        layers,
        area,
        availableScratchBytes,
      } = observation;
      if (
        disabled ||
        !compatible ||
        layers !== portfolio.layers ||
        area !== portfolio.area ||
        !Number.isFinite(availableScratchBytes) ||
        availableScratchBytes < 4 * area ||
        !(changedFraction >= 0 && changedFraction <= 1)
      ) {
        votes = 0;
        active = "full";
        return active;
      }
      const target =
        portfolio.choices[changedFraction <= 0.1 ? "sparse" : "dense"];
      if (target === active) {
        votes = 0;
        return active;
      }
      if (++votes >= confirmation) {
        active = target;
        votes = 0;
      }
      return active;
    },
    observe(actualMs: number, referenceMs: number) {
      if (
        active !== "dirty" ||
        ![actualMs, referenceMs].every(
          (value) => Number.isFinite(value) && value >= 0,
        )
      )
        return;
      violations =
        actualMs > referenceMs + portfolio.entryMarginMs ? violations + 1 : 0;
      if (violations >= confirmation) {
        disabled = true;
        active = "full";
        votes = 0;
      }
    },
  };
}
