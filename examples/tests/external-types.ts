import { createEngine, type Engine } from "veytraxa";
import { defaultDataView, type SceneHandle } from "veytraxa/runtime";
import { useVeytraxa, type VeytraxaCanvasProps } from "veytraxa/react";
import { createThreeAdapter, type ThreePointHandle } from "veytraxa/three";
import { prepareNextDataScene, type NextDataBuildOptions } from "veytraxa/next";
import { compileDataScene } from "veytraxa/execution/data-compiler";
import { createAnimationPlayer } from "veytraxa/animation";
import { Scene, PointsMaterial } from "three";

export async function examples(canvas: HTMLCanvasElement, config: NextDataBuildOptions) {
  const engine: Engine = createEngine({ canvas });
  const scene: SceneHandle = await engine.load("/compiled/data.json");
  scene.render(defaultDataView);
  const clouds = createThreeAdapter({ parent: new Scene(), material: new PointsMaterial() });
  const cloud: ThreePointHandle = await clouds.load("/compiled/data.json");
  cloud.updatePosition(0, 0, 0, 0);
  return Promise.all([prepareNextDataScene(config), compileDataScene(config.input, config.cacheDir)]);
}
export function useViewer(props: VeytraxaCanvasProps) { return useVeytraxa(props); }
export { createAnimationPlayer };
