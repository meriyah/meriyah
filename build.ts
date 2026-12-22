const virtualFiles = {
  entrypoints: ["./meriyah.ts"],
  files: {
    // Bundle from the virtual file entry so the `.d.ts` files can be bundled
    // into a separate directory instead of next to the JS files.
    "./meriyah.ts": 'export * from "./src/meriyah.ts";',
  },
};

await Bun.build({
  ...virtualFiles,
  format: "esm",
  outdir: "./dist",
  naming: "meriyah.mjs",
  dts: true,
});

await Bun.build({
  ...virtualFiles,
  format: "esm",
  outdir: "./dist",
  naming: "meriyah.min.mjs",
  minify: true,
});

await Bun.file("./dist/meriyah.aot.mts").delete();

export {};
