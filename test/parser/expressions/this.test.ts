import { describe } from "bun:test";
import { pass } from "../../test-utils.ts";

describe("Expressions - This", () => {
  pass("Expressions - This (pass)", [
    "this._global = _global;",
    "this\n/foo;",
    "this\n/foo/g;",
  ]);
});
