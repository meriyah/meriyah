import { describe, expect, it } from "bun:test";
import { type Options } from "../../../../src/options.ts";
import { parseSource } from "../../../../src/parser.ts";
import { fail } from "../../../test-utils.ts";

const moduleOptions: Options = { sourceType: "module" };
const commonjsOptions: Options = { sourceType: "commonjs" };
const title = (code: string, options?: Options) =>
  options?.sourceType ? `${code} (${options.sourceType})` : code;

describe("Statements - using declarations", () => {
  const declarations: Array<{
    code: string;
    kind: "using" | "await using";
    options?: Options;
  }> = [
    { code: "{ using resource = acquire(); }", kind: "using" },
    { code: "function f() { using resource = acquire(); }", kind: "using" },
    {
      code: "using resource = acquire();",
      kind: "using",
      options: moduleOptions,
    },
    {
      code: "await using resource = acquire();",
      kind: "await using",
      options: moduleOptions,
    },
    {
      code: "async function f() { await using resource = acquire(); }",
      kind: "await using",
    },
    {
      code: "async function f() { await /* no line break */ using resource = acquire(); }",
      kind: "await using",
    },
    { code: "{ using first = a, second = b; }", kind: "using" },
    { code: "{ using as = acquire(); }", kind: "using" },
    {
      code: "await using as = acquire();",
      kind: "await using",
      options: moduleOptions,
    },
    {
      code: "using resource = acquire();",
      kind: "using",
      options: commonjsOptions,
    },
  ];

  for (const { code, kind, options } of declarations) {
    it(title(code, options), () => {
      const program = parseSource(code, options);
      const declaration =
        program.body[0].type === "BlockStatement"
          ? program.body[0].body[0]
          : program.body[0].type === "FunctionDeclaration"
            ? program.body[0].body!.body[0]
            : program.body[0];

      expect(declaration).toMatchObject({ type: "VariableDeclaration", kind });
    });
  }

  it("emits ERM declaration kinds in for heads", () => {
    const classicFor = parseSource(
      "for (using resource = acquire(); condition; update()) {}",
    );
    const forOf = parseSource("for (using resource of resources) {}");
    const awaitForOf = parseSource(
      "async function f() { for (await using resource of resources) {} }",
    );
    const forAwaitUsing = parseSource(
      "async function f() { for await (using resource of resources) {} }",
    );
    const forAwaitAwaitUsing = parseSource(
      "async function f() { for await (await using resource of resources) {} }",
    );

    expect(classicFor.body[0]).toMatchObject({
      type: "ForStatement",
      init: { type: "VariableDeclaration", kind: "using" },
    });
    expect(forOf.body[0]).toMatchObject({
      type: "ForOfStatement",
      left: { type: "VariableDeclaration", kind: "using" },
    });
    expect(awaitForOf.body[0]).toMatchObject({
      type: "FunctionDeclaration",
      body: {
        body: [
          {
            type: "ForOfStatement",
            left: { type: "VariableDeclaration", kind: "await using" },
          },
        ],
      },
    });
    expect(forAwaitUsing.body[0]).toMatchObject({
      type: "FunctionDeclaration",
      body: {
        body: [
          {
            type: "ForOfStatement",
            await: true,
            left: { type: "VariableDeclaration", kind: "using" },
          },
        ],
      },
    });
    expect(forAwaitAwaitUsing.body[0]).toMatchObject({
      type: "FunctionDeclaration",
      body: {
        body: [
          {
            type: "ForOfStatement",
            await: true,
            left: { type: "VariableDeclaration", kind: "await using" },
          },
        ],
      },
    });
  });

  it("keeps using available as an identifier", () => {
    expect(() =>
      parseSource(`
        var using = function () {};
        using = other;
        using();
        using: while (false) break using;
        ({ using: 1, using() {} });
        object.using;
        for (using of resources) {}
        for (using of of) {}
      `),
    ).not.toThrow();
  });

  it("parses using as a bare arrow parameter at statement position", () => {
    for (const lexical of [false, true]) {
      const expressionBody = parseSource("using => 0", { lexical });
      const blockBody = parseSource("using => {}", { lexical });

      expect(expressionBody.body[0]).toMatchObject({
        type: "ExpressionStatement",
        expression: {
          type: "ArrowFunctionExpression",
          params: [{ type: "Identifier", name: "using" }],
          body: { type: "Literal", value: 0 },
        },
      });
      expect(blockBody.body[0]).toMatchObject({
        type: "ExpressionStatement",
        expression: {
          type: "ArrowFunctionExpression",
          params: [{ type: "Identifier", name: "using" }],
          body: { type: "BlockStatement" },
        },
      });
    }
  });

  it("parses a sequence that starts with a using arrow function", () => {
    for (const lexical of [false, true]) {
      for (const [code, bodyType] of [
        ["using => a, b", "Identifier"],
        ["using => {}, b", "BlockStatement"],
      ]) {
        const { body } = parseSource(code, { lexical, ranges: true });

        expect(body).toHaveLength(1);
        expect(body[0]).toMatchObject({
          type: "ExpressionStatement",
          start: 0,
          end: code.length,
          expression: {
            type: "SequenceExpression",
            start: 0,
            end: code.length,
            expressions: [
              {
                type: "ArrowFunctionExpression",
                params: [{ type: "Identifier", name: "using" }],
                body: { type: bodyType },
                start: 0,
                end: code.length - ", b".length,
              },
              { type: "Identifier", name: "b" },
            ],
          },
        });
      }
    }
  });

  it("keeps existing using arrow expression positions valid", () => {
    for (const code of [
      "(using) => 0",
      "x = using => 0",
      "f(using => 0)",
      "if (1) using => 0",
    ]) {
      expect(() => parseSource(code)).not.toThrow();
    }
  });

  it("keeps using followed by property access out of the declaration grammar", () => {
    expect(() =>
      parseSource("var using = []; using[index] = value;"),
    ).not.toThrow();
    expect(() =>
      parseSource("async function f() { var using = []; await using[index]; }"),
    ).not.toThrow();
  });

  it("honors line terminators in contextual declaration heads", () => {
    expect(() =>
      parseSource("{ var using, let; using\nlet = value; }"),
    ).not.toThrow();
    expect(() =>
      parseSource(
        "async function f() { var using, let; await using\nlet = value; }",
      ),
    ).not.toThrow();
  });

  it("allows await as a using binding after crossing a static-block function boundary", () => {
    expect(() =>
      parseSource("class C { static { (() => { using await = null; }); } }"),
    ).not.toThrow();
  });

  it("allows a strict mode reserved word as a using binding in sloppy mode", () => {
    for (const name of [
      "static",
      "implements",
      "interface",
      "package",
      "private",
      "protected",
      "public",
    ]) {
      for (const code of [
        `{ using ${name} = acquire(); }`,
        `for (using ${name} of resources) {}`,
        `async function f() { await using ${name} = acquire(); }`,
        `async function f() { for (await using ${name} of resources) {} }`,
      ]) {
        const program = parseSource(code);
        expect(JSON.stringify(program)).toContain(`"name":"${name}"`);
        expect(() => parseSource(`"use strict"; ${code}`)).toThrow();
        expect(() => parseSource(code, moduleOptions)).toThrow();
      }
    }
  });

  it("allows of as a using binding in a classic for statement", () => {
    const program = parseSource(
      "for (using of = acquire(); condition; update()) {}",
    );

    expect(program.body[0]).toMatchObject({
      type: "ForStatement",
      init: {
        type: "VariableDeclaration",
        kind: "using",
        declarations: [{ id: { type: "Identifier", name: "of" } }],
      },
    });
  });

  it("reads a regular expression after of in a for-of with using as the left side", () => {
    for (const [code, pattern] of [
      ["for (using of /a/) {}", "a"],
      ["for (using of /=a/g) {}", "=a"],
    ]) {
      expect(parseSource(code).body[0]).toMatchObject({
        type: "ForOfStatement",
        await: false,
        left: { type: "Identifier", name: "using" },
        right: expect.objectContaining({
          regex: expect.objectContaining({ pattern }),
        }),
      });
    }

    const program = parseSource(
      "async function f() { for await (using of /a/) {} }",
    );
    expect((program.body[0] as any).body.body[0]).toMatchObject({
      type: "ForOfStatement",
      await: true,
      left: { type: "Identifier", name: "using" },
      right: { regex: { pattern: "a", flags: "" } },
    });
  });

  it("parses using as an identifier in a for head when no binding follows it", () => {
    for (const [code, type] of [
      ["for (using.x of y) {}", "ForOfStatement"],
      ["for (using[x] of y) {}", "ForOfStatement"],
      ["for (using in x) {}", "ForInStatement"],
      ["for (using;;) {}", "ForStatement"],
      ["for (using = 1;;) {}", "ForStatement"],
    ] as const) {
      const statement = parseSource(code).body[0];
      expect(statement.type).toBe(type);
      expect(JSON.stringify(statement)).not.toContain("VariableDeclaration");
      expect(JSON.stringify(statement)).toContain('"name":"using"');
    }
  });

  it("parses await using as an await expression in a classic for head when no binding follows it", () => {
    for (const code of [
      "async function f() { for (await using.x;;) {} }",
      "async function f() { for (await using[0];;) {} }",
    ]) {
      const program = parseSource(code);
      expect((program.body[0] as any).body.body[0].init).toMatchObject({
        type: "AwaitExpression",
        argument: {
          type: "MemberExpression",
          object: { type: "Identifier", name: "using" },
        },
      });
    }
  });

  const invalidForHeads: Array<[code: string, message: string]> = [
    [
      "for (using of = a of b) {}",
      "'for-of' loop head declarations can not have an initializer",
    ],
    [
      "for (using of = a in b) {}",
      "'for-in' loop head declarations can not have an initializer",
    ],
    ["for (using of;;) {}", "Missing initializer in using declaration"],
    ["for (using of, b = 1;;) {}", "Missing initializer in using declaration"],
    [
      "for (using of = a, b of c) {}",
      "Invalid left-hand side in for-of loop: Must have a single binding",
    ],
    [
      "for (using of = a, b in c) {}",
      "Invalid left-hand side in for-in loop: Must have a single binding",
    ],
    [
      "async function f() { class C { static { for (await using x of y) {} } } }",
      'cannot use "await" in static blocks',
    ],
    [
      "async function f() { for (await x ** 2;;) {} }",
      "Unary expressions as the left operand of an exponentiation expression must be disambiguated with parentheses",
    ],
    [
      "async function f() { for (await using ** 2;;) {} }",
      "Unary expressions as the left operand of an exponentiation expression must be disambiguated with parentheses",
    ],
  ];

  for (const [code, message] of invalidForHeads) {
    it(`rejects ${code}`, () => {
      expect(() => parseSource(code)).toThrow(message);
    });
  }

  const duplicateBindingCases = [
    {
      name: "using declarations",
      code: "{ using resource = a, resource = b; }",
      binding: "resource",
    },
    {
      name: "using declarations in classic for heads",
      code: "for (using of = a, of = b;;) {}",
      binding: "of",
    },
    {
      name: "await using declarations",
      code: "async function f() { await using resource = a, resource = b; }",
      binding: "resource",
    },
    {
      name: "await using declarations in classic for heads",
      code: "async function f() { for (await using resource = a, resource = b;;) {} }",
      binding: "resource",
    },
  ];

  for (const { name, code, binding } of duplicateBindingCases) {
    it(`gates duplicate bindings on the lexical option for ${name}`, () => {
      expect(() => parseSource(code, { lexical: false })).not.toThrow();
      expect(() => parseSource(code, { lexical: true })).toThrow(
        `Duplicate binding '${binding}'`,
      );
    });
  }

  const invalidDeclarations: Array<{ code: string; options?: Options }> = [
    { code: "using resource = acquire();" },
    { code: "using resource = acquire();", options: { sourceType: "script" } },
    { code: "await using resource = acquire();", options: commonjsOptions },
    { code: "await using resource = acquire();" },
    { code: "function f() { await using resource = acquire(); }" },
    { code: "{ using { resource } = acquire(); }" },
    { code: "async function f() { await using [resource] = acquire(); }" },
    { code: "{ using resource; }" },
    { code: "async function f() { await using resource; }" },
    { code: "{ using resource\nof }" },
    { code: "async function f() { await using resource\nof }" },
    { code: "for (using resource in resources) {}" },
    {
      code: "async function f() { for (await using resource in resources) {} }",
    },
    { code: "for (using resource = acquire() of resources) {}" },
    {
      code: "async function f() { for (await using resource = acquire() of resources) {} }",
    },
    { code: "{ using let = acquire(); }" },
    { code: "async function f() { await using let = acquire(); }" },
    { code: "if (condition) using resource = acquire();" },
    { code: "label: using resource = acquire();" },
    { code: "switch (value) { case 0: using resource = acquire(); }" },
    { code: "class C { static { using await = acquire(); } }" },
    { code: "class C { static { await using resource = acquire(); } }" },
  ];

  for (const { code, options } of invalidDeclarations) {
    it(`rejects ${title(code, options)}`, () => {
      expect(() => parseSource(code, options)).toThrow();
    });
  }
});

fail("Statements - invalid using arrow expressions", [
  { code: "await using => 0", options: moduleOptions },
  "async function f() { await using => 0; }",
  "using\n=> 0",
  { code: "await using\n=> 0", options: moduleOptions },
]);

fail("Statements - using without an initializer", [
  "{ using foo\nbar(); }",
  "async () => { await using foo\nbar(); }",
  "for (using of;;) {}",
  "for (using foo;;) {}",
]);

fail("Statements - await using errors", [
  { code: "await /*\n*/ using resource = acquire();", options: moduleOptions },
  { code: "await using ** 2;", options: moduleOptions },
]);

fail("Statements - using declarations in a case or default clause", [
  "switch (value) { case 0: using resource = acquire(); }",
  "switch (value) { case 0: using resource = acquire() }",
  "switch (value) {\n  default:\n    using resource = acquire();\n    break;\n}",
  "async function f() { switch (value) { case 0: await using resource = acquire(); } }",
  {
    code: "switch (value) { default: await using resource = acquire(); }",
    options: moduleOptions,
  },
]);
