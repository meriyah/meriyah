import { describe } from "bun:test";
import { fail } from "../../test-utils.ts";

describe("Expressions - Global code", () => {
  fail("Expressions - Yield (fail)", [
    "() => { super.foo; };",
    "() => { super(); };",
    "super.property;",
    "return;",
    "export default null;",
    "() => { new.target; };",
  ]);
});
