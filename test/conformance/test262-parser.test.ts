import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import * as meriyah from "../../src/meriyah.ts";
import runTest from "../../test262/run-test262.mjs";

console.debug("Running Test262 tests with Meriyah");

describe("Test262", function () {
  it(
    "Should pass tests",
    async () => {
      const exitCode = await runTest(meriyah);
      t.equal(exitCode, 0);
    },
    Infinity,
  );
});
