import { describe } from "bun:test";
import { pass } from "../../test-utils.ts";

describe("Statements - Empty", () => {
  pass("Statements - Empty (pass)", [
    { code: ";;;;;;;;", options: { ranges: true } },
  ]);
});
