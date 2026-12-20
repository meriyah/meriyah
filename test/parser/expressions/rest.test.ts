import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";
describe("Expressions - Rest", () => {
  for (const text of [
    "let { ...x = y } = z;",
    "let { a, ...b, c } = x;",
    "let {...obj1,...obj2} = foo",
    "let {...obj1,a} = foo",
    "let {...(obj)} = foo",
    "({...(a,b)}) => {}",
    "let {...obj1,} = foo",
    "let {...(a,b)} = foo",
    "({...x = 1} = {})",
    "var {...x = 1} = {}",
    "function test({...x = 1}) {}",
    "({...[]} = {})",
    "({...{}} = {})",
    "({...(obj)}) => {}",
    "({...(a,b)}) => {}",
    "({...[a,b]} = foo)",
    "({...{a,b}} = foo)",
    "({...(a,b)} = foo)",
    "let {...(a,b)} = foo",
    "let {...(obj)} = foo",
    "let {...obj1,...obj2} = foo",
    "let {...obj1,a} = foo",
    "let {...obj1,} = foo",
    "let { ...x = y } = z;",
    "let { a, ...b, c } = x;",
    // Object rest element needs to be the last AssignmenProperty in ObjectAssignmentPattern.
    "{...rest, b}",
    "function test({...[]}) {}",
    "var {...[]} = {}",
    "function test({...{a}}) {}",
    // Babylon PR: https://github.com/babel/babylon/issues/667
    " ( {...{}} = {} ) ",
    // Babylon issue: https://github.com/babel/babylon/issues/661
    "let {...{}} = {};",
    "({...[a,b]}) => {}",
    "({...obj1,a} = foo)",
    "({...obj1,} = foo)",
    "let {...[a,b]} = foo",
    "let {...{a,b}} = foo",
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(text);
      });
    });

    it(text, () => {
      t.throws(() => {
        parseSource(text, { webcompat: true });
      });
    });
  }

  for (const text of [
    "({...obj} = foo)",
    "({a,...obj} = foo)",
    "({a:b,...obj} = foo)",
    "({...obj}) => {}",
    "({...obj} = {}) => {}",
    "({a,...obj}) => {}",
    "({a:b,...obj}) => {}",
    "({...rest})",
    "let { x, y, ...z } = { x: 1, y: 2, a: 3, b: 4 };",
    "let { ...x } = y;",
    "({a, b, ...{c, e}})",
    "({ x, ...{y , z} })",
    "function f({ x, y, ...z }) {}",
    "({...(obj)} = foo)",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text);
      });
    });
  }

  for (const text of ["function f(a, ...b, c) {}"]) {
    it(text, () => {
      t.throws(() => {
        parseSource(text);
      });
    });
  }

  for (const text of [
    "function empty(...{}) {}",
    "function emptyWithArray(...{p: []}) {}",
    "function emptyWithObject(...{p: {}}) {}",
    "function emptyWithLeading(x, ...{}) {}",
    "function singleElement(...{a: b}) {}",
    "function singleElementWithInitializer(...{a: b = 0}) {}",
    "function singleElementWithArray(...{p: [a]}) {}",
    "function singleElementWithObject(...{p: {a: b}}) {}",
    "function singleElementWithLeading(x, ...{a: b}) {}",
    "function multiElement(...{a: r, b: s, c: t}) {}",
    "function multiElementWithInitializer(...{a: r = 0, b: s, c: t = 1}) {}",
    "function multiElementWithArray(...{p: [a], b, q: [c]}) {}",
    "function multiElementWithObject(...{a: {p: q}, b: {r}, c: {s = 0}}) {}",
    "function multiElementWithLeading(x, y, ...{a: r, b: s, c: t}) {}",
    "function empty(...[]) {}",
    "function emptyWithArray(...[[]]) {}",
    "function emptyWithObject(...[{}]) {}",
    "function emptyWithRest(...[...[]]) {}",
    "function emptyWithLeading(x, ...[]) {}",
    "function singleElement(...[a]) {}",
    "function singleElementWithInitializer(...[a = 0]) {}",
    "function singleElementWithArray(...[[a]]) {}",
    "function singleElementWithObject(...[{p: q}]) {}",
    "function singleElementWithRest(...[...a]) {}",
    "function singleElementWithLeading(x, ...[a]) {}",
    "function multiElement(...[a, b, c]) {}",
    "function multiElementWithInitializer(...[a = 0, b, c = 1]) {}",
    "function multiElementWithArray(...[[a], b, [c]]) {}",
    "function multiElementWithObject(...[{p: q}, {r}, {s = 0}]) {}",
    "function multiElementWithRest(...[a, b, ...c]) {}",
    "function multiElementWithLeading(x, y, ...[a, b, c]) {}",
    "function af(...a) {}",
    "function bf(a, ...b) {}",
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
  }

  fail("Expressions - Rest (fail)", [
    "function foo(...[a], ...b) {}",
    "function foo(...a, ...[b]) {}",
    "function foo(a, ...b, c) => {}",
    "function foo(a, ...[b], c) => {}",
    "var obj = class { method(a, b = 1, ...c = [2,3]) {} };",
    'function f(a, ...b) { "use strict"; }',
    'function f(a, ...[b]) { "use strict"; }',
    "var x = { set setter(...[x]) {} }",
    "var x = class { set setter(...x) {} }",
    "var x = class { set setter(...[x]) {} }",
    "(a = ...NaN, b = [...[1,2,3]], ...rest) => {};",
    "(a = (...NaN), ...b = [...[1,2,3]], rest) => {};",
    "(a = [...NaN], ...b = [...[1,2,3]], rest) => {};",
    "(a, ...b, ...rest) => {};",
    "(...rest = ...NaN) => {};",
    "[...x,] = [1,2,3];",
    "[...x, y] = [1,2,3];",
    "function foo(...[a],) {}",
    // A rest element can't have an initializer, also when its target starts with an object or array literal
    "[...{}.x = 1] = c;",
    "[...[].x = 1] = c;",
    "[...{}[x] = 1] = c;",
    "[...{a}.x.y = 1] = c;",
    "[...{}.x = 1 ? 2 : 3] = c;",
    "[[...{}.x = 1]] = c;",
    "({...{}.x = 1} = c);",
    "for ([...{}.x = 1] of c);",
    "for ([...{}.x = 1] in c);",
    "for ({...{}.x = 1} of c);",
    "([...{}.x = 1]) => 1;",
    "(...{}.x = 1) => 1;",
    "async (...{}.x = 1) => 1;",
    // A rest parameter has to be a binding, so a member expression or a parenthesized target is not allowed
    "(...a.b) => 1;",
    "(...a[b]) => 1;",
    "(a, ...b.c) => 1;",
    "(...(a)) => 1;",
    "(...[a.b]) => 1;",
    "(...{a: b.c}) => 1;",
    "(...{a}.b) => 1;",
    "(...[a][0]) => 1;",
    "x = (...a.b) => 1;",
    "class A extends B { m() { (...super.a) => 1; } }",
    { code: "(...a.b) => 1;", options: { webcompat: true } },
    { code: "(...a.b) => 1;", options: { sourceType: "module" } },
    "(...{__proto__: a, __proto__: b});",
    // Without `=` an object or array literal isn't a pattern, so it can't be the target of a compound assignment
    "[...[b] += c];",
    "[...{} ||= c];",
    "x = [...{a} ??= c];",
    "({...[b] &&= c});",
    "async(...[b] += c);",
    "async(a, ...{} >>>= c);",
    "for ([...{} **= c];;);",
    "let [...[b] += c] = y;",
    // A call is only an assignment target for web compatibility, it can't be destructured into
    { code: "[...f()] = c;", options: { webcompat: true } },
    { code: "[...async(a)] = c;", options: { webcompat: true } },
    { code: "[...f() = 1] = c;", options: { webcompat: true } },
    { code: "({...f()} = c);", options: { webcompat: true } },
    { code: "({...async()} = c);", options: { webcompat: true } },
    { code: "(...async()) => 1;", options: { webcompat: true } },
    { code: "(...f()) => 1;", options: { webcompat: true } },
    { code: "let [...async()] = c;", options: { webcompat: true } },
    { code: "function f(...async()) {}", options: { webcompat: true } },
  ]);

  pass("Expressions - Rest (pass)", [
    "var obj = { method(a, b, c, ...[d]) { return [a, b, c, d]; } };",
    "function objRest(...{'0': a, '1': b, length}) { return [a, b, length]; }",
    "function singleRest(...[d]) { return d; }",
    "function foo(a, b, c, ...[d]) { arguments; return [a, b, c, d]; }",
    "class restClass { method(a, b, c, ...[d]) { arguments; return [a, b, c, d]; } };",
    "function fooInline(a, b, c, ...rest) { arguments; this; return [a, b, c, ...rest]; }",
    "var func5 = function (...[argArr13]) { function foo() { eval(); } };",
    // Spreading an assignment is fine when the array or object isn't a pattern
    "x = [...{}.x = 1];",
    "f(...[].x = 1);",
    "({...{}.x = 1});",
    "[...{}.x] = c;",
    "({...{}[x]} = c);",
    "(...a) => 1;",
    "(a, ...[b]) => 1;",
    "(...{a: b}) => 1;",
    "(...[a = b.c]) => 1;",
    "(...{__proto__: a, __proto__: b}) => 1;",
    "[...a.b] = c;",
    "f(...a.b);",
    // A member expression after the literal can still be the target of a compound assignment
    "[...[b].x += c];",
    "({...{}[k] ||= c});",
    "async(...[b].x ??= c);",
    { code: "[...f()];", options: { webcompat: true } },
    { code: "({...async()});", options: { webcompat: true } },
    { code: "[...f().x] = c;", options: { webcompat: true } },
  ]);
});
