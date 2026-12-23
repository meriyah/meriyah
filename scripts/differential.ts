// Differential check of meriyah against V8 and acorn on generated code.
//
// Generates short programs from the templates below, parses each one with
// meriyah, V8 (`vm.Script`) and acorn, and reports the inputs where V8 and
// acorn agree with each other but meriyah doesn't. Only accept/reject is
// compared, not positions or the AST. Report-only, not part of the tests.
//
// Requiring both V8 and acorn to agree filters out what one of them doesn't
// support yet. meriyah runs without `next`, so proposals like `accessor` fields
// are only generated, not compared.
//
//   bun run differential -- [--template class|statement|function|assignment] [--count 20000] [--seed 1] [--all]

// cspell:ignore constructo rget

import { parseArgs } from "node:util";
import vm from "node:vm";
import * as acorn from "acorn";
import { parse, ParseError } from "../src/index.ts";

const { values: options } = parseArgs({
  options: {
    template: { type: "string", multiple: true },
    count: { type: "string", default: "20000" },
    seed: { type: "string", default: "1" },
    // Print every input instead of a few per group
    all: { type: "boolean", default: false },
  },
});

// Small seeded PRNG so that a run can be reproduced with `--seed`
let seed = Number(options.seed) >>> 0;
const random = () =>
  (seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) /
  2 ** 32;
const pick = <T extends (() => string) | string>(choices: T[]): string => {
  const choice = choices[Math.floor(random() * choices.length)];
  return typeof choice === "function" ? choice() : choice;
};
const rep = (
  generate: () => string,
  min: number,
  max: number,
  separator = "",
): string =>
  Array.from(
    { length: min + Math.floor(random() * (max - min + 1)) },
    generate,
  ).join(separator);

const id = () =>
  pick([
    "a",
    "b",
    "x",
    "yield",
    "await",
    "let",
    "static",
    "async",
    "get",
    "set",
    "of",
    "eval",
    "arguments",
    "implements",
    "package",
    "enum",
    "super",
    "this",
    "new",
    "target",
    "meta",
    "constructor",
    "prototype",
    "accessor",
    "as",
    "from",
    String.raw`l\u0065t`,
    String.raw`yi\u0065ld`,
    String.raw`aw\u0061it`,
    String.raw`\u0061`,
    String.raw`st\u0061tic`,
    String.raw`n\u0065w`,
  ]);
const sep = () =>
  pick([";", "\n", " ", ";\n", "\n\n", " /*c*/ ", "/*\n*/", ",", ""]);
const ex = (d = 0): string =>
  pick([
    "a",
    "1",
    '"s"',
    "this",
    "a.b",
    "a()",
    "new a",
    "new.target",
    "super.x",
    "super[a]",
    "super()",
    "arguments",
    "eval",
    "yield",
    "yield a",
    "yield* a",
    "await",
    "await a",
    "#x in a",
    "#y in a",
    "this.#x",
    "a?.#x",
    "a?.b",
    "a?.()",
    "import.meta",
    "import(a)",
    "`t${a}`",
    "/re/",
    "a / b",
    "() => {}",
    "async () => {}",
    "function(){}",
    "class {}",
    "[]",
    "{}",
    "(a, b)",
    "a = 1",
    "a++",
    "--a",
    "delete a",
    "delete this.#x",
    "delete a?.#x",
    "typeof a",
    "a ?? b",
    "a || b ?? c",
    "a ** b",
    "-a ** b",
    "(-a) ** b",
    "a in b",
    "let",
    "let[a]",
    "async",
    "async\n() => a",
    "a\n++b",
    "a\n=> 1",
    "(a)\n=> 1",
    "a => {}",
    "arguments => 1",
    "eval => 1",
    "(...a) => 1",
    "(a,) => 1",
    "(...a,) => 1",
    "yield => 1",
    "await => 1",
    "async a => a",
    "async (a) => await a",
    "async await => 1",
    () => (d < 2 ? "(" + ex(d + 1) + ")" : "a"),
    () =>
      d < 2
        ? ex(d + 1) +
          pick([
            " + ",
            ", ",
            " = ",
            " ? b : ",
            ".",
            " in ",
            " instanceof ",
            " ?? ",
            " || ",
            " ** ",
          ]) +
          ex(d + 1)
        : "b",
  ]);

const templates = {
  class() {
    const key = () =>
      pick([
        "x",
        "#x",
        "#y",
        '"s"',
        "1",
        "[a]",
        "constructor",
        '"constructor"',
        "prototype",
        '"prototype"',
        "#constructor",
        "static",
        "get",
        "set",
        "async",
        "accessor",
        "await",
        "yield",
        "let",
        "in",
        "new",
        String.raw`#\u0078`,
        String.raw`\u0078`,
        String.raw`constructo\u0072`,
        "#static",
        "#get",
        "0x1",
        "1n",
        "`t`",
        "@a",
        "#",
        "# x",
      ]);
    const body = () =>
      pick([
        "",
        "return",
        "super.x",
        "super()",
        "super.#x",
        "this.#x",
        "this.#y",
        "#x in this",
        "#y in this",
        "arguments",
        "await 1",
        "yield",
        "yield 1",
        "new.target",
        "var await",
        "var yield",
        "let arguments",
        'eval("")',
        "delete this.#x",
        "this?.#x",
        '"use strict"; with (a) {}',
        "with (a) {}",
        "var x = 010",
        "class B extends A { constructor(){ super() } }",
        "arguments => 1",
        "() => arguments",
        "() => super.x",
        "function f(){ super.x }",
        "{ super.x }",
      ]);
    const params = () =>
      pick([
        "",
        "a",
        "a, a",
        "a = 1",
        "...a",
        "[a]",
        "{a}",
        "a, ...b",
        "arguments",
        "eval",
        "yield",
        "await",
        "a = super.x",
        "a = this.#x",
        "a = arguments",
        "v",
        "v, w",
        "...v",
      ]);
    const member = () =>
      pick([
        () =>
          pick([
            "",
            "static ",
            "async ",
            "get ",
            "set ",
            "static async ",
            "static get ",
            "static set ",
            "*",
            "static *",
            "async *",
            "static async *",
            "accessor ",
            "static accessor ",
          ]) +
          key() +
          "(" +
          params() +
          ") { " +
          body() +
          " }",
        () =>
          pick(["", "static "]) +
          key() +
          pick([
            "",
            " = " + ex(),
            " = arguments",
            " = () => arguments",
            " = super.x",
            " = super()",
            " = this.#x",
            " = new.target",
            " = await",
            " = yield",
            " = function(){ arguments }",
            " = class { [arguments] }",
            " = eval",
            " = #x in this",
            " = a\n(b)",
            " = a\n[b]",
            " = a\n`t`",
          ]),
        () => "static {" + body() + "}",
        () => "static { var arguments }",
        () => "static { await }",
        () => "static { await: ; }",
        () => "static { return }",
        () => "static { super() }",
        () => "static { super.x }",
        () => "static { () => await }",
        () => "static { function f(await){} }",
        () => "static { class B { [await] } }",
        ";",
        "static",
        "get",
        "set",
        "async",
        "accessor",
        "static\n",
        "get\n",
        "set\n",
        "async\n",
        "accessor\n",
        "static\nstatic",
        "get\n*x(){}",
        "async\n*x(){}",
        "get\n[x](){}",
        "x\n*y(){}",
        "x\n[y]",
        "x = 1\n[y]",
        "x\nin",
        "static\n[x]",
        "static async\nx(){}",
        "static get\nx(){}",
      ]);
    const cls = () =>
      "class " +
      pick([
        "A",
        "",
        "yield",
        "await",
        "let",
        "static",
        "eval",
        "arguments",
        "implements",
        "A extends B",
        "extends B",
        "A extends null",
        "A extends (B, C)",
        "A extends B()",
        "A extends class {}",
        "A extends async () => {}",
        "A extends a = b",
        "A extends yield",
        "A extends await",
      ]) +
      " { " +
      rep(member, 1, 3, sep()) +
      " }";
    return pick([
      () => cls(),
      () => "(" + cls() + ")",
      () => "x = " + cls(),
      () => '"use strict"; ' + cls(),
      () => "function* g() { " + cls() + " }",
      () => "async function f() { " + cls() + " }",
      () => cls() + "\n" + cls(),
      () => "class A { #x; m() { " + cls() + " } }",
      () => "class A { #x; static { " + cls() + " } }",
      () => "class A { #x; f = " + cls() + " }",
      () => "function f() { " + cls() + " }",
      () => "let " + pick(["A", "B"]) + "; " + cls(),
      () => cls() + "; var A",
      () => cls() + "; class A {}",
    ]);
  },
  statement() {
    const st = (d = 0): string =>
      pick([
        () => ex() + sep(),
        () => "var " + id() + pick(["", " = 1", ", " + id()]),
        () => "let " + id() + pick(["", " = 1", ", " + id()]),
        () => "const " + id() + pick([" = 1", ""]),
        "let\n[a] = b",
        "let\na",
        "let\nyield 0",
        "let\nawait 0",
        "let\n{}",
        "let [a]",
        "let.a",
        "let()",
        "let = 1",
        "let\nlet",
        "let\nlet = 1",
        "l\\u0065t\na",
        "var let",
        "let let",
        () =>
          pick([
            "if (a) ",
            "while (a) ",
            "for (;;) ",
            "with (a) ",
            "L: ",
            "if (a) ; else ",
            "do ",
          ]) +
          (d < 2 ? st(d + 1) : "a") +
          pick(["", " while (a)", "\nwhile (a)", ";"]),
        () =>
          "for (" +
          pick([
            "var",
            "let",
            "const",
            "",
            "async",
            "let\n",
            "using",
            "await using",
          ]) +
          " " +
          pick([
            "a",
            "[a]",
            "{a}",
            "a = 1",
            "a, b",
            "a.b",
            "a()",
            "let",
            "async",
            "of",
            "yield",
            "await",
            "(a)",
            "[a] = 1",
            "x in y",
            "(x in y)",
          ]) +
          " " +
          pick(["of", "in", ";", "=> 1;", "of a, b", "in a, b", "of\n"]) +
          " " +
          pick(["b", "", "b;", "[]", "b; c", ";"]) +
          ") " +
          pick([
            ";",
            "{}",
            "let\na",
            "function f(){}",
            "class A {}",
            "a: ;",
            "var a",
          ]),
        () =>
          "for await (" +
          pick(["a", "let a", "var a", "async", "let", "x.y"]) +
          " of b) ;",
        "for (async of b) ;",
        "for (async of => {};;) ;",
        "for ((async) of b) ;",
        "for (let.a of b) ;",
        "for (let of b) ;",
        "for (let in b) ;",
        "for (let.a in b) ;",
        "for (let[a] in b) ;",
        "for (var a = 1 in b) ;",
        "for (var [a] = 1 in b) ;",
        "for (let a = 1 in b) ;",
        () =>
          pick([
            "L",
            "yield",
            "await",
            "let",
            "async",
            "eval",
            String.raw`L\u0061`,
          ]) +
          ": " +
          pick([
            "L: ;",
            "break L;",
            "continue L;",
            "for (;;) continue L;",
            "for (;;) { break L }",
            "{ break L }",
            "function f(){}",
            "function* g(){}",
            "async function f(){}",
            "class A {}",
            "let\na",
            "let a",
            "var a",
            ";",
            "if (a) function f(){}",
            "do break L; while (0)",
          ]),
        () =>
          "switch (a) { " +
          rep(
            () =>
              pick([
                "case 1:",
                "default:",
                "case a: let x;",
                "case b: let x;",
                "case c: function f(){}",
                "case d: function f(){}",
                "case e: var f;",
                "default: break",
                "case f: class C {}",
                "case 2: break L;",
                "case a: continue;",
              ]),
            1,
            3,
            " ",
          ) +
          " }",
        () =>
          "try {} " +
          pick([
            "catch (e) { let e }",
            "catch (e) { var e }",
            "catch ([e]) { var e }",
            "catch (e) { for (var e of a); }",
            "catch (e) { for (var e in a); }",
            "catch (e) { function e(){} }",
            "catch (e) { { let e } }",
            "catch {}",
            "catch (e) {} finally {}",
            "finally {}",
            "catch (eval) {}",
            "catch (arguments) {}",
            "catch ([e, e]) {}",
            "catch (e = 1) {}",
            "catch (e) { var e = 1 }",
          ]),
        "if (a) function f(){}",
        "if (a) function* g(){}",
        "if (a) async function f(){}",
        "if (a) class A {}",
        "if (a) let\n[a] = b",
        "if (a) let\na",
        "while (a) function f(){}",
        "L: L2: function f(){}",
        "L: function* g(){}",
        "L: async function f(){}",
        "{ function f(){} var f }",
        "{ var f; function f(){} }",
        "{ function f(){} function f(){} }",
        "{ function* f(){} function f(){} }",
        "{ async function f(){} function f(){} }",
        "function f(){} var f",
        "let f; { var f }",
        "var f; let f",
        "{ let f } var f",
        "label: { break label }",
        "break",
        "continue",
        "L: { continue L }",
        "L: while(1) { function f(){ break L } }",
        "return",
        "a\n++\nb",
        "a\n--b",
        "a\n(b)",
        "a\n`t`",
        "a = b\n/c/g",
        "a\n/c/g",
        "{}\n/c/g",
        "}/",
        "x\n=>1",
        "do ; while (0) a",
        "do {} while (0)\na",
        "do ; while(0);a",
        "throw\na",
        "yield\na",
        "debugger\na",
        "<!-- c\na",
        "a --> b",
        "\n--> c",
        "/* */ --> c",
        "a /*\n*/ --> c",
        "x = 1 <!-- 2",
        '"use strict"; <!-- c',
        "`<!--`",
        "a\n?.5:1",
        "a?.5:1",
        "a ?. b",
        "a?.\nb",
        "new a?.b",
        "a?.b = 1",
        "a?.b++",
        "delete a?.b",
        "a?.b`t`",
        "async\nfunction f(){}",
        "async function f(){}\n/a/g",
        "import\n.meta",
        "new\n.target",
        "function f(){ new\n.target }",
        String.raw`function f(){ new.t\u0061rget }`,
      ]);
    const prog = () => rep(() => st(), 1, 3, sep());
    return pick([
      prog,
      prog,
      () => '"use strict"; ' + prog(),
      () => "function f() { " + prog() + " }",
      () => "function* g() { " + prog() + " }",
      () => "async function f() { " + prog() + " }",
      () => "async function* f() { " + prog() + " }",
      () => "() => { " + prog() + " }",
      () => "class A { m() { " + prog() + " } }",
      () => "class A { static { " + prog() + " } }",
    ]);
  },
  function() {
    const p = () =>
      pick([
        "a",
        "b",
        "a",
        "eval",
        "arguments",
        "yield",
        "await",
        "let",
        "static",
        "async",
        "[a]",
        "{a}",
        "{a: a}",
        "[a, a]",
        "{a, a}",
        "a = 1",
        "a = a",
        "a = b",
        "b = a",
        "...a",
        "...[a]",
        "...{a}",
        "...a = 1",
        "[a] = 1",
        "{a} = {}",
        "a = yield",
        "a = await",
        "a = await 1",
        "a = yield 1",
        "a = arguments",
        "a = () => arguments",
        "a = super.x",
        "a = new.target",
        "a = this",
        'a = function(){ "use strict" }',
        "{eval}",
        "[eval]",
        "{a: eval}",
        "{...a}",
        "[...a]",
        "[a, ...b]",
        "[...a, b]",
        "{...a, b}",
        "[...a,]",
        "a = 010",
        String.raw`a = "\08"`,
        String.raw`x\u0061`,
      ]);
    const ps = () => rep(p, 0, 3, ", ") + pick(["", "", ","]);
    const bd = () =>
      pick([
        "",
        "",
        '"use strict"',
        '"use strict"; var x = 010',
        "'use strict'",
        String.raw`"use\x20strict"`,
        '"a"; "use strict"',
        '"use strict"\n+1',
        "var a",
        "let a",
        "const a = 1",
        "function a(){}",
        "class a {}",
        "var arguments",
        "let arguments",
        "arguments = 1",
        "eval = 1",
        "yield",
        "await",
        "await 1",
        "yield 1",
        "super()",
        "super.x",
        "new.target",
        "return",
        "var yield",
        "let await",
        "{ let a }",
        "var [a] = b",
        "arguments => 1",
      ]);
    const head = () =>
      pick([
        "function f",
        "function",
        "function* g",
        "function*",
        "async function f",
        "async function",
        "async function* f",
        "async function*",
        "function eval",
        "function arguments",
        "function yield",
        "function await",
        "function* yield",
        "async function await",
        "function let",
        "function static",
        "function* await",
        "async function* yield",
        "async function* await",
      ]);
    const fnv = () =>
      pick([
        () => head() + "(" + ps() + ") { " + bd() + " }",
        () =>
          "(" +
          ps() +
          ") => " +
          pick([
            "{ " + bd() + " }",
            "a",
            "arguments",
            "yield",
            "await",
            "super.x",
            "new.target",
          ]),
        () =>
          "async (" +
          ps() +
          ") => " +
          pick(["{ " + bd() + " }", "a", "await a", "await"]),
        () =>
          pick([
            "a",
            "eval",
            "arguments",
            "yield",
            "await",
            "let",
            "async",
            "static",
          ]) +
          " => " +
          pick(["{ " + bd() + " }", "a"]),
        () =>
          "async " +
          pick(["a", "eval", "arguments", "yield", "await", "let", "async"]) +
          " => " +
          pick(["{ " + bd() + " }", "a"]),
        () =>
          "({ " +
          pick([
            "m",
            "get m",
            "set m",
            "async m",
            "*m",
            "async *m",
            "[m]",
            '"m"',
          ]) +
          "(" +
          ps() +
          ") { " +
          bd() +
          " } })",
        () =>
          "class A { " +
          pick([
            "m",
            "static m",
            "get m",
            "set m",
            "async m",
            "*m",
            "constructor",
          ]) +
          "(" +
          ps() +
          ") { " +
          bd() +
          " } }",
      ]);
    return pick([
      fnv,
      fnv,
      () => '"use strict"; ' + fnv(),
      () => "function* g() { " + fnv() + " }",
      () => "async function f() { " + fnv() + " }",
      () => "x = " + fnv(),
      () => fnv() + "\n" + fnv(),
      () =>
        "function f(a) { " +
        pick([
          "let a",
          "var a",
          "const a = 1",
          "function a(){}",
          "class a {}",
          "{ let a }",
        ]) +
        " }",
      () => "(a) => { " + pick(["let a", "var a", "function a(){}"]) + " }",
    ]);
  },
  assignment() {
    const tgt = () =>
      pick([
        "a",
        "a.b",
        "a[b]",
        "a()",
        "(a)",
        "((a))",
        "(a.b)",
        "(a())",
        "a?.b",
        "(a?.b)",
        "this",
        "new.target",
        "import.meta",
        "super.x",
        "super[a]",
        "eval",
        "arguments",
        "(eval)",
        "(arguments)",
        "yield",
        "await",
        "let",
        "async",
        "1",
        '"s"',
        "`t`",
        "a`t`",
        "[a]",
        "[a, b]",
        "[a, ...b]",
        "[...a, b]",
        "[...a,]",
        "[...a = 1]",
        "[...[a]]",
        "[(a)]",
        "[(a) = 1]",
        "[(a = 1)]",
        "[a.b]",
        "[a()]",
        "[...a.b]",
        "[...(a)]",
        "{a}",
        "{a: b}",
        "{a: b.c}",
        "{a: (b)}",
        "{a = 1}",
        "{a: b = 1}",
        "{...a}",
        "{...a.b}",
        "{...(a)}",
        "{...[a]}",
        "{...{a}}",
        "{...a, b}",
        "{a: [b]}",
        "{a: {b}}",
        "{eval}",
        "{arguments}",
        "{yield}",
        "{await}",
        '{"a": b}',
        "{[a]: b}",
        "{a: b}.c",
        "[a][0]",
        "([a])",
        "({a})",
        "{a: (b) = 1}",
        "{a: (b = 1)}",
        "[(a.b) = 1]",
        "{a: this}",
        "[new.target]",
        "{a: super.x}",
        "[a?.b]",
        "{a: a?.b}",
        "[a\n]",
        "{a, a}",
        "[a, a]",
      ]);
    const op = () =>
      pick([" = ", " = ", " += ", " &&= ", " ||= ", " ??= ", " **= "]);
    const one = () =>
      pick([
        () => tgt() + op() + "c",
        () => tgt() + pick(["++", "--"]),
        () => pick(["++", "--"]) + tgt(),
        () => "for (" + tgt() + " of c) ;",
        () => "for (" + tgt() + " in c) ;",
        () => "(" + tgt() + ") => 1",
        () => "(" + tgt() + ", b) => 1",
        () => "async (" + tgt() + ") => 1",
        () => "[" + tgt() + "] = c",
        () => "({a: " + tgt() + "} = c)",
        () => "({" + tgt() + "} = c)",
        () => "(" + tgt() + op() + "c)",
        () => "x = " + tgt() + op() + "c",
        () => "(" + tgt() + ") = c",
        () => "f(" + tgt() + op() + "c)",
        () => "for (" + tgt() + " = 1;;) ;",
        () => "delete " + tgt(),
        () => "({" + tgt() + " = c})",
        () => "[" + tgt() + " = c]",
        () => "({a: " + tgt() + " = c})",
        () => "var " + tgt() + " = c",
        () => "let " + tgt() + " = c",
        () => "try {} catch (" + tgt() + ") {}",
        () => "function f(" + tgt() + ") {}",
      ]);
    return pick([
      one,
      one,
      () => '"use strict"; ' + one(),
      () => "function* g() { " + one() + " }",
      () => "async function f() { " + one() + " }",
      () => "class A { m() { " + one() + " } }",
      () => "class A extends B { m() { " + one() + " } }",
    ]);
  },
};

const parsers = {
  meriyah: (source: string) =>
    parse(source, { webcompat: true, lexical: true, validateRegex: true }),
  v8: (source: string) => new vm.Script(source),
  acorn: (source: string) =>
    acorn.parse(source, { ecmaVersion: "latest", sourceType: "script" }),
};

/* returns The error message, or `undefined` if it parses */
const tryParse = (
  parser: (typeof parsers)[keyof typeof parsers],
  source: string,
): string | undefined => {
  try {
    parser(source);
  } catch (error) {
    return (error as ParseError).description ?? (error as Error).message;
  }
};

const names = (options.template ??
  Object.keys(templates)) as (keyof typeof templates)[];
const count = Number(options.count);

for (const name of names) {
  const generate = templates[name];
  if (!generate)
    throw new Error(
      `Unknown template '${name}', expected one of ${Object.keys(templates).join(", ")}`,
    );

  const seen = new Set();
  // Inputs grouped by the error message, meriyah's if it rejects, V8's if it accepts
  const groups = new Map<string, string[]>();

  for (let i = 0; i < count; i++) {
    const source = generate();
    if (seen.has(source)) continue;
    seen.add(source);

    const v8Error = tryParse(parsers.v8, source);
    const meriyahError = tryParse(parsers.meriyah, source);
    if ((v8Error === undefined) === (meriyahError === undefined)) continue;
    if (
      (tryParse(parsers.acorn, source) === undefined) !==
      (v8Error === undefined)
    )
      continue;

    const key =
      meriyahError === undefined
        ? `accepts, V8: ${v8Error}`
        : `rejects: ${meriyahError}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(source);
  }

  console.log(
    `${name}: ${seen.size} unique inputs, ${[...groups.values()].flat().length} differences`,
  );
  for (const [key, sources] of [...groups].sort(
    (a, b) => b[1].length - a[1].length,
  )) {
    console.log(`  meriyah ${key} (${sources.length})`);
    const shown = options.all
      ? sources
      : sources.sort((a, b) => a.length - b.length).slice(0, 3);
    for (const source of shown) console.log(`    ${JSON.stringify(source)}`);
  }
}
