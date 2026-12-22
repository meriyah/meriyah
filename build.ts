await Bun.build({
  entrypoints: ["./src/meriyah.ts"],
  format: "esm",
  outdir: "./dist",
  naming: "meriyah.mjs",
  dts: true,
});

await Bun.build({
  entrypoints: ["./src/meriyah.ts"],
  format: "esm",
  outdir: "./dist",
  naming: "meriyah.min.mjs",
  minify: true,
});

export {};
