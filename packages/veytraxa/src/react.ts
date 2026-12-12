"use client";

import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** Bind canvas lifetime to a framework-agnostic scene mount callback. */
export function useSceneCanvas(
  mount: (
    canvas: HTMLCanvasElement,
    signal: AbortSignal,
  ) => undefined | (() => void),
): RefObject<HTMLCanvasElement | null> {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const controller = new AbortController();
    const dispose = mount(canvas, controller.signal);
    return () => {
      controller.abort();
      dispose?.();
    };
  }, [mount]);
  return ref;
}

export { useVeytraxa, VeytraxaCanvas } from "./sdk/react.js";
export type {
  SceneState,
  VeytraxaCanvasProps,
  VeytraxaOptions,
} from "./sdk/react.js";
