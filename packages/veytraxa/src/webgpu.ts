/// <reference types="@webgpu/types" preserve="true" />

interface Renderer {
  draw(transform: Float32Array<ArrayBuffer>, seconds?: number): void;
  dispose(): void;
}

function cubeMesh(): Float32Array<ArrayBuffer> {
  const vertices: number[] = [];
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const;
  const triangles = [0, 1, 2, 0, 2, 3] as const;
  for (const axis of [0, 1, 2]) {
    const uAxis = (axis + 1) % 3;
    const vAxis = (axis + 2) % 3;
    for (const side of [-1, 1]) {
      const normal = [0, 0, 0];
      normal[axis] = side;
      for (const corner of triangles) {
        const [u, v] = corners[corner];
        const point = [0, 0, 0];
        point[axis] = side;
        point[uAxis] = u;
        point[vAxis] = v;
        vertices.push(...point, ...normal, (u + 1) / 2, (v + 1) / 2);
      }
    }
  }
  return new Float32Array(vertices);
}

/** The scene owner supplies and destroys the device. It must keep the canvas size fixed. */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  device: GPUDevice,
  format: GPUTextureFormat,
  shader: string,
  signal: AbortSignal,
  assets?: {
    mesh: Float32Array<ArrayBuffer>;
    pixels: Uint8Array<ArrayBuffer>;
    textureSize: number;
    highlight?: boolean;
  },
): Promise<Renderer> {
  const context = canvas.getContext("webgpu");
  if (!context) throw new Error("WebGPU canvas unavailable");

  const module = device.createShaderModule({ code: shader });
  const bindings = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: "filtering" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] });
  const vertex: GPUVertexState = {
    module,
    entryPoint: "vertex_main",
    buffers: [
      {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: "float32x3" },
          { shaderLocation: 1, offset: 12, format: "float32x3" },
          { shaderLocation: 2, offset: 24, format: "float32x2" },
        ],
      },
    ],
  };
  const pipeline = await device.createRenderPipelineAsync({
    layout,
    vertex,
    fragment: { module, entryPoint: "fragment_main", targets: [{ format }] },
    depthStencil: {
      format: "depth24plus",
      depthWriteEnabled: true,
      depthCompare: "less",
    },
  });
  const additive: GPUBlendComponent = { srcFactor: "one", dstFactor: "one" };
  const highlight = assets?.highlight
    ? await device.createRenderPipelineAsync({
        layout,
        vertex,
        fragment: {
          module,
          entryPoint: "fragment_highlight",
          targets: [
            {
              format,
              blend: {
                color: additive,
                alpha: { srcFactor: "zero", dstFactor: "one" },
              },
            },
          ],
        },
        depthStencil: {
          format: "depth24plus",
          depthWriteEnabled: false,
          depthCompare: "equal",
        },
      })
    : undefined;
  signal.throwIfAborted();

  const allocations: (GPUBuffer | GPUTexture)[] = [];
  let configured = false;
  function own<T extends GPUBuffer | GPUTexture>(allocation: T): T {
    allocations.push(allocation);
    return allocation;
  }
  function dispose() {
    if (configured) context?.unconfigure();
    for (const allocation of allocations) allocation.destroy();
    allocations.length = 0;
    configured = false;
  }
  let renderer: Renderer | undefined;
  let failure: unknown;
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  try {
    const mesh = assets?.mesh ?? cubeMesh();
    const textureSize = assets?.textureSize ?? 4;
    const geometry = own(
      device.createBuffer({
        size: mesh.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      }),
    );
    const uniform = own(
      device.createBuffer({
        size: 80,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
    );
    const texture = own(
      device.createTexture({
        size: [textureSize, textureSize],
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      }),
    );
    const depth = own(
      device.createTexture({
        size: [canvas.width, canvas.height],
        format: "depth24plus",
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      }),
    );
    const depthView = depth.createView();
    const pixels = assets?.pixels ?? new Uint8Array(64);
    for (let i = 0; !assets && i < 16; i++) {
      pixels.set(
        (i + Math.floor(i / 4)) % 2 === 0
          ? [64, 190, 166, 255]
          : [32, 113, 111, 255],
        i * 4,
      );
    }
    device.queue.writeBuffer(geometry, 0, mesh);
    device.queue.writeTexture(
      { texture },
      pixels,
      { bytesPerRow: textureSize * 4 },
      [textureSize, textureSize],
    );
    const bindGroup = device.createBindGroup({
      layout: bindings,
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        {
          binding: 1,
          resource: device.createSampler({
            minFilter: "nearest",
            magFilter: "nearest",
          }),
        },
        { binding: 2, resource: texture.createView() },
      ],
    });
    context.configure({
      device,
      format,
      alphaMode: "opaque",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });

    configured = true;
    const animationTime = new Float32Array(1);
    renderer = {
      draw(transform, seconds = 0) {
        animationTime[0] = seconds;
        device.queue.writeBuffer(uniform, 64, animationTime);
        device.queue.writeBuffer(uniform, 0, transform);
        const encoder = device.createCommandEncoder();
        const colorView = context.getCurrentTexture().createView();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: colorView,
              clearValue: { r: 0.09, g: 0.14, b: 0.23, a: 1 },
              loadOp: "clear",
              storeOp: "store",
            },
          ],
          depthStencilAttachment: {
            view: depthView,
            depthClearValue: 1,
            depthLoadOp: "clear",
            depthStoreOp: highlight ? "store" : "discard",
          },
        });
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.setVertexBuffer(0, geometry);
        pass.draw(mesh.length / 8);
        pass.end();
        if (highlight) {
          const overlay = encoder.beginRenderPass({
            colorAttachments: [
              { view: colorView, loadOp: "load", storeOp: "store" },
            ],
            depthStencilAttachment: {
              view: depthView,
              depthLoadOp: "load",
              depthStoreOp: "discard",
            },
          });
          overlay.setPipeline(highlight);
          overlay.setBindGroup(0, bindGroup);
          overlay.setVertexBuffer(0, geometry);
          overlay.draw(mesh.length / 8);
          overlay.end();
        }
        device.queue.submit([encoder.finish()]);
      },
      dispose,
    };
  } catch (error) {
    failure = error;
  }
  const validation = device.popErrorScope();
  const memory = device.popErrorScope();
  try {
    const [invalid, pressure] = await Promise.all([validation, memory]);
    signal.throwIfAborted();
    if (failure) throw failure;
    if (invalid || pressure) throw new Error((invalid ?? pressure)?.message);
    if (!renderer) throw new Error("Renderer unavailable");
    return renderer;
  } catch (error) {
    dispose();
    throw error;
  }
}
