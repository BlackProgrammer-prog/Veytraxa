"use client";

import { createElement, useEffect, useRef, useState } from "react";
import type { CanvasHTMLAttributes, ReactNode, RefObject } from "react";
import { createEngine } from "./runtime.js";
import type { SceneHandle } from "./runtime.js";

export interface VeytraxaOptions {
  readonly manifest: string;
  readonly initialChunks?: number;
  readonly maxGpuBytes?: number;
}

export type SceneState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly scene: SceneHandle }
  | { readonly status: "error"; readonly error: unknown };

export function useVeytraxa(options: VeytraxaOptions): {
  readonly canvas: RefObject<HTMLCanvasElement | null>;
  readonly state: SceneState;
} {
  const { manifest, initialChunks, maxGpuBytes } = options;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<SceneState>({ status: "loading" });
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const controller = new AbortController();
    setState({ status: "loading" });
    // The development Strict Mode cleanup can cancel before a GPU request is sent.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      async function start(target: HTMLCanvasElement) {
        const engine = createEngine({
          canvas: target,
          signal: controller.signal,
          onDeviceLost: (error) => {
            if (!controller.signal.aborted)
              setState({ status: "error", error });
          },
        });
        try {
          const scene = await engine.load(manifest, {
            ...(initialChunks === undefined ? {} : { initialChunks }),
            ...(maxGpuBytes === undefined ? {} : { maxGpuBytes }),
          });
          controller.signal.throwIfAborted();
          scene.render();
          setState({ status: "ready", scene });
        } catch (error) {
          engine.dispose();
          throw error;
        }
      }
      void start(node).catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "error", error });
      });
    });
    return () => controller.abort();
  }, [manifest, initialChunks, maxGpuBytes]);
  return { canvas, state };
}

export interface VeytraxaCanvasProps extends VeytraxaOptions {
  readonly placeholder?: ReactNode;
  readonly renderError?: (error: unknown) => ReactNode;
  readonly canvasProps?: CanvasHTMLAttributes<HTMLCanvasElement>;
}

export function VeytraxaCanvas(props: VeytraxaCanvasProps) {
  const { canvas, state } = useVeytraxa(props);
  return createElement(
    "div",
    { "data-veytraxa-status": state.status },
    state.status === "ready"
      ? null
      : state.status === "error" && props.renderError
        ? props.renderError(state.error)
        : (props.placeholder ?? null),
    createElement("canvas", {
      ...props.canvasProps,
      ref: canvas,
      hidden: state.status !== "ready",
    }),
  );
}
