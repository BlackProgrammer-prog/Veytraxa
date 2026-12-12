const staticExport = process.env.VTX_STATIC_EXPORT === "1";

export default {
  reactStrictMode: true,
  allowedDevOrigins: ["127.0.0.1"],
  compress: false,
  ...(staticExport ? { output: "export", trailingSlash: true } : { async headers() {
    return [
      { source: "/veytraxa/:slug/:file(data-shader-.*\\.wgsl)", headers: [{ key: "Content-Type", value: "text/wgsl" }] },
      { source: "/veytraxa/:slug/:file(.*\\.vxb)", headers: [{ key: "Content-Type", value: "application/octet-stream" }] },
    ];
  } }),
};
