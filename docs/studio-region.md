# Studio region for Three.js

The optional `veytraxa/three/studio-region` subpath targets fixed-camera WebGL showcases with a static background and a moving subject. The compositor caches the background at one quarter of the output width and height, renders a full-pixel-density crop each frame, then composites both at output resolution.

```ts
import { createStudioRegion } from "veytraxa/three/studio-region";

const studio = createStudioRegion(renderer, scene, camera, car, [0.18, 0.27, 0.64, 0.59]);
// Call after updating the subject each frame.
studio.render();
// Call on unmount or when replacing the scene.
studio.dispose();
```

The rectangle is normalized and uses a top-left origin. Set the camera aspect before rendering. Keep moving geometry, shadows and refraction rays inside the rectangle throughout the animation. Recreate the compositor if the camera or background changes. The path uses half-float render targets, requires compatible WebGL hardware, and renders to the canvas. Use direct scene rendering for unsupported devices and for moving cameras. Background filtering and offscreen compositing can change the image.
