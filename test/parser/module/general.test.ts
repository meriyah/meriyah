import { describe, expect, it } from "bun:test";
import { Features } from "../../../src/features.ts";
import { parseSource } from "../../../src/parser.ts";
import { fail } from "../../test-utils.ts";

describe("Module - General", () => {
  describe("regular expression after a declaration without a semicolon", () => {
    for (const declaration of [
      'import "m"',
      'import a from "m"',
      'import * as a from "m"',
      'import { a } from "m"',
      'import a, { b } from "m"',
      'import a from "m" with { type: "json" }',
      'import a from "m" with {}',
      'export * from "m"',
      'export * as a from "m"',
      'export * from "m" with { type: "json" }',
      'export { a } from "m"',
      'export {} from "m" with { type: "json" }',
      "export {}",
      "var a; export { a }",
    ]) {
      it(declaration, () => {
        const { body } = parseSource(`${declaration}\n/=b/g.test(c)`, {
          sourceType: "module",
        });
        expect(body.at(-1)).toMatchObject({
          type: "ExpressionStatement",
          expression: {
            callee: { object: { regex: { pattern: "=b", flags: "g" } } },
          },
        });

        // Without a line break the semicolon is required
        expect(() =>
          parseSource(`${declaration} /b/g`, { sourceType: "module" }),
        ).toThrow();
      });
    }

    it('import source from "m"', () => {
      const { body } = parseSource('import source from "m"\n/b/g', {
        sourceType: "module",
        features: Features.ImportSource,
      });
      expect(body[1]).toMatchObject({
        expression: { regex: { pattern: "b", flags: "g" } },
      });
    });
  });

  fail("Module - Import (fail)", [
    {
      code: 'function () { import { default } from "module";',
      options: { sourceType: "module" },
    },
    {
      code: 'import { default } from "module" ++ }',
      options: { sourceType: "module" },
    },
    { code: 'import "module" ++ }', options: { sourceType: "module" } },
    {
      code: "class X { foo() { with (x) y; } }",
      options: { sourceType: "module" },
    },
    { code: '"use strict"\n;with (x) y;', options: { sourceType: "module" } },
    { code: "yield;", options: { sourceType: "module" } },
    { code: "?", options: { sourceType: "module" } },
    { code: 'export * from "foo" null;', options: { sourceType: "module" } },
    { code: "return;", options: { sourceType: "module" } },
    {
      code: "export default function* () {}();",
      options: { sourceType: "module" },
    },
    { code: "export default null null;", options: { sourceType: "module" } },
    {
      code: "var g; function* g() {}",
      options: { sourceType: "module", lexical: true },
    },
    {
      code: "var f; function f() {}",
      options: { sourceType: "module", lexical: true },
    },
    {
      code: "export default const x = null;",
      options: { sourceType: "module" },
    },
    {
      code: 'test262: import v from "foo";',
      options: { sourceType: "module" },
    },
    {
      code: "(class { *method() { export default null; } });",
      options: { sourceType: "module" },
    },
    { code: "if (false) return;", options: { sourceType: "module" } },
    { code: "if (false) {} else return;", options: { sourceType: "module" } },
    { code: "do return while(false);", options: { sourceType: "module" } },
    {
      code: "function foo() { }; export foo;",
      options: { sourceType: "module" },
    },
    {
      code: "function foo() { export default function() { } }",
      options: { sourceType: "module" },
    },
    {
      code: "if (false) {} else export default null;",
      options: { sourceType: "module" },
    },
  ]);
});
