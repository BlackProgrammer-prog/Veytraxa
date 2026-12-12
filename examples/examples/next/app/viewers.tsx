"use client";

import { useEffect, useRef, useState } from "react";
import { VeytraxaCanvas } from "veytraxa/react";

const manifest = "/veytraxa/cloud/data.json";
export function NativeViewer({ deferred = false }: { deferred?: boolean }) {
  const [open, setOpen] = useState(!deferred);
  return open
    ? <VeytraxaCanvas manifest={manifest} placeholder={<p>Graphics preview</p>}
        renderError={(error) => <p role="status">Graphics unavailable: {String(error)}</p>}
        canvasProps={{ "aria-label": "Veytraxa point cloud" }} />
    : <button onClick={() => setOpen(true)}>Load graphics</button>;
}

export function ThreeViewer() {
  const ref = useRef<HTMLCanvasElement>(null);
  const action = useRef<null | (() => Promise<void>)>(null);
  const [status, setStatus] = useState("Loading");
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const controller = new AbortController();
    const cleanup: (() => void)[] = [];
    async function start(node: HTMLCanvasElement) {
      const [{ OrthographicCamera, Scene, WebGLRenderer }, { createThreeAdapter }] =
        await Promise.all([import("three"), import("veytraxa/three")]);
      controller.signal.throwIfAborted();
      const renderer = new WebGLRenderer({ canvas: node });
      cleanup.push(() => renderer.dispose());
      renderer.setSize(320, 240);
      const scene = new Scene();
      const camera = new OrthographicCamera(-1.3, 1.3, 1, -1, 0.1, 10);
      camera.position.z = 3;
      const adapter = createThreeAdapter({ parent: scene });
      cleanup.push(adapter.dispose);
      const cloud = await adapter.load(manifest, { signal: controller.signal, initialChunks: 1 });
      controller.signal.throwIfAborted();
      renderer.render(scene, camera);
      setStatus(`Points: ${cloud.loadedPoints}`);
      action.current = async () => {
        await cloud.loadAll();
        controller.signal.throwIfAborted();
        cloud.updatePosition(0, 0.15, 0, 0);
        renderer.render(scene, camera);
        setStatus(`Updated: ${cloud.loadedPoints}`);
      };
    }
    void start(canvas).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        while (cleanup.length) cleanup.pop()?.();
        setStatus(String(error));
      }
    });
    return () => {
      controller.abort();
      action.current = null;
      while (cleanup.length) cleanup.pop()?.();
    };
  }, []);
  return <><p id="three-status" role="status">{status}</p>
    <canvas ref={ref} aria-label="Three.js dashboard" />
    <button onClick={() => { void action.current?.().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) setStatus(String(error));
    }); }}>Load and move point</button></>;
}

export function TimelineViewer() {
  const ref = useRef<HTMLCanvasElement>(null);
  const cleanup = useRef<null | (() => void)>(null);
  useEffect(() => () => cleanup.current?.(), []);
  async function play() {
    cleanup.current?.();
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const controller = new AbortController();
    let frame = 0;
    cleanup.current = () => {
      controller.abort();
      cancelAnimationFrame(frame);
    };
    try {
      const [{ createAnimationPlayer }, response] = await Promise.all([
        import("veytraxa/animation"),
        fetch("/veytraxa/animation/animation.json", { signal: controller.signal }),
      ]);
      if (!response.ok) throw new Error("Timeline unavailable");
      const player = createAnimationPlayer(await response.json());
      controller.signal.throwIfAborted();
      const start = performance.now();
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const draw = (now: number) => {
        const tick = reduce ? 60 : Math.min(60, Math.floor((now - start) * 0.06));
        player.sample(tick);
        player.draw(ctx);
        canvas.dataset.tick = String(tick);
        if (tick < 60) frame = requestAnimationFrame(draw);
      };
      frame = requestAnimationFrame(draw);
    } catch (error) {
      if (!controller.signal.aborted) canvas.dataset.error = String(error);
    }
  }
  return <section><h2>Compiled timeline</h2><canvas ref={ref} width={120} height={64} aria-label="Animated timeline" />
    <button onClick={() => void play()}>Play timeline</button></section>;
}
