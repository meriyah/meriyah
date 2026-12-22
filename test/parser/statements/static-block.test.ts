import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Class static initialization block", () => {
  fail("Class static initialization block (fail)", [
    "class A { static { super() } }",
    "class A {}; class B extends A { static { super() } }",
    "class A { static async {} }",
    "class A { async static {} }",
    "async function t() { class A { static { await 0 } } }",
    "async function t() { class A { static { for await (x of y); } } }",
    {
      code: "class A { static { for await (x of y); } }",
      options: { sourceType: "module" },
    },
    "class A { static {} = 1 }",
    "class A { static {}\n= 1 }",
    {
      code: "class A { static { let f; function f() {} } }",
      options: { lexical: true },
    },
    {
      code: "class A { static { { var x } let x } }",
      options: { lexical: true },
    },
  ]);

  for (const text of [
    outdent`
      class C {
        static {
          async function t() { return await 0; }
        }
      }
    `,
    outdent`
      class C {
        static {
          (async function t() { return await 0; })
        }
      }
    `,
    outdent`
      class C {
        static {
          (async function() { return await 0; })
        }
      }
    `,
    outdent`
      class C {
        static {
          (async t => { return await 0; })
        }
      }
    `,
    outdent`
      class C {
        static {
          (async (t) => { return await 0; })
        }
      }
    `,
    "class C { static { async function t() { for await (x of y); } } }",
    "class C { static { async () => { for await (x of y); }; } }",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text);
      });
    });
  }

  pass("Class static initialization block (pass)", [
    { code: "class A { static {} }", options: { loc: true, ranges: true } },
    "class A { static { this.a } }",
    "class A {}; class B extends A { static { super.a } }",
    {
      code: "class A { static { function f() {} var f } }",
      options: { lexical: true },
    },
    {
      code: "class A { static { var f; function f() {} } }",
      options: { lexical: true },
    },
    {
      code: "class A { static { function f() {} function f() {} } }",
      options: { lexical: true },
    },
    { code: "let x; class A { static { var x } }", options: { lexical: true } },
    { code: "class A { static { var x } } let x", options: { lexical: true } },
    {
      code: "function g() { let x; class A { static { var x } } }",
      options: { lexical: true },
    },
    "class A { static { using x = y } }",
  ]);
});
