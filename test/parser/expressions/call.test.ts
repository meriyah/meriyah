import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Expressions - Call", () => {
  for (const text of [
    "async(a)(b)async",
    "(a)(( async () => {}) => {})",
    "async(async() () => {})(async() () => {})(y)(n)(c)", // crazy #1
    "async(async() () => {})(async() () => {})(y)(n)(c)", // crazy #2
    "async(async() () => {})(async() () => {})(async() () => {})(async() () => {})(async() () => {})", // crazy #3
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(text);
      });
    });
  }

  // The parser must not recurse once per link
  for (const [link, nodesPerLink] of [
    [".b", 1],
    ["[0]", 1],
    [".b()", 2],
    ["?.b", 1],
    ["`b`", 1],
  ] as const) {
    it(`a long chain of ${link}`, () => {
      const links = 50_000;
      const [statement] = parseSource(`a${link.repeat(links)}`).body as any[];
      let node = statement.expression;
      if (node.type === "ChainExpression") node = node.expression;

      let count = 0;
      while (node.type !== "Identifier") {
        node = node.object ?? node.callee ?? node.tag;
        count++;
      }
      t.equal(node.name, "a");
      t.equal(count, links * nodesPerLink);
    });
  }

  for (const text of ["(...[1, 2, 3])", "......[1,2,3]"]) {
    it(`function fn() { 'use strict';} fn(${text});`, () => {
      t.throws(() => {
        parseSource(`function fn() { 'use strict';} fn(${text});`);
      });
    });

    it(`function fn() { } fn(${text});`, () => {
      t.throws(() => {
        parseSource(`function fn() { } fn(${text});`);
      });
    });
  }

  for (const text of [
    "a()(a)",
    "async()()",
    "async(a)()",
    "async()(b)",
    "async(a)(b)",
    "...([1, 2, 3])",
    "...'123', ...'456'",
    "...new Set([1, 2, 3]), 4",
    "1, ...[2, 3], 4",
    "...Array(...[1,2,3,4])",
    "...NaN",
    "0, 1, ...[2, 3, 4], 5, 6, 7, ...'89'",
    "0, 1, ...[2, 3, 4], 5, 6, 7, ...'89', 10",
    "...[0, 1, 2], 3, 4, 5, 6, ...'7', 8, 9",
    "...[0, 1, 2], 3, 4, 5, 6, ...'7', 8, 9, ...[10]",
  ]) {
    it(`function fn() { 'use strict';} fn(${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`function fn() { 'use strict';} fn(${text});`);
      });
    });

    it(`function fn() { } fn(${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`function fn() { } fn(${text});`);
      });
    });

    it(`function fn() { } fn(${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`function fn() { } fn(${text});`, { webcompat: true });
      });
    });

    it(`function fn() { } fn(${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`function fn() { } fn(${text});`, { sourceType: "module" });
      });
    });
  }

  for (const text of [
    "foo(...[],);",
    "(function(obj) {}(1, 2, 3, ...[]));",
    "foo(x=1,y=x,x+y)",
    "foo(x,x=1);",
    "a.b( o.bar );",
    'a.b( o["bar"] );',
    "a.b( foo() );",
    "a.b.c( foo() );",
    "a.b( o.bar );",
    'a.b( o["bar"] );',
    "a().b",
    "a.b( foo() );",
    "a.b.c( foo() );",
    "a.b( foo() );",
    "a.b( c() ).d;",
    'eval(...{}, "x = 0;");',
    "foo()(1, 2, 3, ...{})",
    "foo(...[],)",
    "(function(obj) {}({a: 1, b: 2, ...{c: 3, d: 4}}));",
    "a.b( c() ).d.e;",
    "f();",
    "a.b( o.bar );",
    'a.b( o["bar"] );',
    "a.b( foo() );",
    "a.b.c( foo() );",
    "a.b( foo() );",
    "a.b( c() ).d;",
    'eval(...{}, "x = 0;");',
    "foo()(1, 2, 3, ...{})",
    "foo(...[],)",
    "foo(...[],);",
    "(function(obj) {}(1, 2, 3, ...[]));",
    "foo(x=1,y=x,x+y)",
    "foo(x,x=1);",
    "a.b( o.bar );",
    'a.b( o["bar"] );',
    "a.b( foo() );",
    "a.b.c( foo() );",
    "a.b( foo() );",
    "a.b( c() ).d;",
    'eval(...{}, "x = 0;");',
    "foo()(1, 2, 3, ...{})",
    "foo(...[],)",
    "(function(obj) {}({a: 1, b: 2, ...{c: 3, d: 4}}));",
    "a.b( c() ).d.e;",
    "f();",
    "g(a);",
    "h(a, b);",
    "i(a, b, ...c);",
    "j(...a);",
    "a.k();",
    "(a + b).l();",
    "a.m().n();",
    "new A();",
    "new A(a);",
    "new a.B();",
    "new a.b.C();",
    "new (a().B)();",
    "new new A()();",
    "new (A, B)();",
    "a.b( c() ).d.e((a)).f.g",
    "a.b( c() ).d.e((a = 123)).f.g",
    "(function(obj) {}({a: 1, b: 2, ...null}));",
    "(function(obj) {}({a: 1, b: 2, ...null}));",
    "(function(obj) {}({a: 1, b: 2, ...null}));",
    "(function(obj) {}({...{b: 2}, a: 3}));",
    "(function(obj) {}({...{a: 2, b: 3, c: 4, e: undefined, f: null, g: false}, a: 1, b: 7, d: 5, h: -0, i: Symbol('foo'), j: {a: 2, b: 3, c: 4, e: undefined, f: null, g: false}}));",
    "(function(obj) {}({...undefined}));",
    "(function(obj) {}(...target = [2, 3, 4]));",
    "a(String, 2).v(123).length;",
    "a(b,c).abc(1).def",
    "a(b,c).abc(1)",
    "a(b,c).abc",
    "a(b,c)",
    "foo(bar, baz)",
    "async (...a, ...b);",
    "async (...a, b);",
    "(    foo  )()",
    "f(...a)",
    "f(...a, ...b)",
    "f(...a, ...b)",
    "f();",
    "foo(...[1.1, 2.2, 3.3, 4.4, 5.5])",
    "foo(...[1])",
    "foo(...[1, 2, 3])",
    "foo(...new Set([1]))",
    "foo(...new Set([1, 2, 3, 4, 5, 6]))",
    'foo(..."")',
    "foo(...[])",
    "foo(...new Set)",
    "foo(...(function*() { })())",
    "foo(...[1, 2, 3], 4)",
    "foo(...new Set([1, 2, 3, 4]))",
    outdent`
      foo(...(function*() {
        yield 1;
        yield 2;
        yield 3;
        yield 4;
      })())
    `,
    "foo(0, ...[1], 2, 3, ...[4, 5], 6, 7, 8, ...[9])",
    "foo(0, ...[1], 2, 3, ...[4, 5], 6, 7, 8)",
    "foo.bar(...[1, 2, 3, 4, 5, 6])",
    "foo.bar(...new Set([1, 2]))",
    'foo.bar(..."")',
    "foo(...(function*(){ yield 1; yield 2; yield 3; })())",
    "foo(0, ...[1], 2, 3, ...[4, 5], 6, 7, 8, ...[9])",
    'O.nested, O.nested["returnThis"](..."test")',
    'foo.bar("tes", ..."t!!")',
    "foo.bar(0, ...[1], 2, 3, ...[4, 5], 6, 7, 8, ...[9])",
    "fn(...b(), d())",
    "fn(a(), ...b())",
    "fn(async(), ...b())",
    "fn(a(), ...b(), ...c(), d(), e())",
    "foo(1, ...[2], 3)",
    "foo(...[1])",
    "foo(0)",
    "foo(NaN)",
    'foo("")',
    "foo(false)",
    "foo({})",
    "foo([])",
    "foo(1, ...[2], 3)",
    "foo(...a);",
    "(async(...a, ...b))",
    "(async(a, ...b))",
    "(async(a, ...b = y))",
    "(async(...b = y, d))",
    "(async(...b = y, ...d))",
    outdent`
      foo();
      foo("foo");
      foo("foo", "bar");
      foo(bar());
      foo(bar("test"));
    `,
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text);
      });
    });
    it(`"use strict"; ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`"use strict"; ${text}`);
      });
    });

    it(`"use strict"; ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`"use strict"; ${text}`, { webcompat: true });
      });
    });

    it(`"use strict"; ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`"use strict"; ${text}`, { sourceType: "module" });
      });
    });
  }

  fail("Expressions - Call (fail)", [
    "a.b( c() ).d.e().().f.g.();",
    "a.b( c() ).d.e(()).f.g",
    "foo({a=1})",
    "foo({a=1}. {b=2}, {c=3} = {}))",
    "async({a=1})",
    "async({a=1}. {b=2}, {c=3} = {}))",
    "yield({a=1})",
    "yield({a=1}. {b=2}, {c=3} = {}))",
    "async({a=1}, 2)",
    "async({a=1}, (b))",
    "async(x, {a=1}, 2)",
    "async(...x, {a=1}, 2)",
    "async([{a=1}], 2)",
    "async({b: {a=1}}, 2)",
    "async({__proto__: 1, __proto__: 2}, 3)",
    "async({b: {__proto__: 1, __proto__: 2}}, 3)",
    { code: "async({a=1}, 2)", options: { sourceType: "module" } },
    "x = async({a=1}, 2)",
    "async(1,,)",
    "async(1, ...)",
    "async(1, ...c,,)",
    "async(1,) => 1",
    "async(1, ...c) => 1",
    "async(1, ...{a=1})",
    "async function f() { (a = async(1, ...await b)) => {} }",
    "function* g() { (a = async(1, ...yield)) => {} }",
    // A rest parameter can't have an initializer
    "async(...[b] = c) => 1",
    "async(a, ...{b} = c) => 1",
    // `[1]` isn't a pattern
    "async(...[1] = c)",
    // An argument that starts with a literal is an expression, not a parameter
    "async({}.a = 1) => 1",
    "async(b, [].a += 1) => 1",
    "async({}?.a = 1)",
    "async({}.a() = 1)",
    { code: "async({}.a() ||= 1)", options: { webcompat: true } },
    { code: '"use strict"; async({}.a() = 1)', options: { webcompat: true } },
    { code: "yield({c=3} = {})", options: { impliedStrict: true } },
    { code: "yield({a})", options: { impliedStrict: true } },
    "foo(,)",
    //['(async(a, ...(b)))', Context.None],
    "foo(a,b,,)",
    'foo()["bar"',
    "foo().bar.",
    "foo()`bar",
    "foo(",
    "foo(...)",
  ]);

  pass("Expressions - Call (pass)", [
    "async({a=1}, b) => 1",
    "async({__proto__: 1, __proto__}, 2)",
    "async({__proto__: 1}, {__proto__: 2}, 3)",
    "(async((a), ...(b)))",
    "(async((a), ...(b) = xxx))",
    "(async((a), ...[b] = xxx))",
    { code: "async(1, ...c)", options: { ranges: true } },
    { code: "async(1, 2,)", options: { ranges: true } },
    "async(1,)",
    "async((b), ...c)",
    "async(1, ...c,)",
    "async(a, 1, ...b, ...c)",
    "async(1, async(2, ...c,), ...d,)",
    "async(1, ...a in b)",
    "x = async(1, ...c,)",
    '"use strict"; async(1, ...c,)',
    "async function f() { async(1, ...await b,) }",
    "function* g() { async(1, ...yield,) }",
    {
      code: "export default async(1, ...c,)",
      options: { sourceType: "module" },
    },
    // A spread argument can be an assignment to a pattern
    { code: "async(...[b] = c)", options: { ranges: true } },
    "async(...{b} = c)",
    "async(a, ...[b] = c)",
    "async(...[b] = c, d)",
    "async(...[a.b] = c,)",
    "x = async(...{b} = c)",
    // An argument can assign to a member of an array or object literal
    { code: "async({}.a = 1)", options: { ranges: true } },
    "async([].a = 1)",
    "async(b, {}[c] = 1)",
    "async({a}.b += 1, c)",
    "async([a].b ||= 1)",
    "x = async({}.a = [].b = 1)",
    { code: "async({}.a() = 1)", options: { webcompat: true } },
    // A binary or conditional argument starts at the argument, not at `async`
    { code: "async({}.a + 1)", options: { ranges: true } },
    { code: "async(b, [].a ? c : d)", options: { ranges: true } },
    {
      code: outdent`
        obj
          .foo
              ["bar"]
                  .baz()
                      .foo
                          ["bar"]()
                              .baz()()
      `,
      options: { ranges: true },
    },
    "async(x,) => x",
    "async(x,)",
    { code: "foo({c=3} = {})", options: { ranges: true } },
    { code: "async({c=3} = {})", options: { ranges: true } },
    '"foo", async',
    "foo(async,)",
    'foo("abc", async)',
    "foo(1, async,)",
    "foo(async,await,)",
    "foo(async.await[foo])",
    "foo(async.abc = await)",
    "foo(123, async,await,)",
    'foo("string", async / 1 -2, await,)',
    { code: "async({a})", options: { ranges: true } },
    { code: "foo(x=1,y=x,x+y)", options: { ranges: true } },
    { code: "foo(x,x=1);", options: { ranges: true } },
    { code: "foo()(1, 2, 3, ...{})", options: { ranges: true } },
    {
      code: "(function(obj) {}({a: 1, b: 2, ...{c: 3, d: 4}}));",
      options: { ranges: true },
    },
    { code: "a.b( c() ).d.e;", options: { ranges: true } },
    { code: "i(a, b, ...c);", options: { ranges: true } },
    {
      code: "(function(obj) {}({a: 1, b: 2, ...null}));",
      options: { ranges: true },
    },
    { code: 'a.replace(/ /g, "")', options: { ranges: true } },
    "async(a)=> {}",
    { code: "call(await[1])", options: { ranges: true } },
    { code: "foo(a)", options: { ranges: true } },
    { code: "foo(a)(b)", options: { ranges: true } },
    { code: "foo(a, b, c)", options: { ranges: true } },
    "foo(a)(b)",
    "async(a)(b)",
    { code: "async(a)(s)(y)(n)(c)", options: { ranges: true } },
    "async().a",
    "async()()",
    {
      code: "async(async(async(async(async(async())))))",
      options: { ranges: true },
    },
    { code: "a.b( o.bar )", options: { ranges: true } },
    { code: 'a.b( o["bar"] )', options: { ranges: true } },
    { code: "a.b( foo() )", options: { ranges: true } },
    { code: "a.b( c() ).d", options: { ranges: true } },
    "a.b( c() ).d.e",
    { code: "foo()(1, 2, 3)", options: { ranges: true } },
    "foo(x,y,)",
    "foo(200)",
    "foo(a)(b)",
    "foo(a)(b)(c)(d)(e)",
  ]);
});
