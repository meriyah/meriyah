import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { Features } from "../../../src/features.ts";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Decorators", () => {
  for (const text of [
    "var foo = @dec class Bar { bam() { f(); } }",
    "class A { @dec *m(){} }",
    "class A { @a.b.c.d(e, f)     m(){}}",
    "class Bar{ @outer( @classDec class { @inner innerMethod() {} } ) outerMethod() {} }",
    "@(foo().bar) class Foo { @(member[expression]) method() {} @(foo + bar) method2() {} }",
    outdent`
      @foo('bar')
      class Foo {}
    `,
    "(class A { @foo get getter(){} })",
    "class A { @foo get getter(){} }",
    "class A { @foo set setter(bar){} }",
    "class A { @foo async bar(){} }", // allowed?
    "@foo class Foo {}",
    outdent`
      @outer({
        store: @inner class Foo {}
      })
      class Bar {
      }
    `,
    outdent`
      @({
        store: @inner class Foo {}
      })
      class Bar {
      }
    `,
    outdent`
      @foo(@bar class Bar{})
      class Foo {}
    `,
    "class Foo { @foo @bar bar() {} }",
    "class Foo { @foo bar() {} }",
    "var foo = class Bar { @foo Zoo() {} }",
    outdent`
      @foo('bar')
      class Foo {}
    `,
    "@abc class Foo {}",
    outdent`
      class A {
        @dec *m(){}
      }
    `,
    outdent`
      (class A {
        @dec *m(){}
      })
    `,
    outdent`
      class A {
        @a.b.c.d(e, f)
        m(){}
      }
    `,
    "class A { @foo async a(){} }",
    outdent`
      class Foo {
        @dec
        static bar() {}
      }
    `,
    "class A { accessor = 1}",
    "class A { accessor x}",
    "class A { accessor x = 1}",
    "class A { @a.b accessor = 1}",
    "class A { @dec accessor x}",
    "class A { @dec accessor x = 1}",
    "(class { @a.b accessor = 1})",
    "(class { @dec accessor x})",
    "(class { @dec accessor x = 1})",
    "(@dec class {})",
    // The line break ends the field, the decorator belongs to the next member
    "class A { static\n@dec b }",
    "class A { get\n@dec b() {} }",
    "class A { set\n@dec static b }",
    "class A { static get\n@dec b }",
    "class A { @a static\n@b c }",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { features: Features.Decorators });
      });
    });
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { features: Features.Decorators, webcompat: true });
      });
    });
  }

  fail("Decorators (fail)", [
    {
      code: "@() => {} class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "@(a) => a class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "@(a, ...b) => {} class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @() => {} m() {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { accessor a() {}}",
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: "class A { @dec accessor a() {}}",
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: "class A { accessor @dec a}",
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: "class A { static @dec a }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { get @dec a() {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "if (1) @dec class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "if (1); else @dec class {}",
      options: { features: Features.Decorators },
    },
    {
      code: "for (;;) @dec class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "label: @dec class A {}",
      options: { features: Features.Decorators },
    },
    {
      code: "class A {  constructor(@foo x) {} }",
      options: { sourceType: "module", features: Features.Decorators },
    },
    { code: "@decorate", options: { features: Features.Decorators } },
    {
      code: "class A { @abc constructor(){} }",
      options: { sourceType: "module", features: Features.Decorators },
    },
    // With decorators disabled, the error is at the @ itself.
    "if (ok) @dec class A {}",
    "const A = @dec class {};",
    {
      code: "export @dec class A {}",
      options: { sourceType: "module" },
    },
    {
      code: "export default @decorator class Foo {}",
      options: { sourceType: "module" },
    },
    {
      code: "class Foo {@abc constructor(){}",
      options: { features: Features.Decorators },
    },
    { code: "class A { @dec }", options: { features: Features.Decorators } },
    { code: "class A { @dec ;}", options: { features: Features.Decorators } },
    {
      code: "var obj = { method(@foo x) {} };",
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo { constructor(@foo x) {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo { @abc constructor(){} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo {  @a; m(){}}",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @dec static {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @a @b static {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @dec\n static\n {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "(class { @dec static {} })",
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo { @abc constructor(){} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @foo && bar method() {}  }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { @foo && bar; method() {}  }",
      options: { features: Features.Decorators },
    },
    {
      code: '@dec\nimport "mod";',
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@bar export const foo = 1;",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@bar export {Foo};",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: '@bar export * from "./foo";',
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@bar export default function foo() {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@bar export const lo = {a: class Foo {}};",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    { code: "@bar const foo = 1;", options: { features: Features.Decorators } },
    {
      code: "@bar function foo() {}",
      options: { features: Features.Decorators },
    },
    {
      code: "(@bar const foo = 1);",
      options: { features: Features.Decorators },
    },
    {
      code: "(@bar function foo() {})",
      options: { features: Features.Decorators },
    },
    { code: "@bar;", options: { features: Features.Decorators } },
    { code: "@bar();", options: { features: Features.Decorators } },
    {
      code: "@foo export @bar class A {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@foo export default @bar class A {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    { code: "@dec[0] class A {}", options: { features: Features.Decorators } },
    {
      code: '@dec["x"] class A {}',
      options: { features: Features.Decorators },
    },
    { code: "@dec?.b class A {}", options: { features: Features.Decorators } },
    { code: "@dec?.() class A {}", options: { features: Features.Decorators } },
    { code: "@dec().b class A {}", options: { features: Features.Decorators } },
    { code: "@dec()() class A {}", options: { features: Features.Decorators } },
    {
      code: "@dec()() class A {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    { code: "@dec()() => {}", options: { features: Features.Decorators } },
    {
      code: "@dec()() => {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    { code: "@this.x class A {}", options: { features: Features.Decorators } },
    {
      code: "class A { @dec[0] m() {} }",
      options: { features: Features.Decorators },
    },
    // decorators in parseClassExpression
    { code: "(@dec a)", options: { features: Features.Decorators } },
  ]);

  describe("Decorator class element boundaries", () => {
    for (const [keySource, key] of [
      ["0", { type: "Literal", value: 0 }],
      ["first", { type: "Identifier", name: "first" }],
    ] as const) {
      it(`splits a computed [${keySource}] field from the following method`, () => {
        const program = parseSource(
          outdent`
            class A {
              @decorators
              [${keySource}]
              method() {}
            }
          `,
          { features: Features.Decorators },
        );
        const declaration = program.body[0];

        t.equal(declaration.type, "ClassDeclaration");
        if (declaration.type !== "ClassDeclaration") return;

        t.deepEqual(declaration.body.body, [
          {
            type: "PropertyDefinition",
            key,
            value: null,
            static: false,
            computed: true,
            decorators: [
              {
                type: "Decorator",
                expression: {
                  type: "Identifier",
                  name: "decorators",
                },
              },
            ],
          },
          {
            type: "MethodDefinition",
            kind: "method",
            static: false,
            computed: false,
            key: {
              type: "Identifier",
              name: "method",
            },
            value: {
              type: "FunctionExpression",
              params: [],
              body: {
                type: "BlockStatement",
                body: [],
              },
              async: false,
              generator: false,
              id: null,
            },
            decorators: [],
          },
        ]);
      });
    }

    it("preserves the computed key in the #407 field shape", () => {
      const program = parseSource(
        outdent`
          class A {
            @decorators
            [x] = 1
          }
        `,
        { features: Features.Decorators },
      );
      const declaration = program.body[0];

      t.equal(declaration.type, "ClassDeclaration");
      if (declaration.type !== "ClassDeclaration") return;

      t.deepEqual(declaration.body.body, [
        {
          type: "PropertyDefinition",
          key: {
            type: "Identifier",
            name: "x",
          },
          value: {
            type: "Literal",
            value: 1,
          },
          static: false,
          computed: true,
          decorators: [
            {
              type: "Decorator",
              expression: {
                type: "Identifier",
                name: "decorators",
              },
            },
          ],
        },
      ]);
    });

    it("keeps grammar-legal member, call, private, and parenthesized forms", () => {
      for (const source of [
        "class A { @dec.a.b m() {} }",
        "class A { @dec() m() {} }",
        "class A { @dec.#x m() {} #x; }",
        "class A { @(dec?.[0]().x) m() {} }",
      ]) {
        t.doesNotThrow(() =>
          parseSource(source, { features: Features.Decorators, lexical: true }),
        );
      }
    });
  });

  pass("Decorators (pass)", [
    {
      code: "@(() => {}) class A {}",
      options: {
        features: Features.Decorators,
        ranges: true,
        preserveParens: true,
      },
    },
    {
      code: "class A { @dec name = 0; }",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "class A { @dec static m() {} static {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "class A {  @deco #prop; #foo = 2; test() {  this.#foo; }}",
      options: { features: Features.Decorators },
    },
    {
      code: "class A { static\n@dec b }",
      options: { features: Features.Decorators, ranges: true },
    },
    {
      code: "(class A { @foo get getter(){} })",
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: outdent`
        export default @id class Sample {
          method() {
            class Child {}
          }
        }
      `,
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: outdent`
        @bar export default
        class Foo { }
      `,
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: outdent`
        export default
        @bar class Foo { }
      `,
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: outdent`
        export default @bar
        class Foo { }
      `,
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: outdent`
        @pushElement({
          kind: "initializer",
          placement: "own",
          initializer() {
            self = this;
          }
        })
        class A {}
        new A();
      `,
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: outdent`
        @decorator
        class Foo {
          async f1() {}
          *f2() {}
          async *f3() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: "export default (@decorator class Foo {})",
      options: { sourceType: "module", features: Features.Decorators },
    },
    {
      code: outdent`
        class Foo {
          @A * b() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        function deco() {}

        class Foo {
          @deco
          *generatorMethod() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: "@deco1 @deco2() @deco3(foo, bar) @deco4({foo, bar}) class Foo {}",
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @foo('bar')
        class Foo {}
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @foo('bar')
        class Foo {}
      `,
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: outdent`
        (@foo('bar')
        class Foo {})
      `,
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: outdent`
        (@foo('bar')
        class Foo {})
      `,
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: outdent`
        class Foo {
          @dec
          static bar() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @(({ key }) => { pn = key; })
          #x = 1;

          getX() {
            return this.#x;
          }
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @deco
        class A {
          get #get() {}

          set #set(_) {}

          get #getset() {}
          set #getset(_) {}

          test() {
            this.#get;
            this.#set = 2;
            this.#getset;
            this.#getset = 2;
          }
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @deco
        class A {
          static #foo() {}

          test() {
            A.#foo();
          }
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @(({ key }) => { pn = key; })
          #x;
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        function writable(w) {
          return desc => {
            desc.descriptor.writable = w;
          }
        }

        class A {
          @writable(false)
          #x = 2;

          @writable(true)
          @writable(false)
          #y = 2;

          testX() {
            this.#x = 1;
          }

          testY() {
            this.#y = 1;
          }
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @(_ => el = _)
          static foo() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @foo(class Bar{})
        class Foo {}
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @foo get getter(){}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @outer({
          store: @inner class Foo {}
        })
        class Bar {

        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class Bar{
          @outer(
            @classDec class {
              @inner
              innerMethod() {}
            }
          )
          outerMethod() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        @({
          store: @inner class Foo {}
        })
        class Bar {

        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @dec #name = 0
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class Foo {
          @dec
          static bar() {}
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: outdent`
        class A {
          @dec static #name = 0
        }
      `,
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo { @foo @bar bar() {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "var Foo = @foo class Foo {}",
      options: { features: Features.Decorators },
    },
    {
      code: "class Foo { @foo set bar(f) {} }",
      options: { features: Features.Decorators },
    },
    {
      code: "@a(@b class C {}) @d(@e() class F {}) class G {}",
      options: { features: Features.Decorators },
    },
    {
      code: "@a(@b class C {}) @d(@e() class F {}) class G {}",
      options: { features: Features.Decorators, sourceType: "module" },
    },
    {
      code: "@a class G {}",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "class A { @dec accessor a }",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "class A { @dec accessor #a }",
      options: { features: Features.Decorators },
    },
    {
      code: "@\n dec() class C {}",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "(@\n dec() class C {})",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "@\n x.y class D {}",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "@\n (dec()) class C {}",
      options: {
        features: Features.Decorators,
        ranges: true,
        loc: true,
        preserveParens: true,
      },
    },
    {
      code: "@\n (x.y) class D {}",
      options: {
        features: Features.Decorators,
        ranges: true,
        loc: true,
        preserveParens: true,
      },
    },
    {
      code: "class A { @dec\nx }",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "class A { @dec\nx(){} }",
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
    {
      code: "@dec export class E {};",
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: "@dec export default class {};",
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: "export @dec class E {};",
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: "export default @dec class {};",
      options: {
        features: Features.Decorators,
        sourceType: "module",
        ranges: true,
        loc: true,
      },
    },
    {
      code: outdent`
        class C {
          @dec method() {}
          @dec static method() {}
          @dec field;
          @dec static field;
        }
      `,
      options: { features: Features.Decorators, ranges: true, loc: true },
    },
  ]);

  for (const text of ["@foo class Foo {}", "class Foo { accessor foo }"]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { features: Features.Decorators });
      });
      t.throws(() => {
        parseSource(text);
      });
    });
  }
});
