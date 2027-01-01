import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { Features } from "../../../src/features.ts";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Public fields", () => {
  fail("Public fields (fail)", [
    "class C { = 1 }",
    "class C { x; = 1 }",
    "class C { x = { arguments }; }",
    "class C { x = () => ({ arguments }); }",
    "class C { static { ({ arguments }); } }",
    "function f() { class C { x = () => arguments; } }",
    "function f() { class C { x = { arguments }; } }",
    "function f() { class C { static { arguments; } } }",
    "class C { static { a ? arguments : 1; } }",
    "class C { static { switch (a) { case arguments: } } }",
    "class C { static { arguments: arguments; } }",
    "class C { x = () => arguments\n y }",
    "class C { static { arguments\n x } }",
    "class C { x = argument\\u0073\n y }",
    "class C { async x }",
    "class C { async x; }",
    "class C { async x = 1 }",
    "class C { async x\n m() {} }",
    "class C { static async x }",
    "class C { async #x }",
    "class C { async [x] }",
    'class C { async "x" = 1 }',
    "class C { async 1 }",
    "class C { async get }",
    "(class { async x })",
    "class C { constructor\n [x]() {} }",
    "class C { constructor\n x() {} }",
    "class C { constructor\n *x() {} }",
    "class C { static constructor\n [x]() {} }",
    "class C { 'constructor'\n x }",
    "class C { static prototype\n x }",
    "class C { static prototype\n [x]() {} }",
    "class C { static 'prototype'\n x }",
    { code: 'class A { "x" = arguments; }', options: { webcompat: true } },
    { code: 'class A { "x" = super(); }', options: { webcompat: true } },
    { code: "class A { x = typeof super(); }", options: { webcompat: true } },
    { code: 'class A { static "x" = super(); }', options: { webcompat: true } },
    {
      code: 'class A { static "x" = arguments; }',
      options: { webcompat: true },
    },
    {
      code: "var C = class { x = () => arguments); }",
      options: { webcompat: true },
    },
    {
      code: "var C = class { x = () => eval); }",
      options: { webcompat: true },
    },
    {
      code: 'class A { static "x" = arguments; }',
      options: { webcompat: true },
    },
    {
      code: 'class C { #m = function() { return "bar"; }; Child = class extends C { access() { return super.#m; } method() { return super.#m(); } } }',
      options: { webcompat: true },
    },
    {
      code: 'class C { #m = function() { return "bar"; }; Child = class extends C { access = () => super.#m; method = () => super.#m(); } }',
      options: { webcompat: true },
    },
    "class A { a, b }",
    { code: "class A { a, b }" },
    "class A { a b }",
    { code: "class A { a b }" },
    { code: "class A { a b() {} }" },
    { code: "class A { a = 1, 2 }" },
    { code: "class A { a = 1, b = 2 }" },
    { code: "class C { x = await 1 }", options: { sourceType: "module" } },
    {
      code: "class C { static x = await 1 }",
      options: { sourceType: "module" },
    },
    { code: "class C { x = (await 1) }", options: { sourceType: "module" } },
    {
      code: "class C { x = () => await 1 }",
      options: { sourceType: "module" },
    },
    {
      code: "class C { x = class { y = await 1 } }",
      options: { sourceType: "module" },
    },
    {
      code: "async () => class { x = await 1 };",
      options: { sourceType: "module" },
    },
    {
      code: "(async () => class { x = await 1 })",
      options: { sourceType: "module" },
    },
  ]);

  for (const text of [
    "static a : 0",
    "static a =",
    "static constructor",
    "static prototype",
    "static *a = 0",
    "static *a",
    "static a = arguments[0]",
    "static c = [1] = [c]",
    "static a = 0\n *b(){}",
    "static a = 0\n ['b'](){}",
    "a : 0",
    "a =",
    "constructor",
    "*a = 0",
    "*a",
    "c = [1] = [c]",
    "a = 0\n *b(){}",
    "a = 0\n ['b'](){}",
    "static prototype",
    "static constructor",
    // 'field = 1 /* no ASI here */ method(){}',
    "#x = false ? {} : arguments;",
    "x = typeof arguments;",
    "x = function (a = class { static { arguments; } }) {};",
    "x = class { static { () => arguments; } };",
    "x = function(a = class { static { () => arguments; } }) {};",
    "static { function f(a = class { static { ({ arguments }); } }) {} }",
    "x = {} == arguments;",
    "x = false ? {} : arguments;",
    //   'st\\u0061tic m() {}',
    "{ something.#x }",
    "class C { x = () => arguments; }",
  ]) {
    it(`class C { ${text} }`, () => {
      t.throws(() => {
        parseSource(`class C { ${text} }`);
      });
    });
  }

  for (const text of [
    "a = 0;",
    "a = (1, 2)",
    "x = function (value, get = () => arguments[0]) { return get(); };",
    "static { function f(get = () => ({ arguments })) {} }",
    "static { () => arguments; }",
    "static { async () => arguments; }",
    "static { () => () => arguments; }",
    "static { () => ({ arguments }); }",
    "static { class D { static { () => arguments; } } }",
    "static { class D { [() => arguments] = 1; } }",
    "static { class D extends (() => arguments) {} }",
    "x = function() { class D { static { () => arguments; } } };",
    "a = 0; b;",
    "a = 0; b(){}",
    "a = 0; *b(){}",
    "a = 0; ['b'](){}",
    "a;",
    "a; b;",
    "a; b(){}",
    "a; *b(){}",
    "a; ['b'](){}",
    "['a'] = 0;",
    "['a'] = 0; b;",
    "['a'] = 0; b(){}",
    "['a'] = 0; *b(){}",
    "['a'] = 0; ['b'](){}",
    "['a'];",
    "['a']; b;",
    "['a']; b(){}",
    "['a']; *b(){}",
    "['a']; ['b'](){}",
    "0 = 0;",
    "0;",
    "'a' = 0;",
    "'a';",
    "c = [c] = c;",
    "a = 0;\n",
    "a = 0;\n b;",
    "a = 0\n b(){}",
    "a;\n;",
    "a;\n b;\n",
    "a;\n b(){}",
    "a;\n *b(){}",
    "a;\n ['b'](){}",
    "['a'] = 0;\n",
    "['a'] = 0;\n b;",
    "['a'] = 0;\n b(){}",
    "['a'];\n",
    "['a'];\n b;\n",
    "['a'];\n b(){}",
    "['a'];\n *b(){}",
    "['a'];\n ['b'](){}",
    "a;\n get;",
    "get;\n *a(){}",
    "a = function t() { arguments; }",
    "a = () => function() { arguments; }",
    "async;",
    "async = await;",
    "yield;",
    "yield = 0;",
    "yield;\n a;",
    "async;",
    "async = 0;",
    "async;\n a(){}",
    "async;\n a;",
    "await;",
    "await = 0;",
    "x = await;",
    "static x = await;",
    "await;\n a;",
    "\nx;\ny;\n\n",
    "static ['constructor'];",
    "constructor(props) {;([super.client] = props);}",
    "foo(props) { ;({ client: super.client } = props) }",
    "constructor(props) {;([super.client] = props);}",
    "constructor(props) {;({ x, ...super.client } = props)}",
    outdent`
      #client
      constructor(props) {;([this.#client] = props);}
    `,
    "constructor(props) {;({ x, ...super.x } = props)}", //
    outdent`
      #x
      constructor(props) {;([this.#x] = props);}
    `,
    outdent`
      #x
      constructor(props) {
        this.#x = 1;
        ;([this.x = this.#x, this.#x, this.y = this.#x] = props);
      }
    `,
    outdent`
      #x
      constructor(props) { ;([this.#x] = props); }
      getx() { return this.#x; }
    `,
    outdent`
      #x
      constructor(props) { let x;  ;([x, ...this.#x] = props); }
    `,
    outdent`
      #x
      constructor(props) {;([x, ...this.#x] = props); }
    `,
    outdent`
      #x
      constructor(props) {;({ x: this.#x } = props)}
    `,
    outdent`
      #x
      constructor(props) {;({ x: this.#x } = props)}
    `,
    outdent`
      #x
      constructor(props) {;([x, ...super.x] = props);}
    `,
    outdent`
      #x
      constructor(props) {;([super.x] = props);}
    `,
    outdent`
      #x
      constructor(props) { ;([this.#x] = props); }
      getx() { this.#x = 'foo'; ;({ x: this.x = this.#x, y: this.#x, z: this.z = this.#x } = props) }
    `,
  ]) {
    it(`class C { ${text} }`, () => {
      t.doesNotThrow(() => {
        parseSource(`class C { ${text} }`);
      });
    });
  }

  pass("Public fields (pass)", [
    "class C { x = y\n arguments }",
    "class C { x = y\n 'arguments' }",
    "class C { x = y\n arguments() {} }",
    "class C { static { x\n arguments: 1 } }",
    "class C { async\n x }",
    "class C { static async\n x = 1 }",
    "class C { static x\n prototype() {} }",
    "class C { static x\n 'prototype' }",
    "class C { x\n constructor() {} }",
    "class C { static { arguments: ; } }",
    "class C { static { arguments: for (;;) break arguments; } }",
    "class C { static { x: arguments: for (;;) continue arguments; } }",
    String.raw`class C { static { argument\u0073: ; } }`,
    "class C { x = () => { arguments: for (;;) continue arguments; }; }",
    { code: "class C { [await 1] = 1 }", options: { sourceType: "module" } },
    { code: "class C extends (await 1) {}", options: { sourceType: "module" } },
    {
      code: "class C { x = async () => await 1 }",
      options: { sourceType: "module" },
    },
    { code: "class C { x = 1 }; await 1;", options: { sourceType: "module" } },
    { code: "async function g() { return class { x = await }; }" },
    {
      code: "var C = class { static async #prototype() {} };",
      options: { ranges: true },
    },
    { code: "class Foo { x = 1; }", options: { ranges: true } },
    { code: "class A { set; }", options: { ranges: true } },
    { code: "class A { set = get; }" },
    {
      code: "const createClass = (k) => class { [k()] = 2 };",
      options: { ranges: true },
    },
    { code: "class A { a = 0; }" },
    {
      code: 'class A { ;;;;;;[x] = 42; [10] = "meep"; ["not initialized"];;;;;;; }',
      options: { ranges: true },
    },
    {
      code: "{ class X { static p = function() { return arguments[0]; } } }",
      options: { ranges: true },
    },
    { code: "class A { ['a'] = 0; b; }", options: { ranges: true } },
    {
      code: "class Some { render=( )=>{ return null; }}",
      options: { ranges: true },
    },
    {
      code: outdent`
        {
          class X {
            static p = function() { return arguments[0]; }
          }
        }

        {
          class X {
            static t = () => {
              function p() { return arguments[0]; };
              return p;
            }
          }

          let p = X.t();
        }
      `,
      options: { ranges: true },
    },
    {
      code: 'class X { static p = eval("(function() { return arguments[0]; })(1)"); }',
    },
    { code: "class Some { render=(a,b)=>{ return null; } }" },
    {
      code: "class A {  ;;;; ;;;;;;'a'; \"b\"; 'c' = 39;  \"d\" = 42;;;;;;;  ;;;; }",
      options: { ranges: true },
    },
    { code: "class A { foo; }", options: { ranges: true } },
    { code: "class A { a = b = c }", options: { ranges: true } },
    { code: "class A { a = b += c }", options: { ranges: true } },
    { code: "class C { static x }", options: { ranges: true, loc: true } },
  ]);

  const decorators = { features: Features.Decorators };

  fail("Public fields - `arguments` in a decorator (fail)", [
    { code: "class C { x = @arguments class {} }", options: decorators },
    { code: "class C { x = @arguments.a class {} }", options: decorators },
    { code: "class C { x = @arguments() class {} }", options: decorators },
    { code: "class C { x = () => @arguments class {} }", options: decorators },
    { code: "class C { x = class { @arguments y } }", options: decorators },
    {
      code: "class C { static { @arguments class A {} } }",
      options: decorators,
    },
  ]);

  it("allows `arguments` in a decorator inside an arrow in a static block", () => {
    t.doesNotThrow(() => {
      parseSource("class C { static { () => class D { @arguments y } } }", {
        features: Features.Decorators,
      });
    });
  });

  pass("Public fields - `arguments` in a decorator (pass)", [
    { code: "class C { @arguments x }", options: decorators },
    { code: "class C { x = @a.arguments class {} }", options: decorators },
    {
      code: "class C { x = function () { @arguments class A {} } }",
      options: decorators,
    },
  ]);
});
