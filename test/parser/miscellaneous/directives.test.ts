import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Miscellaneous - Directives", () => {
  // A `"use strict"` directive only applies to its own code unit, so a legacy octal
  // in enclosing sloppy code must not be reported against a nested function's prologue.
  for (const sloppy of [
    String.raw`"\145"`,
    String.raw`'\145'`,
    String.raw`"\08"`,
    String.raw`"\8"`,
    String.raw`"\9"`,
    "08",
    "09",
  ]) {
    for (const nested of [
      'function g() { "use strict"; }',
      '(function () { "use strict"; });',
      'function* g() { "use strict"; }',
      'async function g() { "use strict"; }',
      'async function* g() { "use strict"; }',
      '(() => { "use strict"; });',
      '(async () => { "use strict"; });',
      '({ m() { "use strict"; } });',
      '({ get p() { "use strict"; } });',
      '({ set p(v) { "use strict"; } });',
      'class C { m() { "use strict"; } }',
      'class C { static m() { "use strict"; } }',
    ]) {
      for (const source of [
        `5; ${sloppy}; ${nested}`,
        `function outer() { 5; ${sloppy}; ${nested} }`,
      ]) {
        it(source, () => {
          t.doesNotThrow(() => {
            parseSource(source);
          });
        });
      }
    }
  }

  // The token right after a strict function or class body belongs to the enclosing code,
  // so it is scanned with the enclosing (sloppy) strictness.
  for (const sloppy of [
    String.raw`"\145"`,
    String.raw`"\08"`,
    String.raw`"\8"`,
    "08",
    "0777",
  ]) {
    for (const nested of [
      'function g() { "use strict"; }',
      'function* g() { "use strict"; }',
      'async function g() { "use strict"; }',
      'async function* g() { "use strict"; }',
      'x = function () { "use strict"; }',
      'x = () => { "use strict"; }',
      "class C {}",
      "class C { m() {} }",
      "x = class {}",
    ]) {
      for (const source of [
        `${nested}\n${sloppy}`,
        `function outer() { ${nested}\n${sloppy} }`,
      ]) {
        it(source, () => {
          t.doesNotThrow(() => {
            parseSource(source);
          });
        });
      }
    }
  }

  for (const source of [
    '"use strict"; function g() {}\n08',
    '"use strict"; class C {}\n08',
    'function f() { "use strict"; function g() {}\n08 }',
    'function f() { "use strict"; class C {}\n08 }',
    "class C { m() { function g() {}\n08 } }",
    'function g() { "use strict"; 08 }',
  ]) {
    it(source, () => {
      t.throws(() => {
        parseSource(source);
      });
    });
  }

  for (const source of [
    "class C {}\nl\\u0065t = 1",
    'function f(){"use strict"}\nst\\u0061tic = 1',
  ]) {
    it(source, () => {
      t.doesNotThrow(() => {
        parseSource(source);
      });
    });
  }

  // A computed key is not part of the method body it names.
  it(String.raw`({ ["\145"]() { "use strict"; } });`, () => {
    t.doesNotThrow(() => {
      parseSource(String.raw`({ ["\145"]() { "use strict"; } });`);
    });
  });

  for (const source of [
    String.raw`"\145"; "use strict";`,
    String.raw`"\8"; "use strict";`,
    String.raw`function f() { "\145"; "use strict"; }`,
    String.raw`(() => { "\9"; "use strict"; });`,
    String.raw`({ m() { "\145"; "use strict"; } });`,
    String.raw`class C { m() { "\145"; "use strict"; } }`,
    String.raw`function f() { function g() { "\145"; "use strict"; } }`,
    String.raw`5; "\145"; function g() { "\145"; "use strict"; }`,
    String.raw`function f(a = "\145") { "use strict"; }`,
    String.raw`class C { ["\145"]() {} }`,
  ]) {
    it(source, () => {
      t.throws(() => {
        parseSource(source);
      });
    });
  }

  for (const text of [
    String.raw`"\1;" "use strict";`,
    String.raw`"\2;" "use strict";`,
    String.raw`"\3;" "use strict";`,
    String.raw`"\4;" "use strict";`,
    String.raw`"\5;" "use strict";`,
    String.raw`"\6;" "use strict";`,
    String.raw`"\7;" "use strict";`,
    String.raw`"\8;" "use strict";`,
    String.raw`"\9;" "use strict";`,
    String.raw`"use strict"; function f(){"\1";}`,
    String.raw`"\1;" "use strict"; null`,
    '"use strict"; with (a) b = c;',
    String.raw`"use strict"; "\1;"`,
    String.raw`"use strict"; "\2;"`,
    String.raw`"use strict"; "\3;"`,
    String.raw`"use strict"; "\4;"`,
    String.raw`"use strict"; "\5;"`,
    String.raw`"use strict"; "\6;"`,
    String.raw`"use strict"; "\7;"`,
    String.raw`"use strict"; "\8;"`,
    String.raw`"use strict"; "\9;"`,
    String.raw`"use strict"; "\1;" null`,
    '"random\\x0\nnewline"',
    '"random\\u\nnewline"',
    '"random\\u0\nnewline"',
    '"random\\ua\u2029newline"',
    '"random\\ua\rnewline"',
    '"random\\u0a\nnewline"',
    '"random\\u000\nnewline"',
    '"random\\u00a\nnewline"',
    '"random\\u{0\nnewline"',
    '"random\\u{a\nnewline"',
    String.raw`'random\x foo'`,
    '"random\\u{a\rnewline"',
    String.raw`'random\u foo'`,
    String.raw`'random\u0 foo'`,
    String.raw`'random\u00 foo'`,
    String.raw`'random\u0a foo'`,
    String.raw`'random\x0\ foo'`,
    String.raw`'random\ua\ foo'`,
    String.raw`'random\x0\ foo'`,
    String.raw`'random\u0a\ foo'`,
    String.raw`'random\xx foo'`,
    String.raw`'random\u00a\ foo'`,
    String.raw`'random\uax foo'`,
    String.raw`'random\u0au foo'`,
    '"use strict" ++',
    String.raw`"use strict" \1`,
    String.raw`"use strict" "\1"`,
    String.raw`"use strict"; "\1";`,
    '"use strict" ++',
    'function foo() { "use strict"; with (a) b = c; }',
    '"use strict"; function foo() { with (a) b = c; }',
    String.raw`"use strict"; function hello() { "\000"; }`,
    String.raw`"use strict"; function hello() { "\00"; }`,
    String.raw`"use strict"; function hello() { "\0123"; }`,
    String.raw`function hello() { "use strict"; "\000"; }`,
    String.raw`function hello() { "use strict"; "\00"; }`,
    String.raw`function hello() { "use strict"; "\0123"; }`,
    String.raw`function hello("\000008") { "use strict"; }`,
    outdent`
      function fun() {
          "use strict";
                var public = 1;
      }
    `,
    outdent`
      function fun() {
          "use strict"
                var public = 1;
      }
    `,
  ]) {
    it(text, () => {
      t.throws(() => {
        parseSource(text);
      });
    });

    it(`/* comment in front */ ${text}`, () => {
      t.throws(() => {
        parseSource(`/* comment in front */ ${text}`);
      });
    });

    it(`function foo() { ${text} }`, () => {
      t.throws(() => {
        parseSource(`function foo() { ${text} }`, { sourceType: "module" });
      });
    });
  }

  for (const text of [
    '("use strict")',
    String.raw`"\n\r\t\v\b\f\\\'\"\0"`,
    '"use some future directive"',
    '"use some future directive";',
    '"use some future directive"; "use strict";',
    String.raw`"Hello\312World"`,
    '"use strict"',
    String.raw`'use\x20strict'`,
    String.raw`"use\x20strict"`,
    "'use asm'",
    "'use asm'; 'use strict'",
    "'use asm' \n 'use strict'",
    '"use asm" \n "use strict"',
    "'use asm' \r 'use strict'",
    '"use asm" \r "use strict"',
    "'use asm' \r\n 'use strict'",
    '"use asm" \r\n "use strict"',
    "'use asm' \u2028 'use strict'",
    '"use asm" \u2028 "use strict"',
    "'use asm' \u2029 'use strict'",
    '"use asm" \u2029 "use strict"',
    String.raw`function foo() { "use \u0020strict"; with (a) b = c; }`,
    String.raw`"use \u0020strict"; function foo() { with (a) b = c; }`,
    '"use strict"\n foo',
    "'use strict'; foo",
    'function foo() { "use strict"\n bar }',
    '!function foo() { "use strict"\n bar }',
    '() => { "use strict"\n foo }',
    '() => "use strict"',
    '({ wrap() { "use strict"; foo } })',
    String.raw`"\u0075se strict"`,
    '"use asm"; "use strict"; foo',
    'function wrap() { "use asm"; "use strict"; foo }',
    '"use strict"; foo; "use asm"',
    'function wrap() { "use asm"; foo; "use strict" }',
    '{ "use strict"; }',
    'function wrap() { { "use strict" } foo }',
    '("use strict"); foo',
    'function wrap() { ("use strict"); foo }',
    'function a() { "use strict" } "use strict"; foo',
    'try { "use strict"; var public = 1; } catch (e) {}',
    '"use asm" \u2029 "use strict"',
    String.raw`"\n\r\t\v\b\f\\\'\"\0"`,
    String.raw`"Hello\312World"`,
    '"use strict"; + 1',
    'function wrap() { "use strict"\n foo }',
    String.raw`"\u0075se strict"`,
    'function wrap() { { "use strict" } foo }',
    String.raw`"Hello\0World"`,
    '("use strict"); foo = 42;',
    '("use strict"); eval = 42;',
    '"USE STRICT";  var public = 1;',
    'function wrap() { "use asm"; "use strict"; foo }',
    '{ "use strict"; }',
    'function a() { "use strict" } "use strict"; foo;',
    String.raw`function foo() { "use \u0020strict"; with (a) b = c; }`,
    String.raw`"use \u0020strict"; with (a) b = c;`,
    outdent`
      function foo()
      {
         "bogus directive";
         "use strict";
         return (this === undefined);
      }
    `,
    String.raw`"use strict", "Hello\312World"`,
    String.raw`"use strict" + "Hello\312World"`,
    String.raw`"use strict", "Hello\312World"`,
    String.raw`"use strict", "Hello\312World"`,
    'function foo() { "use strict" .foo }',
    String.raw`"use strict"; "\0";`,
    String.raw`"\0"; "use strict";`,
    String.raw`function a() {"use strict"; "\0";}`,
    String.raw`function a() {"\0"; "use strict";}`,
  ]) {
    it(`/* comment in front */ ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`/* comment in front */ ${text}`, { raw: true });
      });
    });

    it(`/* comment in front */ ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`/* comment in front */ ${text}`, {
          webcompat: true,
          raw: true,
        });
      });
    });
  }

  for (const text of [".foo", "[foo]", "()", "`x`", " + x", "/f", "/f/g"]) {
    t.throws(() => {
      parseSource(
        `function f(){ "use strict" \n /* suffix = */   ${text} ; eval = 1; }`,
        { impliedStrict: true },
      );
    });
  }

  for (const text of [
    "foo",
    "++x",
    "--x",
    "function f(){}",
    "{x}",
    ";",
    "25",
    "true",
  ]) {
    t.throws(() => {
      parseSource(`function f(){ "use strict" \n  ${text} ; eval = 1; }`);
    });
  }

  // Sloppy legacy octals next to a strict body are valid; the directive must not reach them.
  for (const source of [
    "'use asm'\n010",
    "'use strict'\n+010",
    "'use strict'\n0x10",
    "'use strict'\n0",
    "010\nfunction f() { 'use strict' }",
    "function f() { 'use strict' }\n010",
    "function f() { 010 }",
    "function f() { 'use asm'\n010 }",
  ]) {
    it(source, () => {
      t.doesNotThrow(() => {
        parseSource(source);
      });
    });
  }

  fail("Miscellaneous - Directives (fail)", [
    '"use strict"; var static;',
    String.raw`\u0061sync function f(){}`,
    String.raw`"use strict" "Hello\312World"`,
    '"use strict" \n "Hello\\312World"',
    String.raw`function a() { "use strict" "Hello\312World" }`,
    'function a() { "use strict" \n "Hello\\312World" }',
    // A legacy octal on the line after a "use strict" directive is strict code (`08` already is)
    "'use strict'\n010",
    "'use strict'\n00",
    "'use strict'\n0777",
    "'use strict'\n0108",
    "function a() { 'use strict'\n010 }",
    "() => { 'use strict'\n010 }",
    {
      code: String.raw`"use strict" + "Hello\312World"`,
      options: { ranges: true, raw: true, sourceType: "module" },
    },
  ]);

  pass("Miscellaneous - Directives (pass)", [
    {
      code: String.raw`"use strict" + "Hello\312World"`,
      options: { ranges: true, raw: true },
    },
    {
      code: '("use strict"); foo = 42;',
      options: { sourceType: "module", ranges: true, raw: true },
    },
    {
      code: String.raw`"use strict", "Hello\312World"`,
      options: { ranges: true, raw: true },
    },
    { code: '"use asm" \n "use strict"', options: { ranges: true, raw: true } },
    { code: '"use strict"; + 1', options: { ranges: true } },
    { code: '("use strict"); foo = 42;', options: { ranges: true } },
    '"\\u0061b"\n"c\\u0064"',
    { code: '"\\u0061b"\n"c\\u0064"', options: { sourceType: "module" } },
    // A line break doesn't end the directive when the next token continues the expression
    { code: '"use strict"\n+1; with (a) {}', options: { ranges: true } },
    'function f() { "use strict"\n.length; with (a) {} }',
    'function f() { "use strict"\n[0]; with (a) {} }',
    'function f() { "use strict"\n`t`; with (a) {} }',
    'function f() { "use strict"\nin a; var eval; }',
    'function eval() { "use strict"\n, 1 }',
    // The directive prologue ends at the first statement that isn't just a string literal
    { code: '"a" + 1;\n"use strict"; with (a) {}', options: { ranges: true } },
    'function f() { "a".x; "use strict"; with (a) {} }',
    { code: '"a" + 1;\n"b"', options: { sourceType: "module" } },
  ]);

  // `await` and `yield` in the first statement belong to the body, not to the parameters around it
  pass("Miscellaneous - Directives, body in an arrow parameter (pass)", [
    'function* f() { (a = function* () { "x" + (yield) }) => 1 }',
    'function* f() { (a = function () { "x"[(yield)] }) => 1 }',
    'async () => (a = async () => { "x" + (await b) }) => 1',
    'async (a = async () => { "use strict"; "x", (await b) }) => 1',
  ]);

  fail("Miscellaneous - Directives, body in an arrow parameter (fail)", [
    'async () => (a = async () => { "x" + (await b) }, c = await b) => 1',
  ]);
});
