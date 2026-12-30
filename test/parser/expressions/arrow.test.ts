import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Expressions - Arrow", () => {
  for (const text of [
    "(a\n=> a)(1)",
    "(a/*\n*/=> a)(1)",
    "((a)\n=> a)(1)",
    "((a)/*\n*/=> a)(1)",
    "((a, b)\n=> a + b)(1, 2)",
    "((a, b)/*\n*/=> a + b)(1, 2)",
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(text);
      });
    });
    it(text, () => {
      t.throws(() => {
        parseSource(text, { lexical: true });
      });
    });

    it(`async ${text}`, () => {
      t.throws(() => {
        parseSource(`async ${text}`);
      });
    });

    it(text, () => {
      t.throws(() => {
        parseSource(text, { webcompat: true });
      });
    });

    it(`"use strict"; ${text}`, () => {
      t.throws(() => {
        parseSource(`"use strict"; ${text}`);
      });
    });
  }

  for (const text of [
    "eval => {}",
    "arguments => {}",
    "(eval) => {}",
    "(arguments) => {}",
    "(yield) => {}",
    "(interface) => {}",
    "(eval, bar) => {}",
    "(bar, eval) => {}",
    "(bar, arguments) => {}",
    "(bar, yield) => {}",
    "(bar, interface) => {}",
    "(interface, eval) => {}",
    "(interface, arguments) => {}",
    "(eval, interface) => {}",
    "(arguments, interface) => {}",
  ]) {
    it(`${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`${text};`);
      });
    });

    it(`async ${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`async ${text};`);
      });
    });

    it(`async ${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`async ${text};`, { webcompat: true });
      });
    });

    it(`bar ? (${text}) : baz;`, () => {
      t.doesNotThrow(() => {
        parseSource(`bar ? (${text}) : baz;`);
      });
    });

    it(`bar ? baz : (${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`bar ? baz : (${text});`);
      });
    });
  }

  // Testing yield in arrow formal list
  for (const text of [
    "x=yield",
    "x, y=yield",
    "{x=yield}",
    "[x=yield]",
    "x=(yield)",
    "x, y=(yield)",
    "{x=(yield)}",
    "[x=(yield)]",
    "x=f(yield)",
    "x, y=f(yield)",
    "{x=f(yield)}",
    "[x=f(yield)]",
    "{x}=yield",
    "[x]=yield",
    "{x}=(yield)",
    "[x]=(yield)",
    "{x}=f(yield)",
    "[x]=f(yield)",
  ]) {
    it(`(function *g(z = ( ${text} ) => {}) { });`, () => {
      t.throws(() => {
        parseSource(`(function *g(z = ( ${text} ) => {}) { });`);
      });
    });

    it(`(function *g(async ( ${text} ) => {}) { });`, () => {
      t.throws(() => {
        parseSource(`(function *g(async ( ${text} ) => {}) { });`);
      });
    });

    it(`"use strict"; (function *g(z = ( ${text} ) => {}) { });`, () => {
      t.throws(() => {
        parseSource(`"use strict"; (function *g(z = ( ${text} ) => {}) { });`);
      });
    });

    it(`(function *g(z = ( ${text} ) => {}) { });`, () => {
      t.throws(() => {
        parseSource(`(function *g(z = ( ${text} ) => {}) { });`, {
          sourceType: "module",
        });
      });
    });
  }

  // Testing yield behind a nested function boundary in an enclosing arrow parameter list.
  // A yield in the parameter list of an arrow nested in a default value, or inside
  // a nested function body, is not part of the enclosing arrow's parameter list,
  // so the enclosing arrow must still parse.
  for (const text of [
    "x = b => (a = yield) => 1",
    "x = b => c => (a = yield) => 1",
    "x = [b => (a = yield) => 1]",
    "x = { p: b => (a = yield) => 1 }",
    "x = (b => (a = yield) => 1, 2)",
    "x = b => { (a = yield) => 1 }",
    "x = function () { return (a = yield) => 1 }",
  ]) {
    it(`(function *g() { ( ${text} ) => 2; });`, () => {
      t.doesNotThrow(() => {
        parseSource(`(function *g() { ( ${text} ) => 2; });`);
      });
    });

    it(`(function *g(a = ( ${text} ) => 1) { });`, () => {
      t.doesNotThrow(() => {
        parseSource(`(function *g(a = ( ${text} ) => 1) { });`);
      });
    });
  }

  // A yield directly in the enclosing parameter list, or in the parameter list of
  // an arrow nested directly inside a default value, stays an error.
  for (const text of [
    "x = yield",
    "x = [yield]",
    "x = (yield)",
    "x = [(a = yield) => 1]",
    "x = ((a = yield) => 1)",
    "x = [yield] && function () {}",
  ]) {
    it(`(function *g() { ( ${text} ) => 2; });`, () => {
      t.throws(() => {
        parseSource(`(function *g() { ( ${text} ) => 2; });`);
      });
    });
  }

  for (const text of [
    "=> 0",
    "=>",
    "() =>",
    "=> {}",
    ") => {}",
    ", => {}",
    "(,) => {}",
    "return => {}",
    "() => {'value': 42}",
    "if => {}",
    "(if) => {}",
    "(a, if) => {}",
    "a + b => {}",
    "(a + b) => {}",
    ")",
    ") => 0",
    "foo[()]",
    "(-a) => {}",
    "(-a, b) => {}",
    "(a, -b) => {}",
    "(a + b, c) => {}",
    "(a, b - c) => {}",
    '"a" => {}',
    '("a") => {}',
    '("a", b) => {}',
    '(a, "b") => {}',
    "-a => {}",
    "{} => {}",
    "a++ => {}",
    "(a++) => {}",
    "(a++, b) => {}",
    "(a, b++) => {}",
    "[] => {}",
    "(foo ? bar : baz) => {}",
    "()",
    "(()) => 0",
    "((x)) => 0",
    "((x, y)) => 0",
    "(x, (y)) => 0",
    "((x, y, z)) => 0",
    "(x, (y, z)) => 0",
    "((x, y), z) => 0",
    "32 => {}",
    "(32) => {}",
    "(a, 32) => {}",
    "if => {}",
    "[] => {}",
    "(foo ? bar : baz) => {}",
    "(a, foo ? bar : baz) => {}",
    "(foo ? bar : baz, a) => {}",
    "(a.b, c) => {}",
    "foo(x = x ==> x)",
    "foo(foo => x => x => {x} => x)",
    "foo({x} = 20 => x)",
    "foo([x] = 20 => x)",
    "foo([x = 25] = 20 => x)",
    "foo(([x = 25]) =>)",
    "foo(([x = 25]) => x =>)",
    "foo(([x = 25]) => x => x =>)",
    "foo(([x = 25]) => x => x => {)",
    "foo(x ==> x)",
    "foo(x = x ==> x)",
    "var x = {x} = 20 => x;",
    "var x = [x] = 20 => x;",
    "var x = [x = 25] = 20 => x;",
    "var x = ([x = 25]) =>;",
    "var x = ([x = 25]) => x =>;",
    "var x = ([x = 25]) => x => x =>;",
    "var x = ([x = 25]) => x => x => {;",
    "var f = cond ? x=>{x.foo } => : x=>x + x + x + x + x + x + x",
    "var f = cond ? x=>{x.foo :} : x=>x + x + x + x + x + x + x",
    "var f = cond ? x=>x.foo : : x=>x + x + x + x + x + x + x",
    "var f = cond ? x=>x.foo; : x=>x + x + x + x + x + x + x",
    "let x = (a)\n=>a;",
    "(...rest - a) => b",
    "(a, ...b - 10) => b",
    "()=>{}++",
    "()=>{}--",
    "(a.b, c) => {}",
    "(a['b'], c) => {}",
    "(c, a['b']) => {}",
    "(...a = b) => b",
    "({ ...[x] }) => {}",
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} `);
      });
    });
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} `, { webcompat: true });
      });
    });
    it(`x = ${text};`, () => {
      t.throws(() => {
        parseSource(`x = ${text};`);
      });
    });
    it(`bar,  ${text};`, () => {
      t.throws(() => {
        parseSource(`bar,  ${text};`);
      });
    });

    it(`bar,  ${text};`, () => {
      t.throws(() => {
        parseSource(`bar,  ${text};`, { webcompat: true });
      });
    });

    it(`bar,  ${text};`, () => {
      t.throws(() => {
        parseSource(`bar,  ${text};`, { sourceType: "module" });
      });
    });

    it(`bar ? (${text}) : baz;`, () => {
      t.throws(() => {
        parseSource(`bar ? (${text}) : baz;`);
      });
    });

    it(`bar ? baz : (${text});`, () => {
      t.throws(() => {
        parseSource(`bar ? baz : (${text});`);
      });
    });

    it(`${text}, bar;`, () => {
      t.throws(() => {
        parseSource(`${text}, bar;`);
      });
    });

    it(`bar[${text}];`, () => {
      t.throws(() => {
        parseSource(`bar[${text}];`);
      });
    });
  }

  for (const text of [
    "a, b => 0",
    "a, b, (c, d) => 0",
    "(a, b, (c, d) => 0)",
    "(a, b) => 0, (c, d) => 1",
    "(a, b => {}, a => a + 1)",
    "((a, b) => {}, (a => a + 1))",
    "foo ? bar : baz => {}",
    "({}) => {}",
    "(a, {}) => {}",
    "({}, a) => {}",
    "([]) => {}",
    "(a, []) => {}",
    "([], a) => {}",
    "(a = b) => {}",
    "(a = b, c) => {}",
    "(a, b = c) => {}",
    "({a}) => {}",
    "(x = 9) => {}",
    "(x, y = 9) => {}",
    "(x = 9, y) => {}",
    "(x, y = 9, z) => {}",
    "(x, y = 9, z = 8) => {}",
    "(...a) => {}",
    "(x, ...a) => {}",
    "(x = 9, ...a) => {}",
    "(x, y = 9, ...a) => {}",
    "(x, y = 9, {b}, z = 8, ...a) => {}",
    "({a} = {}) => {}",
    "([x] = []) => {}",
    "({a = 42}) => {}",
    "([x = 0]) => {}",
    "(a, (a, (b, c) => 0))",
    "() => {}",
    "() => { return 42 }",
    "x => { return x; }",
    "(x) => { return x; }",
    "(x, y) => { return x + y; }",
    "(x, y, z) => { return x + y + z; }",
    "(x, y) => { x.a = y; }",
    "() => 42",
    "x => x",
    "x => x * x",
    "(x) => x",
    "(x) => x * x",
    "(x, y) => x + y",
    "(x, y, z) => x, y, z",
    "(x, y) => x.a = y",
    "() => ({'value': 42})",
    "x => y => x + y",
    "(x, y) => (u, v) => x*u + y*v",
    "(x, y) => z => z * (x + y)",
    "x => (y, z) => z * (x + y)",
    "([a]) => [0]",
    "([a,b])=>0",
    "({})=>0",
    "foo = (eval) => eval",
    "af = eval => eval",
    "af = arguments => arguments",
    "(x) => { return x }",
    "af = (...x) => { return x.length; }",
    "(() => 1)(), 1",
    "(a => a + 1)(1), 2",
    "(() => { return 3; })(), 3",
    "(a => { return a + 3; })(1), 4",
    "() => f1({x: 1})",
    "() => f10({x: 6}, 2)",
    "((a, b) => a + b)(1, 4), 5",
    "foo(({x}, [y], z) => x)",
    "foo(({x = 30}, [y], z) => x)",
    "foo(([x] = 20, y) => x)",
    "foo(foo => x => (x = 20) => (x = 20) => x)",
    "foo(foo => x => x => x => {x})",
    "((a, b) => { return a + b; })(1, 5), 6",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text);
      });
    });

    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { webcompat: true });
      });
    });

    it(`v = ${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`v = ${text};`);
      });
    });

    it(`bar,  ${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`bar,  ${text};`);
      });
    });

    it(`bar ? (${text}) : baz;`, () => {
      t.doesNotThrow(() => {
        parseSource(`bar ? (${text}) : baz;`);
      });
    });

    it(`bar ? baz : (${text});`, () => {
      t.doesNotThrow(() => {
        parseSource(`bar ? baz : (${text});`);
      });
    });

    it(`${text}, bar;`, () => {
      t.doesNotThrow(() => {
        parseSource(`${text}, bar;`);
      });
    });
  }

  for (const text of [
    "?c:d=>{}",
    "=c=>{}",
    "()",
    "(c)",
    "[1]",
    "[c]",
    ".c",
    "-c",
    "+c",
    "c++",
    "`c`",
    "`${c}`",
    "`template-head${c}`",
    "`${c}template-tail`",
    "`template-head${c}template-tail`",
    "`${c}template-tail`",
  ]) {
    it(`()${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`()${text} =>{}`);
      });
    });

    it(`async ()${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`async ()${text} =>{}`);
      });
    });

    it(`()${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`()${text} =>{}`, { webcompat: true });
      });
    });
    it(`()${text} =>{}:`, () => {
      t.throws(() => {
        parseSource(`()${text} =>{};`);
      });
    });

    it(`var x = ()${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`var x = ()${text} =>{}`);
      });
    });

    it(`"use strict"; var x = ()${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`"use strict"; var x = ()${text} =>{}`);
      });
    });

    it(`(...a)${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`(...a)${text} =>{}`);
      });
    });

    it(`var x = (...a)${text};`, () => {
      t.throws(() => {
        parseSource(`var x = (...a)${text} =>{}`);
      });
    });

    it(`(a,b)${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`(a,b)${text} =>{}`);
      });
    });

    it(`var x = (a,b)${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`var x = (a,b)${text} =>{}`);
      });
    });

    it(`async (a,b)${text} =>{}`, () => {
      t.throws(() => {
        parseSource(`async (a,b)${text} =>{}`);
      });
    });

    it(`(a,...b)${text};`, () => {
      t.throws(() => {
        parseSource(`(a,...b)${text} =>{}`);
      });
    });

    it(`var x = (a,...b)${text};`, () => {
      t.throws(() => {
        parseSource(`var x = (a,...b)${text} =>{}`);
      });
    });
  }

  for (const text of ["()=>{}\n++x", "()=>{}\n--x"]) {
    for (const code of [`x = ${text};`, `bar, ${text};`, `${text}, bar;`]) {
      it(code, () => {
        t.doesNotThrow(() => {
          parseSource(code);
        });
      });
    }

    for (const code of [
      `bar ? (${text}) : baz;`,
      `bar ? baz : (${text});`,
      `bar[${text}];`,
    ]) {
      it(code, () => {
        t.throws(() => {
          parseSource(code);
        });
      });
    }
  }

  fail("Expressions - Array (fail)", [
    // Reported as a strict mode reserved word, not as a non-simple parameter list left from the earlier arrow
    '(a = 1) => 1; static => { "use strict" }',
    '(a = 1) => 1; implements => { "use strict" }',
    '(a = 1) => 1; yield => { "use strict" }',
    // The parameter list around the arrow is still non-simple
    '(a = as => 1) => { "use strict" }',
    'function f(a = as => 1) { "use strict" }',
    "-static => 1",
    "!yield => 1",
    "typeof package => 1",
    "-await => 1",
    "async function f() { await implements => 1 }",
    "x => {}?.a",
    "(x) => {}?.[0]",
    "async (x) => {}?.()",
    "x => {}`a${1}`",
    "(x) => {}`a${b}c`",
    // The token after a concise arrow can not continue it without a group.
    "x = a => b++\n.c",
    "x = a => b++\n?.c",
    "x = a => b++(c)",
    "x = a => b++[c]",
    "x = a => b++.c",
    "x = a => b++?.c",
    "x = a => b++`t`",
    "f(a => b++\n(c))",
    "x = [a => b++\n(c)]",
    "x = (a => b++\n(c))",
    "x = {k: a => b++\n(c)}",
    "function f(){ return a => b++(c) }",
    // An unparenthesized block body arrow can not be extended on the same line.
    // A token that can not start a new statement is an error after a line break too.
    "x = () => {} + 1",
    "x = a => {}\n* b",
    "x = () => {}\n** 2",
    "x = () => {}\n&& b",
    "x = () => {}\nin b",
    { code: '"use strict"; let => {}', options: { lexical: true } },
    { code: "let => {}", options: { sourceType: "module" } },
    "function *a() { yield => foo }",
    "yield x => zoo",
    "foo bar => zoo",
    "([{x: y.z}]) => b",
    "([{x: y.z}] = a) => b",
    "([{x: y.z}] = a) => b",
    "([{x: y.z} = a]) => b",
    "async(foo = super()) => {}",
    'async (x = 1) => {"use strict"}',
    "async(foo) => { super() };",
    "async(foo) => { super.prop };",
    String.raw`\u0061sync () => {}`,
    "(async (...a,) => {}",
    String.raw`x = (y = "foo\003bar") => { "use strict"; }`,
    {
      code: String.raw`x = (y = "foo\003bar") => { }`,
      options: { impliedStrict: true },
    },
    { code: "function foo(package) { }", options: { impliedStrict: true } },
    "()?c:d=>{}=>{}",
    "()=c=>{}=>{};",
    "x = ()+c=>{}",
    "x = ()c++=>{};",
    "() => { let [x] }",
    "() => { let [] }",
    "a = b\n=> c",
    "a = b\n=>\nc",
    "a\n= b\n=> c",
    {
      code: String.raw`(p\u0061ckage) => { }`,
      options: { impliedStrict: true },
    },
    {
      code: String.raw`(p\u0061ckage, a) => { }`,
      options: { impliedStrict: true },
    },
    {
      code: String.raw`(a, p\u0061ckage) => { }`,
      options: { impliedStrict: true },
    },
    String.raw`(p\u0061ckage) => { "use strict"; }`,
    String.raw`(p\u0061ckage, a) => { "use strict"; }`,
    String.raw`(a, p\u0061ckage) => { "use strict"; }`,
    String.raw`(p\x61ckage) => { }`,
    String.raw`(p\x61ckage) => { "use strict"; }`,
    String.raw`(p\141ckage) => { "use strict"; }`,
    'package => { "use strict"; }',
    'let => { "use strict"; }',
    'function f(eval, a = (static) => { "use strict"; }) {}',
    'function f(static) {}\nlet => { "use strict"; }',
    { code: String.raw`p\u0061ckage => { }`, options: { impliedStrict: true } },
    String.raw`p\u0061ckage => { "use strict"; }`,
    String.raw`p\141ckage => { }`,
    String.raw`p\141ckage => { "use strict"; }`,
    "()=>{}+a",
    "()=>{}++",
    "()=>{}--",
    "(()=>{}\n++x)",
    "bar[()=>{}\n--x];",
    "a?c:d=>{}=>{};",
    "(...a)`template-head${c}`=>{}",
    "(...a)?c:d=>{}=>{};",
    { code: "interface => {}", options: { sourceType: "module" } },
    "x = (...a)?c:d=>{}=>{}",
    "x = (...a)[1]=>{};",
    "(a,...b)`template-head${c}`=>{}",
    "(a,...b)`${c}template-tail`=>{};",
    "x = (a,...b)`${c}template-tail`=>{}",
    "x = (a,...b)[c]=>{};",
    "()`template-head${c}template-tail`=>{}",
    "()?c:d=>{}=>{};",
    "x = ()[1]=>{}",
    "x = ()[c]=>{};",
    "x = (a,b)+c=>{};",
    "x = a`template-head${c}template-tail`=>{}",
    "x = ac++=>{};",
    "(a)`${c}template-tail`=>{}",
    "(a)`template-head${c}template-tail`=>{};",
    "x = (a)?c:d=>{}=>{}",
    "x = (a)`${c}template-tail`=>{};",
    "a`${c}template-tail`=>{}",
    "a`template-head${c}template-tail`=>{};",
    "({x: {x: y}.length})  => {}",
    "({x: x + y})  => {}",
    "({x: void x})  => {}",
    "({x: this})  => {}",
    "({x: function(){}})  => {}",
    "({x: async ()=>x})  => {}",
    { code: "({x: this})  => {}", options: { webcompat: true } },
    { code: "({x: function(){}})  => {}", options: { webcompat: true } },
    { code: "({x: async ()=>x})  => {}", options: { webcompat: true } },
    "0 || () => 0",
    "0 || x => 0",
    "0 || (x) => 0",
    "0 || (x,y) => 0",
    "!()=>{}",
    "(x, y)[7] => {}",
    "eval => { 'use strict'; return eval + 1; }",
    "arguments => { 'use strict'; return arguments + 2; }",
    "(e, arguments) => { 'use strict'; return e + arguments; }",
    "x \n => d;",
    "(x) \n => d;",
    "var a = () \n => d;",
    "var a = (x) \n => { return d };",
    "var a = {}; a\n.x => d;",
    "var a = {}; a.x \n => d;",
    "x = a`c`=>{}",
    "([(a)]) => {};",
    "([(a) = 1]) => {};",
    "({a: (b) = 1}) => {};",
    "async ([(a) = 1]) => {};",
    "([`t`[0]]) => {};",
    '(x, {"a": this.y = 1}) => {};',
    "(x, /x/g) => x",
    "(x, /x/g) => x",
    "(a=/i/) = /i/",
    "(x => y) = {}",
    "(x => y) = {}",
    "(async x => y) = {}",
    "((x, z) => y) = {}",
    "(async (x, z) => y) = {}",
    'async("foo".bar) => x',
    "function x(){([(a)]) => {} }",
    "(a)[1]=>{}",
    "(a)[c]=>{};",
    "x = (a)`c`=>{}",
    "x = (a)-c=>{};",
    "(...a)`c`=>{}",
    "(...a)-c=>{};",
    "x = (...a)+c=>{}",
    "x = (...a)-c=>{};",
    "(a,b)+c=>{}",
    'x = (a,b)", "=>{}',
    "(a()=0)=>0",
    "x = (a,b)-c=>{};",
    "(a,...b)+c=>{}",
    "(a,...b)+c=>{}",
    "(a=1 => 42)",
    "([a, b] => 42)",
    "({a, b} => 42)",
    "([a, b] = [] => 42)",
    "({a, b} = {} => 42)",
    "(...a => 42)",
    "32 => {}",
    "(32) => {}",
    "(a, 32) => {}",
    "if => {}",
    "(if) => {}",
    "(a, if) => {}",
    "a + b => {}",
    "(a + b) => {}",
    "(a + b, c) => {}",
    "(a, b - c) => {}",
    '"a" => {}',
    '("a") => {}',
    '("a", b) => {}',
    '(a, "b") => {}',
    "-a => {}",
    "(-a) => {}",
    "(-a, b) => {}",
    "(a, -b) => {}",
    "{} => {}",
    "a++ => {}",
    "(a++) => {}",
    "(a++, b) => {}",
    "(a, b++) => {}",
    "[] => {}",
    "({...[a, b]}) => x",
    "({...{a, b}}) => x",
    "(foo ? bar : baz) => {}",
    "(a, foo ? bar : baz) => {}",
    "(foo ? bar : baz, a) => {}",
    "(a.b, c) => {}",
    "(c, a.b) => {}",
    "(a['b'], c) => {}",
    "(c, a['b']) => {}",
    "(...a = b) => b",
    "() => {'value': 42}",
    { code: "enum => 1;", options: { impliedStrict: true } },
    { code: "var af = enum => 1;", options: { impliedStrict: true } },
    { code: "var af = package => 1;", options: { impliedStrict: true } },
    { code: "var af = arguments => 1;", options: { impliedStrict: true } },
    { code: "var af = eval => 1;", options: { impliedStrict: true } },
    "var af = ...x => x;",
    { code: "var af = yield => 1;", options: { impliedStrict: true } },
    { code: "var af = let => 1;", options: { impliedStrict: true } },
    { code: "var af = async let => 1;", options: { impliedStrict: true } },
    { code: "f(let => 1);", options: { sourceType: "module" } },
    { code: "a => let => b;", options: { sourceType: "module" } },
    '"use strict"; x = let => 1;',
    { code: "x => await x;", options: { sourceType: "module" } },
    { code: "f(b => await + x);", options: { sourceType: "module" } },
    { code: "`${b => await b}`;", options: { sourceType: "module" } },
    { code: "var af = (yield) => 1;", options: { impliedStrict: true } },
    outdent`
      var af = x
      => {};
    `,
    'var f = (a = 0) => { "use strict"; };',
    ")",
    ") => 0",
    "=> 0",
    "=>",
    "=> {}",
    "([x.y]=z) => z",
    ") => {}",
    "(()) => 0",
    "((x)) => 0",
    "((x, y)) => 0",
    "(x, (y)) => 0",
    "((x, y, z)) => 0",
    "([...x.y]) => z",
    "([...(x), y] = z) => 0",
    "((x, y, z)) => 0",
    "((x, y, z)) => 0",
    "((x, y, z)) => 0",
    "([...x.y] = z) => z",
    "(x, (y, z)) => 0",
    "((x, y), z) => 0",
    "(a => a) +",
    'eval => { "use strict"; 0 }',
    'arguments => { "use strict"; 0 }',
    "a => (b => (a + b)",
    "([[[[[[[[[[[[[[[[[[[[{a:b[0]}]]]]]]]]]]]]]]]]]]]])=>0;",
    "bar ? (=> 0) : baz;",
    "() => {} 1",
    "() => {} a",
    "(...a, ...b) => {}",
    "(...a, ...b) => {}",
    "(a, ...b,) => {}",
    "(...x,) => x",
    "(async (...a, b) => {})",
    "(async (...a, ...b) => {})",
    "() => {} a()",
    "() => {} 1",
    "((x, y)) => 0",
    "(b = (a,)) => {}",
    "32 => {}",
    "(32) => {}",
    "if => {}",
    "a++ => {}",
    "(a, b++) => {}",
    "(a, foo ? bar : baz) => {}",
    "(a.b, c) => {}",
    "(a['b'], c) => {}",
    "(a, (b)) => 42;",
    "({get a(){}}) => 0;",
    "([a,...b,])=>0;",
    "({a:b[0]})=>0",
    "({}=>0)",
    "({a:b[0]})=>0",
    "({}=>0)",
    "(a['b'], c) => {}",
    "(...a = b) => b",
    "(-a) => {}",
    "(...rest - a) => b",
    "(a, ...b - 10) => b",
    "((x, y), z) => 0",
    "(a\n=> a)(1)",
    "(a/*\n*/=> a)(1)",
    "((a)\n=> a)(1)",
    "((a)/*\n*/=> a)(1)",
    "((a, b)\n=> a + b)(1, 2)",
    "((a, b)/*\n*/=> a + b)(1, 2)",
    "[]=>0",
    "() ? 0",
    "(a)\n=> 0",
    "1 + ()",
    "(a,...a)/*\u2028*/ => 0",
    "(a,...a)\n",
    "() <= 0",
    "(a,...a)/*\u202a*/",
    "(a,...a)/*\n*/ => 0",
    "left = (aSize.width/2) - ()",
    "(10) => 0;",
    '"use strict"; (a) => 00;',
    '("a", b) => {}',
    '(a, "b") => {}',
    "-a => {}",
    "(-a) => {}",
    "(-a, b) => {}",
    "(a, -b) => {}",
    "{} => {}",
    "a++ => {}",
    "(a++) => {}",
    "(a++, b) => {}",
    "(a, b++) => {}",
    "[] => {}",
    "(foo ? bar : baz) => {}",
    "(a, foo ? bar : baz) => {}",
    "(foo ? bar : baz, a) => {}",
    "(a.b, c) => {}",
    "(a['b'], c) => {}",
    "(c, a['b']) => {}",
    "(...a = b) => b",
    "(...rest - a) => b",
    "(a, ...b - 10) => b",
    "let x = {y=z} => d",
    "let x = {y=z}",
    "(..a, ...b) => c",
    "([0])=>0;",
    "({0})=>0;",
    "({a:b[0]}) => x",
    "f = ([...[x], y] = [1, 2, 3]) => {};",
    "f = ([...[ x ] = []] = []) => {};",
    "f = ([...{ x }, y]) => {};",
    "f = ([...{ x }, y]) => {};",
    "1 + ()",
    "((x)) => a",
    "(function *g(z = ( [x=(yield)]) => {}) { });",
    "(function *g(z = ( x=yield) => {}) { });",
    "(x, (y, z)) => a",
    "((x, y), z) =>  a",
    "f = ([...{ x } = []]) => {};",
    "(function *g([x = class extends (a ? null : yield) { }] = [null]) { });",
    "(function *g(x = class { [y = (yield, 1)]() { } }) { });",
    "(function *g(x = class extends (yield) { }) { });",
    "()=c=>{}=>{}",
    "()[1]=>{}",
    "()c++=>{}",
    "()-c=>{}",
    "(a,b)(c)=>{}",
    "(a,...b)[c]=>{}",
    "=> 0",
    "() =>",
    "=> {}",
    ", => {}",
    '() => {"value": 42}',
    "(()) => 0",
    "((x, y)) => 0",
    "(x, (y)) => 0",
    "(localVar |= defaultValue) => {}",
    "([{x: y.z}]) => b",
    "([{x: y.z}] = a) => b",
    "([{x: y.z} = a]) => b",
    "({x: y.z} = a) => b",
    "([{x: y.z}]) => b",
    "([{x: y.z}] = a) => b",
    '([{"foo": y.z} = a]) => b',
    '({"foo": y.z} = a) => b',
    '([{"foo": y.z}]) => b',
    '([{"foo": y.z}] = a) => b',
    "([{1: y.z} = a]) => b",
    "({333: y.z} = a) => b",
    { code: "(async()) => 1", options: { webcompat: true } },
    { code: "(a, async(b)) => 1", options: { webcompat: true } },
    { code: "(async() = 1) => 1", options: { webcompat: true } },
  ]);

  for (const text of [
    'function foo() { }; foo(() => "abc"); foo(() => "abc", 123);',
    "({})[x => x]",
    "() => () => 0",
    "() => x => (a, b, c) => 0",
    "y => () => (a) => 0",
    "function * foo() { yield ()=>{}; }",
    'function foo() { }; foo((x, y) => "abc"); foo(b => "abc", 123);',
    "(a, b) => { return a * b; }",
    "a = () => {return (3, 4);};",
    outdent`
      "use strict";
      ((one, two) => {});
    `,
    "([])=>0;",
    "(function (x) { return x => x; })(20)(10)",
    "(function () { return x => x; })()(10)",
    " (function () {  return x => x; })()(10)",
    "() => true ? 1 : (() => false ? 1 : (0))",
    "l = async() => true ? 1 : (() => false ? 1 : (0))",
    "([,,])=>0",
    "([a,...b])=>0;",
    "([a,b])=>0;",
    "([a]) => [0];",
    "({a,b=b,a:c,[a]:[d]})=>0;",
    outdent`
      (() => {}) || true;
      (() => {}) ? a : b;
    `,
    "(() => {}) + 2",
    "new (() => {});",
    "bar ? ( (x) => x ) : baz;",
    "bar ? ( (x, y) => (u, v) => x*u + y*v ) : baz;",
    "bar ? ( (a, b) => 0, (c, d) => 1 ) : baz;",
    "bar ? ( (a, (a, (b, c) => 0)) ) : baz;",
    "bar ? ( foo ? bar : baz => {} ) : baz;",
    "bar ? ( (a, {}) => {} ) : baz;",
    "bar ? ( (x, y = 9) => {} ) : baz;",
    "bar ? ( (...a) => {} ) : baz;",
    "bar ? ( ([x] = []) => {} ) : baz;",
    "bar ? ( (x = 9, ...a) => {} ) : baz;",
    "(x, y = 9, {b}, z = 8, ...a) => {}",
    "(x = 9) => {}",
    "([x = 0]) => {}",
    "(a, (a, (b, c) => 0))",
    "a => 0",
    "() => () => 0",
    "() => 0, 1",
    "() => 0 + 1",
    "(a,b) => 0 + 1",
    "(a,b,...c) => 0 + 1",
    "() => (a) = 0",
    "a => b => c => 0",
    '(e) => "test"',
    "(a, ...[]) => 1",
    "(x)=>{'use strict';}",
    "(() => 5)() === 5;",
    "a, b => 0",
    "a, b, (c, d) => 0",
    "(a, b, (c, d) => 0)",
    "(a, b) => 0, (c, d) => 1",
    "(a, b => {}, a => a + 1)",
    "((a, b) => {}, (a => a + 1))",
    "(x, y = 9, ...a) => {}",
    "(x, y = 9, {b}, z = 8, ...a) => {}",
    "({a} = {}) => {}",
    "([x] = []) => {}",
    "({a = 42}) => {}",
    "([x = 0]) => {}",
    "(a, (a, (b, c) => 0))",
    "() => a + b - yield / 1",
    "f = (function() { return z => arguments[0]; }(5));",
    "({y}) => x;",
    "([x = 10]) => x",
    "({x = 10, y: { z = 10 }}) => [x, z]",
    "({x = 10}) => x",
    "([y]) => x;",
    "1 ? 0 : a => {}, 17, 42;",
    "17, 42, 1 ? 0 : a => {};",
    "({ ...0 ? 1 : a => {} })",
    "function f1(x = 0 ? 1 : a => {}) { return x; }",
    "(x=1) => x * x;",
    "(eval = 10) => 42;",
    "(a, {}) => {}",
    "({}, a) => {}",
    "([]) => {}",
    "(a, []) => {}",
    "([], a) => {}",
    "(a = b) => {}",
    "(a = b, c) => {}",
    "(a, b = c) => {}",
    "({a}) => {}",
    "(x = 9) => {}",
    "(a, b=(c)=>{}) => {}",
    "(async function foo(a) { await a });",
    "(a,b) =>{}",
    "x = (a,b) =>{}",
    "(a,...b) =>{}",
    "x = (a,...b) =>{}",
    "foo((x, y) => {});",
    "e => { 42; };",
    "e => ({ property: 42 });",
    "(a, b) => { 42; };",
    "(x) => ((y, z) => (x, y, z));",
    "(a) => 00;",
    'e => "test";',
    'e => t => "test";',
    "a =>{}",
    "(...a) =>{}",
    "x = a =>{}",
    "(a,b) => [a]",
    "() => { value: b}",
    "(x, y) => { x.a = y; }",
    "(x, y) => x.a = y",
    "x => (y, z) => z * (x + y)",
    "(a = b, c) => {}",
    "x => x * x",
    "(x) => x",
    "(x) => x * x",
    "(x, y) => x + y",
    "(x, y, z) => x, y, z",
    "(x, y) => x.a = y",
    "() => ({'value': 42})",
    "x => y => x + y",
    "(x, y) => (u, v) => x*u + y*v",
    "(x, y) => z => z * (x + y)",
    "x => (y, z) => z * (x + y)",
    "(x, ...a) => {}",
    "({a} = {}) => {}",
    "({a} = {}) => {}",
    "(interface, eval) => {}",
    "yield => {}",
    "arguments => {}",
    "(...[]) => 0",
    "(()=>0)",
    "((a)=>0)",
    "() => 0",
    "(...a) => 0",
    "([a]) => 0",
    "eval => {}",
    "arguments => {}",
    "yield => {}",
    "([a,[b],...c])=>0",
    "foo(([a,b]) => 42)",
    "foo((a=1) => 42)",
    "(...a) => 42",
    "([a, b], ...c) => 42",
    "({a, b}, ...c) => 42",
    "({a, b}) => (([a, b]) => 42)",
    "foo(([a, b]) => 42);",
    "(a, b, ...c) => 42",
    "interface => {}",
    "(eval) => {}",
    "(arguments) => {}",
    "(yield) => {}",
    "(interface) => {}",
    "(eval, bar) => {}",
    "(bar, eval) => {}",
    "(bar, arguments) => {}",
    "(bar, yield) => {}",
    "(bar, interface) => {}",
    "_ => {}\n/foo/",
    "_ => {}\n/foo/g",
    "f(new /z/())",
    "f(new /z/.foo)",
    "(arguments, interface) => {}",
    "(() => null)();",
    "(() => {})()",
    "() => { [a, b] = [1, 2] }",
    "() => [a, b] = [1, 2]",
    "(...args) => console.log( args );",
    "double = (x) => x * 2",
    "Y = F => (x=>F(y=>(x(x))(y)))(x=>F(y=>(x(x))(y)))",
    "factorial = x =>  x < 1 ? 1 : x * factorial(x-1)",
    "a => (a + 1)",
    "sum = ( ...nums ) => nums.reduce( ( t, n ) => t + n, 0 );",
    outdent`
      'use strict';
      setTimeout( () => console.log( this ) );
        function foo () {
        'use strict';
        setTimeout( () => console.log( this ) );
      }
    `,
    "new (() => {});",
    "bar ? ( (x) => x ) : baz;",
    "(x = 9) => {}",
    "([x = 0]) => {}",
    "(a, (a, (b, c) => 0))",
    "a => 0",
    "() => () => 0",
    "() => 0, 1",
    "() => 0 + 1",
    "(a,b) => 0 + 1",
    "(a,b,...c) => 0 + 1",
    "() => (a) = 0",
    "a => b => c => 0",
    '(e) => "test"',
    "(a, ...[]) => 1",
    "(a, ...[{b = (c) - 2}]) => 1",
    "(x, ...[y = b = c = d]) => 1",
    "(x, ...[y = b = c = d => 1]) => 1",
    "(x, ...[]) => (y, ...[]) => 1",
    "(x)=>{'use strict';}",
    "(() => 5)() === 5;",
    "(() => 5)() === 5 ? a : b;",
    "(() => 5)() === 5 ? a : b => a + b - yield / 1;",
    "() => a + b - yield / 1",
    '(() => { try { Function("0 || () => 2")(); } catch(e) { return true; } })();',
    "var f = (function() { return z => arguments[0]; }(5));",
    "yield => { }",
    "interface => { }",
    "({y}) => x;",
    "([x = 10]) => x",
    "([x = 10]) => x = ([x = 10]) => x",
    "({x = 10, y: { z = 10 }}) => [x, z]",
    "({x = 10}) => x",
    "([y]) => x;",
    "([y]) => ([y]) => x;",
    "(x=1) => x * x;",
    "(x=1) => x * (x = y);",
    "(eval = 10) => 42;",
    "(a, b=(c)=>{}) => {}",
    "var double = (x) => x * 2",
    "let Y = F => (x=>F(y=>(x(x))(y)))(x=>F(y=>(x(x))(y)))",
    outdent`
      'use strict';
        setTimeout( () => console.log( this ) );
        function foo () {
        'use strict';
        setTimeout( () => console.log( this ) );
      }
    `,
    "var x = a =>{}",
    "async foo => bar",
    "(async foo => bar)",
    "() => {}",
    "() => {(async foo => bar)}",
    "a => {}",
    "a => {a => {a => {a => {a => {a => {}}}}}}",
    "async () => {}",
    "async () => {async () => {async () => {async () => {async () => {}}}}}",
    "async => {}",
    "({ async foo(a, c, b){} });",
    outdent`
      async => {}
      async => {}
    `,
    "() => () => () => {}",
    "() => () => ({a = b} = c) => b * c",
    "() => () => () => { async(a-vb) }",
    outdent`
      () => {}
      async()
      async => {}
      async => {}
      a => {}
      a => {}
    `,
    "() => {}",
    outdent`
      () => {}
      async()
      async => {}
      async => {}
      a => {}
      a => {}
    `,
    "() => {}",
    outdent`
      () => {}
      async()
      async => {}
      async => {}
      a => {}
      a => {}
    `,
    "() => {}",
    outdent`
      () => {}
      async()
      async => {}
      async => {}
      a => {}
      a => {}
    `,
    "(async => async)",
    outdent`
      () => {}
      a()
      async()
    `,
    "(z = [...x.y]) => z",
    "a => a => a => async a => a",
    "a => a => a => a => a => a => a => a => a => a => a => a => a => a => a => async a => a",
    "var f = (function() { return z => arguments[0]; }(5));",
    "async(...{x}) => x",
    "async(...[x]) => x",
    "(...{x}) => x",
  ]) {
    it(`${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`${text};`);
      });
    });
    it(`${text};`, () => {
      t.doesNotThrow(() => {
        parseSource(`${text};`, { webcompat: true });
      });
    });

    it(`function x(){${text} }`, () => {
      t.doesNotThrow(() => {
        parseSource(`function x(){${text} }`);
      });
    });
  }

  for (const text of [
    'yield => { "use strict"; 0 }',
    'yield => { "lorem"; "use strict"; }',
    "interface => { 'use strict' }",
  ]) {
    it(`${text};`, () => {
      t.throws(() => {
        parseSource(`${text};`);
      });
    });
    it(`${text};`, () => {
      t.throws(() => {
        parseSource(`${text};`, { webcompat: true });
      });
    });

    it(`function x(){${text} }`, () => {
      t.throws(() => {
        parseSource(`function x(){${text} }`);
      });
    });
  }
  pass("Expressions - Arrow (pass)", [
    { code: "async let => {}", options: { lexical: true } },
    { code: "let => {}", options: { lexical: true } },
    'async (eval, a = function() { "use strict"; }) => a',
    '({ m(arguments, a = async b => { "use strict"; }) {} })',
    'let => () => { "use strict"; }',
    // The flag from an earlier arrow with non-simple parameters isn't kept
    '(a = 1) => 1; await => { "use strict" }',
    '(a = b) => 1\nas => { "use strict" }',
    'function f() { (...a) => 1; await => { "use strict" } }',

    "f = ([[,] = g()]) => {}",

    { code: "() => { let x }", options: { webcompat: true } },
    { code: "let => a + b", options: { webcompat: true } },
    { code: "async let => {}, let => {}", options: { webcompat: true } },
    { code: "let => {}, let => {}", options: { webcompat: true } },
    { code: "let => {}", options: { webcompat: true } },
    { code: "f = ([[,] = g()]) => {}", options: { webcompat: true } },
    "([[[[[[[[[[[[[[[[[[[[{a=b}]]]]]]]]]]]]]]]]]]]])=>0;",

    { code: "a => a + x", options: { ranges: true } },
    { code: "a => a / x", options: { ranges: true } },
    { code: "a => x.foo", options: { ranges: true } },
    { code: "(() => {}) << x", options: { ranges: true } },
    { code: "a => x[foo]", options: { ranges: true } },
    { code: "a => x()", options: { ranges: true } },
    "() => {}\n+function(){}",
    // A concise arrow ends before the next statement through ASI.
    "x = a => b++\n(c)",
    "x = a => b--\n(c)",
    "x = a => b++\n(c) => d",
    "x = a => b++\n[c]",
    "x = a => b--\n`t${c}u`",
    "x = a => b => c++\n(d)",
    // A token after a line break can only start a new statement through ASI.
    "x = () => {}\n+1",
    "x = () => {}\n`t`",
    "x = () => {}\n`t${b}c`",
    "x = a => b => {}\n(c)",
    "x = a => b => {}\n[0]",
    "x = a => b => {}\n+1",
    "()=>{}\n++x",
    "()=>{}\n--x",
    "x = async a => {}\n++b;",
    "()=>{} /*\n*/ ++x",
    { code: "fn = (a, b, ...c) => c;", options: { ranges: true } },
    { code: "(interface)", options: { ranges: true } },
    { code: "({}) => {}", options: { ranges: true } },
    { code: "(x = yield = x) => x", options: { ranges: true } },
    { code: "([x = yield]) => x", options: { ranges: true } },
    { code: "([x, {y: [yield]}])", options: { ranges: true } },
    { code: "([], a) => {}", options: { ranges: true } },
    "(a = b) => {}",
    {
      code: outdent`
        (expect, subject, typeName) => {
          typeName = /^reg(?:exp?|ular expression)$/.test(typeName)
            ? 'regexp'
            : typeName;
          expect.argsOutput[0] = output => {
            output.jsString(typeName);
          };
          if (!expect.getType(typeName)) {
            expect.errorMode = 'nested';
            expect.fail(output => {
              output
                .error('Unknown type:')
                .sp()
                .jsString(typeName);
            });
          }
        }
      `,
      options: { ranges: true },
    },
    { code: "(a, b = c) => {}", options: { ranges: true } },
    { code: "(x, y = 9, z = 8) => {}", options: { ranges: true } },
    { code: "({a} = {}) => {}", options: { ranges: true } },
    { code: "let x = ({y=z}=e) => d", options: { ranges: true } },
    { code: "([x] = []) => {}", options: { ranges: true } },
    "(...a) => 0",
    'e => "test"',
    { code: "e => { label: 42 }", options: { ranges: true } },
    "(a, b) => { 42; }",
    { code: "(x=1) => x * x", options: { ranges: true } },
    "arguments => 42",
    "(eval = 10) => 42",
    "(x) => ((y, z) => (x, y, z))",
    "foo(() => {})",
    "foo((x, y) => {})",
    "x => { function x() {} }",
    "(a, ...b) => {}",
    "(...a) => {}",
    "(a = 1) => {}",
    'async (eval) => "use strict";',
    "(x) => { function x() {} }",
    "([x, y] = z) => x;",
    "([...x]) => x",
    "([x, ...y]) => x",
    "([[x, y] = z]) => x;",
    "() => { let {} = y }",
    "(x, y)=>x;",
    "(a = 1, b = 2) => x;",
    "a = (b) => c;",
    "({x});",
    "({ident: {x: y}}) => x",
    "({ident: {x}}) => x",
    { code: "({a} = b,) => {}", options: { ranges: true } },
    { code: "(a, b, (c, d) => 0)", options: { ranges: true } },
    { code: "(a, b) => 0, (c, d) => 1", options: { ranges: true } },
    { code: "(a, b => {}, a => a + 1)", options: { ranges: true } },
    { code: "() => a + b - yield / 1", options: { ranges: true } },
    {
      code: "({x = 10, y: { z = 10 }}) => [x, z]",
      options: { ranges: true, raw: true },
    },
    { code: "({x = 10}) => x", options: { ranges: true } },
    { code: "(a, {}) => {}", options: { ranges: true } },
    "({}, a) => {}",
    "(eval = 10) => 42;",
    { code: "(a = b, c) => {}", options: { ranges: true } },
    "(x = 9) => {}",
    { code: "(a) => 00;", options: { ranges: true } },
    "(x, y) => x + y",
    { code: "(x, y) => z => z * (x + y)", options: { ranges: true } },
    "({a} = {}) => {}",
    "() => bar",
    "(( [x]=f(yield) )=>{});",
    "(( {x=f(yield)} )=>{});",
    'for ( f => ( "key" in {}) ; 0;);',
    "(x, y) => z => z * (x + y);",
    "x => (y, z) => z * (x + y)",
    "a, b => 0;",
    "a, b, (c, d) => 0;",
    "var x = ({x = 30}, [y], z) => x",
    "var x = ([x = 25]) => x => x => ({x} = {})",
    "var x = foo => x => x => x => {x}",
    "(a, b) => 0, (c, d) => 1;",
    "(a, b => {}, a => a + 1);",
    "((a, b) => {}, (a => a + 1));",
    "(a, (a, (b, c) => 0));",
    { code: "foo ? bar : baz => {};", options: { ranges: true } },
    "(a, {}) => {};",
    "({}, a) => {};",
    "({a}) => {};",
    "(x = 9) => {};",
    "(x, y = 9) => {};",
    "(x = 9, y) => {};",
    "(x, y = 9, z = 8) => {};",
    "({a} = {}) => {};",
    "([x] = []) => {};",
    "([x = 0]) => {};",
    {
      code: outdent`
        (a) => b;  // 1 args
        (a, b) => c;  // n args
        () => b;  // 0 args
        (a) => (b) => c;  // func returns func returns func
        (a) => ((b) => c);  // So these parens are dropped
        () => (b,c) => d;  // func returns func returns func
        a=>{return b;}
        a => 'e';  // Dropping the parens
      `,
      options: { ranges: true },
    },
    { code: "const a = () => {return (3, 4);};", options: { ranges: true } },
    {
      code: outdent`
        (() => {}) || true;
        (() => {}) ? a : b;
      `,
      options: { ranges: true },
    },
    { code: "(() => {}) + 2", options: { ranges: true } },
    {
      code: "bar ? ( (x, y) => (u, v) => x*u + y*v ) : baz;",
      options: { ranges: true },
    },
    {
      code: "const a = () => { return 0; }\n[{ foo: 'foo', },].forEach(() => {})",
      options: { ranges: true },
    },
    outdent`
      class A {
        ["1"] = ()=>{}
        ["2"] = 3;
      };
    `,
    outdent`
      ()=>{}
      [a]=b
    `,
    { code: "(async() = 1, async(b))", options: { webcompat: true } },
  ]);

  fail(
    "Expressions - Arrow, `await` and `yield` inside of a parameter (fail)",
    [
      "async (x = ++a[await]) => 1",
      "async () => (x = --a[await b]) => 1",
      "function* f() { (x = ++a[yield]) => 1 }",
      "async () => (x = class { get [await b]() {} }) => 1",
      "async () => (x = class { async *[await b]() {} }) => 1",
      "function* f() { (x = class { static set [yield](a) {} }) => 1 }",
      "async (x = new a.b[await]) => 1",
      "async () => (x = new a[0][await b]) => 1",
      "function* f() { (x = new a.b[yield]) => 1 }",
      "function* f() { (x = new a.b`${yield}`) => 1 }",
      "function* f() { ([x = new a```${b}${yield}`]) => 1 }",
      { code: "async (x = <a>{await}</a>) => 1", options: { jsx: true } },
      {
        code: "async () => (x = <a>{await b}</a>) => 1",
        options: { jsx: true },
      },
      {
        code: "async () => (x = <a>{...await b}</a>) => 1",
        options: { jsx: true },
      },
      {
        code: "function* f() { (x = <a b={yield} />) => 1 }",
        options: { jsx: true },
      },
      {
        code: "function* f() { (x = <a {...yield} />) => 1 }",
        options: { jsx: true },
      },
      {
        code: "(x = <a>{await b}</a>) => 1",
        options: { jsx: true, sourceType: "module" },
      },
    ],
  );

  pass(
    "Expressions - Arrow, `await` and `yield` inside of a parenthesized expression (pass)",
    [
      "async () => (x = ++a[await b])",
      "(x = ++a[await]) => 1",
      "(x = new a.b[await]) => 1",
      "async () => (x = new a.b[await c])",
      "async () => (x = new a.b[async () => await c]) => 1",
      "function* f() { (x = new a.b`${yield}`) }",
      "function* f() { (x = class { get [yield]() {} }) }",
      { code: "async (x = <a>{await}</a>)", options: { jsx: true } },
      { code: "(x = <a>{await}</a>) => 1", options: { jsx: true } },
      {
        code: "async () => (<a>{await b}</a>, (c) => 1)",
        options: { jsx: true },
      },
      {
        code: "function* f() { (x = <a {...yield} />) }",
        options: { jsx: true },
      },
    ],
  );
});
