import * as t from "node:assert/strict";
import * as acorn from "acorn";
import { describe, it } from "bun:test";
import { Context } from "../../../src/common.ts";
import { isParseError } from "../../../src/errors.ts";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

const backtick = String.fromCharCode(0x60);
const backslash = String.fromCharCode(0x5c);
const carriageReturn = String.fromCharCode(0x0d);
const lineFeed = String.fromCharCode(0x0a);
const lineSeparator = String.fromCharCode(0x2028);
const paragraphSeparator = String.fromCharCode(0x2029);

const crNormalizationFixtures = [
  {
    name: "lone CR in an untagged template",
    source: backtick + "a" + carriageReturn + "b" + backtick,
  },
  {
    name: "CRLF in a tagged template",
    source: "tag" + backtick + "a" + carriageReturn + lineFeed + "b" + backtick,
  },
  {
    name: "CR at template chunk boundaries",
    source:
      backtick +
      "head" +
      carriageReturn +
      "${first}" +
      carriageReturn +
      "middle" +
      carriageReturn +
      "${second}" +
      carriageReturn +
      "tail" +
      backtick,
  },
  {
    name: "escaped carriage return",
    source: backtick + "a" + backslash + "r" + "b" + backtick,
  },
  {
    name: "CRLF line continuation",
    source:
      backtick + "a" + backslash + carriageReturn + lineFeed + "b" + backtick,
  },
  {
    name: "LS line continuation",
    source: backtick + "a" + backslash + lineSeparator + "b" + backtick,
  },
  {
    name: "PS line continuation in a tagged template",
    source:
      "tag" +
      backtick +
      "a" +
      backslash +
      paragraphSeparator +
      "${0}" +
      backtick,
  },
  {
    // meriyah/meriyah#460: <BACKTICK>, <CR>, <BACKSLASH>, <CR>, <BACKTICK>.
    name: "issue byte-level line-continuation case",
    source: backtick + carriageReturn + backslash + carriageReturn + backtick,
  },
];

function getMeriyahTemplateQuasis(source: string) {
  const statement = parseSource(source, { loc: true, ranges: true }).body[0];
  t.equal(statement.type, "ExpressionStatement");
  if (statement.type !== "ExpressionStatement")
    throw new Error("Expected an expression statement");

  const { expression } = statement;
  if (expression.type === "TaggedTemplateExpression")
    return expression.quasi.quasis;

  t.equal(expression.type, "TemplateLiteral");
  if (expression.type !== "TemplateLiteral")
    throw new Error("Expected a template literal");
  return expression.quasis;
}

function getAcornTemplateQuasis(source: string) {
  const statement = acorn.parse(source, {
    ecmaVersion: "latest",
    locations: true,
    ranges: true,
  }).body[0];
  t.equal(statement.type, "ExpressionStatement");
  if (statement.type !== "ExpressionStatement")
    throw new Error("Expected an expression statement");

  const { expression } = statement;
  if (expression.type === "TaggedTemplateExpression")
    return expression.quasi.quasis;

  t.equal(expression.type, "TemplateLiteral");
  if (expression.type !== "TemplateLiteral")
    throw new Error("Expected a template literal");
  return expression.quasis;
}

describe("Expressions - Template", () => {
  describe("subsequent template interpolations", () => {
    for (const prefix of ["", "tag"]) {
      const kind = prefix ? "tagged" : "untagged";

      it("reports an invalid continuation in a " + kind + " template", () => {
        const source = prefix + backtick + "${first} + ${second;}" + backtick;
        const semicolon = source.indexOf(";");

        t.throws(
          () => parseSource(source),
          (error: unknown) => {
            t.ok(isParseError(error));
            t.match(error.description, /continuation of the template/);
            t.deepEqual(error.range, [semicolon, semicolon + 1]);
            return true;
          },
        );
      });

      it("retains the three quasis of a " + kind + " template", () => {
        const source = prefix + backtick + "${first} + ${second}" + backtick;
        const quasis = getMeriyahTemplateQuasis(source);
        t.deepEqual(
          quasis.map(({ value }) => value.raw),
          ["", " + ", ""],
        );
        t.deepEqual(
          quasis.map(({ tail }) => tail),
          [false, false, true],
        );
      });
    }
  });
  describe("TemplateElement cooked CR normalization", () => {
    // ECMA-262 TV of LineTerminatorSequence maps both <CR> and <CR><LF> to <LF>.
    // Keep these fixtures aligned with Acorn, including the byte-level case from meriyah/meriyah#460.
    for (const { name, source } of crNormalizationFixtures) {
      it(name, () => {
        const actual = getMeriyahTemplateQuasis(source).map((quasi) => ({
          cooked: quasi.value.cooked,
          start: quasi.start,
          end: quasi.end,
          loc: quasi.loc && {
            start: { ...quasi.loc.start },
            end: { ...quasi.loc.end },
          },
        }));
        const expected = getAcornTemplateQuasis(source).map((quasi) => ({
          cooked: quasi.value.cooked,
          start: quasi.start,
          end: quasi.end,
          loc: quasi.loc && {
            start: { ...quasi.loc.start },
            end: { ...quasi.loc.end },
          },
        }));

        t.deepEqual(actual, expected);
      });
    }

    it("keeps source ranges and counts a lone CR as a line terminator", () => {
      const source =
        backtick +
        "a" +
        carriageReturn +
        "b" +
        backtick +
        ";" +
        lineFeed +
        "next;";
      const program = parseSource(source, { loc: true, ranges: true });
      const quasi = getMeriyahTemplateQuasis(source)[0];

      t.deepEqual([quasi.start, quasi.end], [1, 4]);
      t.deepEqual(quasi.loc, {
        start: { line: 1, column: 1 },
        end: { line: 2, column: 1 },
      });
      t.equal(program.body[1].loc?.start.line, 3);
    });
  });

  for (const text of [
    '`${"a"}`',
    "`${1}`",
    "example3 = 1 + `${foo}${bar}${baz}`",
    '`${""}`',
    "y`${y,0}`",
    "`${y,0}`",
    "foo = `${1}${f}oo${true}${b}ar${0}${baz}`",
    "bar = bar`wow\naB${ 42 } ${_.baz()}`",
    "bar`wow\na${ 42 }b ${_.foobar()}`",
    " bar`wow\naB${ 42 } ${_.baz()}`",
    "function z() {}; `z`;",
    "function z() {}; `${z}`;",
    "function z() {}; `${z}${z}`;",
    "function z() {}; `${z}${z}${z}`;",
    "function z() {}; `${'z'}${z}${z}`;",
    "function z() {}; `${'z'}${'z'}${z}`;",
    "function z() {}; `${'z'}${'z'}${async}`;",
    "function z() {}; '' + z + '';",
    "function z() {}; z`${`${z}`}`;",
    "function z() {}; z``;",
    "function z() {}; ``;",
    "(`${function(id) { return id }}`);",
    "function y() {} y`${`${'z'}${`${function(id) { return id }})${ /x/g >= 'c'}`}`}`;",
    "tag`foo\\n`",
    "t`foo\\n`;",
    "foo`\r\\\n${0}`",
    "`a\\u{062}c`",
    "`a\\u{000000062}c`",
    "tag`foo\\n`",
    "t`foo\\n`;",
    "`a\\u{d}c`",
    "`a\\u{062}c`",
    "`a\\u{000000062}c`",
    "async`\n${0}`",
    "foo`\n${0}`",
    "foo`\\\n${0}`",
    "foo`\\r${0}`",
    "foo`\r\n${0}`",
    "foo`\\\r\\\n${0}`",
    "foo`\\\r\n${0}`",
    "foo`\r\\\n${0}`",
    "foo`\\r\\n${0}`",
    "foo`\u2029${0}`",
    "foo`\\\u2029${0}`",
    "foo`\\n${0}`",
    "foo`\\r${0}`",
    "foo`\\\r\\\n${0}`",
    "foo`\r\\n${0}`",
    "foo`\\\u2029${0}`",
    "`\r\n\t\n`",
    "sampleTag`\\01`",
    "sampleTag`left${0}\\u{\\u{0}`",
    "sampleTag`left${0}\\u{-0}${1}right`",
    "sampleTag`left${0}\\u{g}${1}right`",
    "sampleTag`left${0}\\u000g${1}right`",
    "tag`template-head${a}`",
    "tag `no-subst-template`",
    "tag\t`foo\n\nbar\r\nbaz`",
    "tag`foo${a /* comment */}`",
    "`outer${{x: {y: 10}}}bar${`nested${function(){return 1;}}endnest`}end`",
    "foo`T\\u200C`",
    "foo`\\u{00000000034}`",
    "`\\ю`",
    "`\\б`",
    "a\r\nb`\n\r\nb\\u{g`;",
    "`a\\r\\nb`",
    "`a\r\nb`",
    "`${ {class: 1} }`",
    "`${ {enum: 1} }`",
    "`${ {function: 1} }`",
    "`foo`",
    "`foo\\u25a0`",
    "foo`\\unicode`",
    // 'foo`\\u`',
    "foo`\\u\\n\\r`",
    "foo`\\uaa\\n\\r`",
    "raw`hello ${name}`",
    "`$`",
    "`\\n\\r\\b\\v\\t\\f\\\n\\\r\n`",
    "`\n\r\n\r`",
    "`outer${{x: {y: 10}}}bar${`nested${function(){return 1;}}endnest`}end`",
    "tag`\\08`",
    "tag`\\01`",
    "tag`\\01${0}right`",
    "tag`left${0}\\01`",
    "tag`left${0}\\01${1}right`",
    "tag`\\1${0}right`",
    "tag`left${0}\\1`",
    "tag`left${0}\\1${1}right`",
    "tag`\\xg`",
    "tag`\\xg${0}right`",
    "tag`left${0}\\xg`",
    "tag`left${0}\\xg${1}right`",
    "tag`\\xAg`",
    "tag`\\xAg${0}right`",
    "tag`left${0}\\xAg`",
    "tag`left${0}\\xAg${1}right`",
    "tag`\\u0`",
    "tag`\\u0${0}right`",
    "tag`left${0}\\u0`",
    "tag`left${0}\\u0${1}right`",
    "tag`\\u0g`",
    "tag`\\u0g${0}right`",
    "tag`left${0}\\u0g`",
    "tag`left${0}\\u0g${1}right`",
    "tag`\\u00g`",
    "tag`\\u00g${0}right`",
    "tag`left${0}\\u00g`",
    "tag`left${0}\\u00g${1}right`",
    "tag`\\u000g`",
    "tag`\\u000g${0}right`",
    "tag`left${0}\\u000g`",
    "tag`left${0}\\u000g${1}right`",
    "tag`\\u{}`",
    "tag`left${0}\\u{-0}`",
    "tag`left${0}\\u{-0}${1}right`",
    "tag`\\u{g}`",
    "tag`\\u{g}${0}right`",
    "tag`left${0}\\u{g}`",
    "tag`left${0}\\u{g}${1}right`",
    "tag`\\u{0${0}right`",
    "tag`left${0}\\u{0${1}right`",
    "tag`\\u{\\u{0}`",
    "tag`\\u{\\u{0}${0}right`",
    "tag`left${0}\\u{\\u{0}`",
    "tag`left${0}\\u{\\u{0}${1}right`",
    "tag`\\u{110000}`",
    "tag`\\u{110000}${0}right`",
    "tag`left${0}\\u{110000}`",
    "tag`left${0}\\u{110000}${1}right`",
    "tag`\\u{}${0}right`",
    "tag`left${0}\\u{}`",
    "tag`left${0}\\u{}${1}right`",
    "tag`\\u{-0}`",
    "tag`\\u{-0}${0}right`",
    "tag`\\1`",
    "tag ``",
    "tag`foo${a \r\n}`",
    "tag`foo${a \r}`",
    "tag`foo${// comment\na}`",
    "tag`foo${\n a}`",
    "tag`foo${\n async}`",
    "tag`async${\n a}`",
    "`a${b}`",
    "'use strict'; `no-subst-template`",
    "function foo(){ 'use strict';`template-head${a}`}",
    "function foo(){ 'use strict';`${a}`}",
    "function foo(){ 'use strict';`${a}template-tail`}",
    "'use strict'; `template-head${a}template-tail`",
    "'use strict'; `${a}${b}${c}`",
    "function foo(){ 'use strict';`a${a}b${b}c${c}`}",
    "`\\${a}`",
    "`$a`",
    "`${a}${b}`",
    "`a${a}${b}`",
    "`${a}a${b}`",
    "`a${a}a${b}`",
    "a`\\${a}`",
    "`${a}${b}a`",
    "`${a}a${b}a`",
    "`a${a}a${b}a`",
    "`${`${a}`}`",
    "`${`a${a}`}`",
    "`${`${a}a`}`",
    "`${`a${a}a`}`",
    "`${`${`${a}`}`}`",
    "tag`\\xg`",
    "tag`\\xg${0}right`",
    "tag`left${0}\\xg`",
    "tag`left${0}\\xg${1}right`",
    "tag`\\xAg`",
    "tag`\\xAg${0}right`",
    "tag`left${0}\\xAg`",
    "tag`left${0}\\xAg${1}right`",
    "tag`\\u0`",
    "tag`\\u0${0}right`",
    "tag`left${0}\\u0`",
    "tag`left${0}\\u0${1}right`",
    "tag`\\u0g`",
    "tag`\\u0g${0}right`",
    "tag`left${0}\\u0g`",
    "tag`left${0}\\u0g${1}right`",
    "tag`\\u00g`",
    "tag`\\u00g${0}right`",
    "tag`left${0}\\u00g`",
    "tag`left${0}\\u00g${1}right`",
    "tag`\\u000g`",
    "tag`\\u000g${0}right`",
    "tag`left${0}\\u000g`",
    "tag`left${0}\\u000g${1}right`",
    "tag`\\u{}`",
    "tag`\\u{}${0}right`",
    "tag`left${0}\\u{}`",
    "tag`left${0}\\u{}${1}right`",
    "tag`\\u{-0}`",
    "tag`\\u{-0}${0}right`",
    "tag`left${0}\\u{-0}`",
    "tag`left${0}\\u{-0}${1}right`",
    "tag`\\u{g}`",
    "tag`\\u{g}${0}right`",
    "tag`left${0}\\u{g}`",
    "tag`left${0}\\u{g}${1}right`",
    "tag`left${0}\\u{0${1}right`",
    "tag`\\u{\\u{0}`",
    "tag`\\u{\\u{0}${0}right`",
    "tag`left${0}\\u{\\u{0}`",
    "tag`left${0}\\u{\\u{0}${1}right`",
    "tag`\\u{110000}`",
    "tag`\\u{110000}${0}right`",
    "tag    `${a}a${b}b${c}c`",
    "tag\t`foo\n\nbar\r\nbaz`",
    "tag\r`foo\n\n${  bar  }\r\nbaz`",
    "tag`foo${a /* comment */}`",
    "tag`foo${a // comment\n}`",
    "tag`foo${a \n}`",
    "tag`foo${a \r\n}`",
    "tag`foo${a \r}`",
    "tag`foo${/* comment */ a}`",
    "tag`foo${// comment\na}`",
    "tag`foo${\n a}`",
    "tag`foo${\r\n a}`",
    "tag`foo${\r a}`",
    "tag`foo${'a' in a}`",
    "'use strict'; tag\r\n`a${a}b${b}c${c}`",
    "'use strict'; tag    `${a}a${b}b${c}c`",
    "function cherow() { var a, b, c; return tag\t`foo\n\nbar\r\nbaz`}",
    "function cherow() { var a, b, c; return tag\r`foo\n\n${  bar  }\r\nbaz`}",
    "function cherow() { var a, b, c; return tag`foo${a /* comment */}`}",
    "function cherow() { var a, b, c; return tag`foo${a // comment\n}`}",
    "`no-subst-template`",
    "`template-head${a}`",
    "f`\\xg ${x}`;",
    "`${a}`",
    "`${a}template-tail`",
    "`template-head${a}template-tail`",
    "`${a}${b}${c}`",
    "`a${a}b${b}c${c}`",
    "`${a}a${b}b${c}c`",
    "`foo\n\nbar\r\nbaz`",
    "`foo\n\n${  bar  }\r\nbaz`",
    "`foo${a /* comment */}`",
    "`foo${a // comment\n}`",
    "`foo${a \n}`",
    "`foo${a \r\n}`",
    "`async${a \r\n}`",
    "`foo${a \r}`",
    "`foo${/* comment */ a}`",
    "`foo${// comment\na}`",
    "`foo${\n a}`",
    "`foo${\r\n a}`",
    "`foo${\r a}`",
    "`foo${'a' in a}`",
    "a``",
    "let a;",
    "var foo = `simple template`;",
    "var async = `simple template`;",
    "let foo = f`template with function`;",
    "const foo = f`template with ${some} ${variables}`;",
    "var foo = f`template with ${some}${variables}${attached}`;",
    "let foo = f()`template with function call before`;",
    "const foo = f().g`template with more complex function call`;",
    "`${z}${z}`",
    "`${z}${z}${z}`",
    '`${"z"}${z}${z}`',
    '`${"z"}${"z"}${z}`',
    "z`${`${z}`}`",
    "`\n\r`",
    "`\r\n`",
    "`$$$a}`",
    "`a℮`",
    "`دیوانه`",
    "`℘`",
    "`foo\\tbar`",
    "`\\x55a`",
    "`f1o2o`",
    "`a\\u{d}c`",
    "x`a\\u{d}c${0}`",
    "`a\\u{0062}c`",
    "`a\\{000062}c`",
    "`a\\u{00000062}c`",
    "`a\\u{000000062}c`",
    "`\\\0${0}`",
    "x`\0${0}`",
    "x`\\\0${0}`",
    "x`\\r${0}`",
    "x`\\\r\\\n${0}`",
    "x`\\\r\n${0}`",
    "x`\r\\\n${0}`",
    "x`\\r\\n${0}`",
    "x`\\r\n${0}`",
    "x`\r\\n${0}`",
    "x`\\\r\\n${0}`",
    "x`\\\u2028${0}`",
    "x`\u2029${0}`",
    "x`\\\u2029${0}`",
    "x`\r${0}`",
    "x`\r\n${0}`",
    "x`\\r\n${0}`",
    "x`\\\r\\n${0}`",
    "f`${x} \\xg ${x}`;",
    "x`\\\u2028${0}`",
    "x`\\0`",
    "x`\\08`",
    "x`\\0\\0`",
    "() => tagged`template literal`",
    "var str = `x${y}`.toUpperCase();",
    "var str = `x`.toUpperCase();",
    "var str = `x${y}` + z; var str2 = `x${y}` * z;",
    "var a = `a`, b = c`b`;",
    "var str = `${a}${b}`",
    "var str = `${a + b}${c}`;",
    "var str = x`y${(() => 42)()}`;",
    "var str = `foo${ bar }baz`;",
    "var str = `foo${bar}baz`;",
    "var string = `foo${`${bar}`}`",
    "simpleTag`str1 ${'str2'} str3 ${'str4'} str5 ${'str6'} str7 ${'str8'} str9`",
    "x`\\ua48c`",
    "x`\\h`",
    "x`\\h`",
    "x`bunch of escape chars \\v\\t\\n\\b\\a`",
    "x`$ $ $ {} } { }} {{`",
    "x`\\xF8`",
    "x`\r\n`",
    "x`\r\n\r\n`",
    "x`\n\n\n\n\n\n\n\n\n\n`",
    "`$$${a}`",
    "z``",
    "``",
    "test`\\uG`;",
    "test`\\xG`;",
    "test`\\18`;",
    "test`\\u{0`",
    "(`\n`)",
    "(`\r`)",
    "new nestedNewOperatorFunction`1``2``3``array`",
    "tag()`'\\00a0'`;",
    "tag('a')`'\\00a0'`",
    "tag()('a')`'\\00a0'`",
    "tag('a')('b')`'\\00a0'`",
    "tag()(...a)`'\\00a0'`",
    "tag('a')(b)(c, ...d)`'\\00a0'`;",
    "(tag = () => {})`'\\00a0'`",
    "(() => {})`'\\00a0'`",
    "(function tag() { return () => {}; })()`'\\00a0'`",
    "(function() { return () => {}; })()`'\\00a0'`",
    "(function tag() {})`'\\00a0'`",
    "(function() {})`'\\00a0'`",
    "String.raw`{\rtf1adeflang1025ansiansicpg1252\\uc1`;",
    "x`\\u{0${x`\\8`}`",
    "x`\\0`",
    "x`\\1`",
    "x`\\2`",
    "x`\\3`",
    "x`\\4`",
    "x`\\5`",
    "x`\\6`",
    "x`\\7`",
    "x`\\8`",
    "x`\\9`",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, undefined, Context.TaggedTemplate);
      });
    });
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { webcompat: true }, Context.TaggedTemplate);
      });
    });

    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { lexical: true }, Context.TaggedTemplate);
      });
    });

    it(`"use strict"; ${text}`, () => {
      t.doesNotThrow(() => {
        parseSource(`"use strict"; ${text}`, undefined, Context.TaggedTemplate);
      });
    });

    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { webcompat: true }, Context.TaggedTemplate);
      });
    });

    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { sourceType: "module" }, Context.TaggedTemplate);
      });
    });
  }

  fail("Expressions - Template (fail)", [
    { code: "`", options: { impliedStrict: true } },
    { code: "x = `1 ${ yield } 2`", options: { impliedStrict: true } },
    { code: "x = `1 ${ yield } 2 ${ 3 } 4`", options: { impliedStrict: true } },
    { code: "x = `1 ${ yield } 2`", options: { impliedStrict: true } },
    { code: "x = `1 ${ yield x } 2`", options: { impliedStrict: true } },
    {
      code: "x = `1 ${ yield x } 2 ${ 3 } 4`",
      options: { impliedStrict: true },
    },
    { code: "`foo ${a b} bar`", options: { impliedStrict: true } },
    { code: "x`foo ${a b} bar`", options: { impliedStrict: true } },
    '[`${""}`] = {}',
    //['`a\\u{d}c`', Context.None],
    '[`${""}`] = {}',
    '[`${""}`] = {}',
    "[z``] = {}",
    '[`${"a"}`] = {}',
    '[`${""}`] = {}',
    "`${a}` = 1",
    "`${a}` += 1",
    "`${a}`++",
    "`${a}`--",
    "for (`${a}` of b);",
    "`\\7`",
    "`\\10`",
    "`\\01`",
    "`\\30`",
    "`\\001`",

    "`\\xg`;",
    "`\\xg ${x}`;",
    "`${x} \\xg ${x}`;",
    "`${x} \\xg`;",
    "`\\001`",
    "`\\001`",
    "`\\001`",
    "`\\001`",
    "`a${await foo}d`",
    "`\\u{g}`",
    "`\\u{}`",
    "`\\u00g0`",
    "`\\ufffg${",
    "`\\uAA`",
    "`\\u11${",
    "`\\u{g}`",
    "`\\u{110000}${",
    "`\\u{11ffff}${",
    "x`\\u{0${`\\8`}`",
    "`\\01`",
    "`\\1`",
    "`\\2`",
    "`\\3`",
    "`\\4`",
    "`\\5`",
    "`\\6`",
    "`\\7`",
    "`\\8`",
    "`\\9`",
    "(`\\x`)",
    "(`\\8`)",
    "(`\\01`)",
    "(`\\unicode`)",
    "(`a${b}\\x`)",
    "({ a: `\\x` })",
    "(a, `\\x`)",
    "[`\\8`]",
    "a[`\\8`]",
    "1 + `\\8`",
    "a = `\\8`",
    "a`x`(`\\8`)",
    "a`${`\\8`}`",
    "a`${b}${`\\8`}`",
    "a`${b}${c}${`\\x`}`",
    "a`${b}${(`\\8`)}`",
    "a\n;`\\8`",
    "a`\\8`; `\\8`",
    "`${a}\\8${b}`",
    "x`\\x\\`",
    "x`\\x\\${a}",
  ]);
  pass("Expressions - Template (pass)", [
    "1`\\8`",
    "null`\\8`",
    "this`\\x`",
    '"s"`\\01`',
    "/a/`\\u{}`",
    "[]`\\8`",
    "a[0]`\\8`",
    "a[0]`\\8${b}\\x`",
    "a`x``\\8`",
    "a`\\8``\\x`",
    "(function(){})`\\8`",
    "(class {})`\\8`",
    "async`\\8`",
    "import(a)`\\8`",
    "a\n`\\8`",
    "this /* c */ `\\8`",
    { code: "import.meta`\\8`", options: { sourceType: "module" } },
    "function f() { new.target`\\8` }",
    "class C extends D { m() { super[a]`\\8` } }",
    "x`\\x\\``",
    "x`\\1\\``",
    "x`\\u{}\\`${a}\\x\\``",
    "x`\\x\\${a}`",
    "x`\\x\\\\`",
    "x`\\x\\\\${a}`",
    "x`\\x\\\n\\``\ny",
    "var await = `simple template`;",
    "`${y, x`)`}`",
    "`${x`)`, y}`",
    "`a${b=c}d`",
    "f`x${/foo/}y`",
    "`foo ${a} and ${b} and ${c} baz`",
    "{`foo baz`}",
    "{`foo ${a} baz`}",
    "{`foo ${a} and ${b} and ${c} baz`}",
    "`foo${{}}baz`",
    "`foo${{a,b}}baz`",
    "`foo${`foo`}baz`",
    "`foo${`foo${bar}baz`}baz`",
    "{`foo ${a} and ${b} and ${`w ${d} x ${e} y ${f} z`} baz`}",
    "`a ${function(){}} b`",

    "function *f(){   x = `1 ${ yield } 2`   }",

    "`foo${bar}baz`",
    "`foo${{a,b} = x}baz`",
    "`${ {function: 1} }`",
    "`${ {class: 1} }`",
    "`${ foo({class: 1}) }`",
    "var y = `{${x}}`;",
    '`${x} + ${y} = ${x + y}` === "5 + 10 = 15"',
    "`outer${{x: {y: 10}}}bar${`nested${function(){return 1;}}endnest`}end`;",
    "var y = `{ ${x} }`;",
    '`${/\\d/.exec("1")[0]}`',
    "`${ {delete: 1} }`",
    "`${ {enum: 1} }`",
    "foo`x${a}y${b}z`",
    "a.foo`bar`",
    "abc`bar`",
    "`bar`",
    "`foo ${a} and ${b} and ${c} baz`",
    "{`foo baz`}",
    "{`foo ${a} baz`}",
    "{`foo ${a} and ${b} and ${c} baz`}",
    "`foo${{}}baz`",
    "`foo${{a,b}}baz`",
    "`foo${{a,b} = x}baz`",
    "`foo${`foo`}baz`",
    "`foo${`foo${bar}baz`}baz`",
    "{`foo ${a} and ${b} and ${`w ${d} x ${e} y ${f} z`} baz`}",
    "`a ${()=>{}} b`",

    "`a ${(k)=>{x}} b`",
    "x = `1 ${ yield } 2`",
    "x = `1 ${ yield } 2 ${ 3 } 4`",
    "function *f(){   x = `1 ${ yield } 2`   }",
    "function *f(){   x = `1 ${ yield } 2 ${ 3 } 4`   }",
    "function *f(){   x = `1 ${ yield x } 2`   }",
    "function *f(){   x = `1 ${ yield x } 2 ${ 3 } 4`   }",
    "`foo${bar}baz`",
    { code: "tagA`a`\ntagB`b`", options: { ranges: true, loc: true } },
    { code: "`${b()}${c()}`", options: { ranges: true, loc: true } },
    {
      code: "function a() {\nreturn `1234${b}`;\n}\n",
      options: { ranges: true, loc: true },
    },
    "tag()`'\\00a0'`;",
    "tag('a')`'\\00a0'`;",
    "tag('a')('b')`'\\00a0'`;",
    "tag()(...a)`'\\00a0'`;",
    "tag('a')(b)(c, ...d)`'\\00a0'`;",
    "(tag = () => {})`'\\00a0'`",
    "String.raw`{\rtf1adeflang1025ansiansicpg1252\\uc1`;",
    "test`\\u{0`",
    "(a)`\\x`",
  ]);

  describe("TemplateElement raw CR normalization", () => {
    // ECMA-262 TRV of LineTerminatorSequence is <LF> for <CR> and <CR><LF>.
    // Acorn applies the same normalization while preserving escaped `\\r` source text.
    for (const { name, source } of crNormalizationFixtures) {
      it(name, () => {
        const actual = getMeriyahTemplateQuasis(source).map(
          (quasi) => quasi.value.raw,
        );
        const expected = getAcornTemplateQuasis(source).map(
          (quasi) => quasi.value.raw,
        );

        t.deepEqual(actual, expected);
      });
    }
  });
});
