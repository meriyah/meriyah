import { fail, pass } from "../../test-utils.ts";

fail("RegExp", [
  String.raw`/\B*/u`,
  "/a{2,1}/",
  "x = /(/g;",
  "/[b-a]/",
  "/a{2,1}",
  "/[b-a]\n/",
]);

pass("RegExp", [
  { code: String.raw`/\B*/u`, options: { validateRegex: false } },
]);
