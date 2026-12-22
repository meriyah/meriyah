import * as t from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "bun:test";

const IS_CI = Boolean(process.env.CI);

if (IS_CI) {
  describe("Production test", async function () {
    it("dist file exists", async () => {
      const meriyah = await import(path.join("../../dist", "meriyah.mjs"));

      t.equal(typeof meriyah.version, "string");
      t.doesNotThrow(() => {
        meriyah.parse("foo()");
        meriyah.parseModule('import foo from "foo"');
        meriyah.parseScript("foo()");
      });
    });

    it("dist min file exists", async () => {
      const meriyah = await import(path.join("../../dist", "meriyah.min.mjs"));

      t.equal(typeof meriyah.version, "string");
      t.doesNotThrow(() => {
        meriyah.parse("foo()");
        meriyah.parseModule('import foo from "foo"');
        meriyah.parseScript("foo()");
      });
    });

    it("types file exists", async () => {
      // fs reads from the current working directory.
      t.ok(await fs.exists("./dist/meriyah.d.mts"));
    });
  });
}
