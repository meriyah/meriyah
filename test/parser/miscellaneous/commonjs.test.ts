import { describe } from "bun:test";
import { fail, pass } from "../../test-utils.ts";

describe("Statements - Return", () => {
  fail("Commonjs (fail)", [
    "return",
    "new.target",
    // https://github.com/acornjs/acorn/issues/1376#issuecomment-2960924476
    {
      code: "class X { static { return; } }",
      options: { sourceType: "commonjs" },
    },
  ]);

  pass("Commonjs (pass)", [
    { code: "return", options: { sourceType: "commonjs" } },
    { code: "new.target", options: { sourceType: "commonjs" } },
    // https://github.com/acornjs/acorn/issues/1376#issuecomment-2960396571
    { code: "using foo = null", options: { sourceType: "commonjs" } },
  ]);
});
