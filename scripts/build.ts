import { rm } from "node:fs/promises";
import path from "node:path";
import packageJson from "../package.json" with { type: "json" };

const projectRoot = path.join(import.meta.dirname, "..");
const distDirectory = path.join(projectRoot, "dist");
const entryFileName = "meriyah.ts";
const entryFile = path.join(projectRoot, entryFileName);
const metaFiles = ["README.md", "CHANGELOG.md", "LICENSE.md"];
const IS_CI = Boolean(Bun.env.CI);

async function buildEntry() {
  /*
  Creating this entry file for following reasons:

  1. Reexport `version` from `package.json` in `src/index.ts` may cause the
     bundled JS file contains full content of `package.json` without a workaround
     see https://github.com/meriyah/meriyah/pull/796#issuecomment-7940915109
  1. Reexport `version` from `package.json` requires `package.json`
     to be published to `jsr.io`, which is unnecessary.
  1. Bun cannot bundle types file, build directly from `src/index.ts`
     emits may `.d.mts` files next to the entry files.
     see https://github.com/meriyah/meriyah/pull/800
  */
  await Bun.file(entryFile).write(
    `
      export const version: string = ${JSON.stringify(packageJson.version)};
      export * from "./src/index.ts";
    `
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .join("\n"),
  );
}

async function buildNpmPackage() {
  await Promise.all([
    Bun.build({
      root: projectRoot,
      entrypoints: [entryFile],
      format: "esm",
      outdir: distDirectory,
      naming: "meriyah.mjs",
      dts: true,
    }),
    Bun.build({
      root: projectRoot,
      entrypoints: [entryFile],
      format: "esm",
      outdir: distDirectory,
      naming: "meriyah.min.mjs",
      minify: true,
      emitDCEAnnotations: true,
    }),
  ]);

  await Bun.file(path.join(distDirectory, "meriyah.aot.mts")).delete();
}

async function buildJsrPackage() {
  const { name, version } = IS_CI
    ? {
        name: "@meriyah/meriyah",
        version: packageJson.version,
      }
    : /*
      Debug publish script locally

      ```sh
      bun run build && deno publish --allow-dirty --dry-run
      # OR
      bun run build && bunx jsr publish --allow-dirty --dry-run
      ```
      */
      {
        name: "@fisker/test-meriyah-publishing",
        version: `0.0.0-${Math.floor(Date.now() / 1000)}`,
      };

  await Bun.file(path.join(projectRoot, "jsr.json")).write(
    JSON.stringify({
      name,
      version,
      license: packageJson.license,
      exports: `./${entryFileName}`,
      publish: {
        include: [entryFileName, "jsr.json", "src/", ...metaFiles],
      },
    }),
  );
}

await rm(distDirectory, { recursive: true, force: true });
await buildEntry();
await Promise.all([buildNpmPackage(), buildJsrPackage()]);
