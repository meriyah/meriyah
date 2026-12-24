import * as t from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { describe, it } from "bun:test";
import packageJson from "../../package.json" with { type: "json" };

const IS_CI = Boolean(Bun.env.CI);

if (IS_CI) {
  const DIST_DIRECTORY = new URL("../../dist/", import.meta.url);

  describe("Production test", async function () {
    it("Package structure", async () => {
      const files = (
        await Array.fromAsync(
          fs.glob("**/*", {
            cwd: DIST_DIRECTORY,
            withFileTypes: true,
          }),
        )
      )
        .filter((dirent) => dirent.isFile())
        .map((file) => {
          const url = pathToFileURL(path.join(file.parentPath, file.name));
          return url.href.slice(DIST_DIRECTORY.href.length);
        });

      // Should not emit `.d.ts.map` files
      t.ok(files.every((file) => !file.endsWith(".d.mts.map")));

      const typesFileEntry = "meriyah.d.mts";
      const declarationFiles = files.filter((file) => file.endsWith(".d.mts"));
      // Should emit `.d.ts` files
      t.ok(declarationFiles.length > 0);
      // types file exists
      t.ok(files.some((file) => file === typesFileEntry));
      // `.d.mts` files should be emitted in `src/` directory
      t.ok(
        declarationFiles.every(
          (file) => file === typesFileEntry || file.startsWith("src/"),
        ),
      );

      const rootFiles = files.filter((file) => !file.includes("/"));
      // Should only emit 3 files in root
      t.deepEqual(rootFiles.toSorted(), [
        "meriyah.d.mts",
        "meriyah.min.mjs",
        "meriyah.mjs",
      ]);
    });

    for (const file of ["meriyah.mjs", "meriyah.min.mjs"]) {
      it(`dist file ${file} should work`, async () => {
        const url = new URL(file, DIST_DIRECTORY);
        // Refresh load in `--watch` mode
        url.searchParams.set("_", String(Date.now() * Math.random()));
        const meriyah = await import(url.href);

        t.equal(typeof meriyah.version, "string");
        t.equal(meriyah.version, packageJson.version);
        t.doesNotThrow(() => {
          meriyah.parse("foo()");
          meriyah.parse('import foo from "foo"', { sourceType: "module" });
          meriyah.parse("foo()", { sourceType: "script" });
          meriyah.parse("return", { sourceType: "commonjs" });
        });
      });

      it(`dist file ${file} should be pure`, async () => {
        const testFile = fileURLToPath(new URL("foo.mjs", DIST_DIRECTORY));
        const result = await Bun.build({
          entrypoints: [testFile],
          files: {
            [testFile]: `
              export {version} from "./${file}";
            `,
          },
          minify: {
            // FIXME: We should not need this to make the bundled code drop everything but `version`
            syntax: true,
          },
        });
        t.equal(result.success, true);
        t.deepEqual(result.logs, []);
        t.equal(result.outputs.length, 1);

        const code = await result.outputs[0].text();
        t.ok(code.length < 100, `Unexpected code:\n${code}`);
      });
    }
  });
}
