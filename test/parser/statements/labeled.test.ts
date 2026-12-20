import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Statements - Labeled", () => {
  for (const text of [
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "export",
    "extends",
    "finally",
    "for",
    "function",
    "if",
    "import",
    "in",
    "instanceof",
    "new",
    "return",
    "super",
    "switch",
    "this",
    "throw",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
    "null",
    "true",
    "false",
    "enum",
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} : x`);
      });
    });
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} : x`, { lexical: true });
      });
    });
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} : x`, { webcompat: true });
      });
    });
    it(text, () => {
      t.throws(() => {
        parseSource(`${text} : x`, { impliedStrict: true });
      });
    });
  }

  fail("Statements - Labeled (fail)", [
    "foo: { let: foo: x; }",
    "let: { let: x; }",
    "label: class C {};",
    "label: let x;",
    "a: async function* a(){}",
    "if (false) label1: label2: function test262() {} else ;",
    { code: "while (a) async: function f() {}", options: { webcompat: true } },
    { code: "if (a) async: function f() {}", options: { webcompat: true } },
    {
      code: "for (;;) x: async: function f() {}",
      options: { webcompat: true },
    },
    {
      code: "do async: function f() {} while (a)",
      options: { webcompat: true },
    },
    "label: function* g() {}",
    "label: const x = null;",
    { code: "label: function g() {}", options: { impliedStrict: true } },
    "label: let x;",
    { code: "await: 1;", options: { sourceType: "module" } },
    "bar: function* x() {}",
    { code: "await: 1;", options: { sourceType: "module" } },
    { code: "yield: 1;", options: { impliedStrict: true } },
    "foo:for;",
    'super: while(true) { break super; }"',
    'function test_func() { super: while(true) { break super; }}"',
    '() => {super: while(true) { break super; }}"',
    "do { test262: { continue test262; } } while (false)",
    '"use strict"; super: while(true) { break super; }',
    '"use strict"; package: while(true) { break package; }',
    "false: ;",
    "true: ;",
    "(async function*() { yield: 1; });",
    "function *gen() { yield: ;}",
    { code: "function *gen() { yield: ;}", options: { impliedStrict: true } },
    "var obj = { *method() { yield: ; } };",
    {
      code: "var obj = { *method() { yield: ; } };",
      options: { impliedStrict: true },
    },
    "foo: function f() {}",
    String.raw`async () => { \u{61}wait: x }`,
    String.raw`async () => { aw\u{61}it: x }`,
    {
      code: String.raw`async () => { \u{61}wait: x }`,
      options: { sourceType: "module" },
    },
    String.raw`async () => { aw\u{61}it: x }`,
    { code: "function *f(){ await: x; }", options: { sourceType: "module" } },
    { code: "await: x", options: { sourceType: "module" } },
    { code: "await: 1;", options: { sourceType: "module" } },
    "false: x",
    { code: "implements: x", options: { impliedStrict: true } },
    { code: "package: x", options: { impliedStrict: true } },
    { code: "let: x", options: { impliedStrict: true } },
    { code: "yield: x", options: { impliedStrict: true } },
    { code: "function *f(){ yield: x; }", options: { impliedStrict: true } },
    {
      code: "yield: { function *f(){ break await; } }",
      options: { impliedStrict: true },
    },
    "bar: foo: ding: foo: x",
    "foo: bar: foo: x",
    "a: { a: x }",
    "yield: { function *f(){ break await; } }",
    "yield: { function *f(){ break await; } }",
    "a => {} : c",
    "a => b : c",
    "x: a => b : c",
    "if (1) a => b : c",
    "if (1) let => b : c",
    "await => b : c",
    "yield => b : c",
    { code: "a => b : function f() {}", options: { webcompat: true } },
    { code: "a => b : c", options: { sourceType: "module" } },
  ]);

  pass("Statements - Labeled (pass)", [
    {
      code: "function *f(){ await: x; }",
      options: { webcompat: true, ranges: true },
    },
    {
      code: "await: while (await) { continue await; }",
      options: { webcompat: true, ranges: true },
    },
    {
      code: "async: while (async) { continue async; }",
      options: { webcompat: true },
    },
    { code: "let, let, let, let", options: { webcompat: true, ranges: true } },
    { code: "let: foo", options: { webcompat: true, ranges: true } },
    {
      code: "foo: function bar() {}",
      options: { webcompat: true, ranges: true },
    },
    { code: "async: function f() {}", options: { webcompat: true } },
    { code: "L: async: function f() {}", options: { webcompat: true } },
    "yield: await",
    "a:package",
    "__proto__: test",
    { code: "a:{break a;}", options: { ranges: true } },
    "async: await",
    { code: "start: while (true) break start", options: { ranges: true } },
    "if (false) {\n L: let\nx = 1; \n }",
    { code: "foo: bar: function f(){}", options: { webcompat: true } },
    { code: "foo: bar: third: function f(){}", options: { webcompat: true } },
    { code: "let: function f() {}", options: { webcompat: true } },
    { code: "foo: let: function f() {}", options: { webcompat: true } },
    {
      code: "switch (0) { case 0: let: function f() {} }",
      options: { webcompat: true },
    },
    "foo: { let: break foo; }",
    "foo: for (;;) { let: continue foo; }",
    "L: let\nx",
    {
      code: "__proto__: while (true) { break __proto__; }",
      options: { ranges: true },
    },
    "a:{break a;}",
  ]);
});
