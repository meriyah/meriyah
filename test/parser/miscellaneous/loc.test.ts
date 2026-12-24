import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import { parse } from "../../../src/index.ts";
import { pass } from "../../test-utils.ts";

describe("Miscellaneous - loc", () => {
  pass("Miscellaneous - loc (pass)", [
    { code: "[,,x]", options: { ranges: true, loc: true } },
    { code: "[50..foo] = x", options: { ranges: true, loc: true } },
    { code: 'a={"b":c=d}', options: { ranges: true, loc: true } },
    /*  [
            `1 -2 / 4`,
            Context.OptionsRanges | Context.OptionsLoc,
            {
              "type": "Program",
              "start": 0,
              "end": 8,
              "loc": {
                "start": {
                  "line": 1,
                  "column": 0
                },
                "end": {
                  "line": 1,
                  "column": 8
                }
              },
              "body": [
                {
                  "type": "ExpressionStatement",
                  "start": 0,
                  "end": 8,
                  "loc": {
                    "start": {
                      "line": 1,
                      "column": 0
                    },
                    "end": {
                      "line": 1,
                      "column": 8
                    }
                  },
                  "expression": {
                    "type": "BinaryExpression",
                    "start": 0,
                    "end": 8,
                    "loc": {
                      "start": {
                        "line": 1,
                        "column": 0
                      },
                      "end": {
                        "line": 1,
                        "column": 8
                      }
                    },
                    "left": {
                      "type": "Literal",
                      "start": 0,
                      "end": 1,
                      "loc": {
                        "start": {
                          "line": 1,
                          "column": 0
                        },
                        "end": {
                          "line": 1,
                          "column": 1
                        }
                      },
                      "value": 1
                    },
                    "operator": "-",
                    "right": {
                      "type": "BinaryExpression",
                      "start": 3,
                      "end": 8,
                      "loc": {
                        "start": {
                          "line": 1,
                          "column": 3
                        },
                        "end": {
                          "line": 1,
                          "column": 8
                        }
                      },
                      "left": {
                        "type": "Literal",
                        "start": 3,
                        "end": 4,
                        "loc": {
                          "start": {
                            "line": 1,
                            "column": 3
                          },
                          "end": {
                            "line": 1,
                            "column": 4
                          }
                        },
                        "value": 2
                      },
                      "operator": "/",
                      "right": {
                        "type": "Literal",
                        "start": 7,
                        "end": 8,
                        "loc": {
                          "start": {
                            "line": 1,
                            "column": 7
                          },
                          "end": {
                            "line": 1,
                            "column": 8
                          }
                        },
                        "value": 4
                      }
                    }
                  }
                }
              ],
              "sourceType": "script"
            }], */
    { code: "x = {y}", options: { ranges: true, loc: true } },
    { code: "0, [ x = y ] = [];", options: { ranges: true, loc: true } },
    { code: "of = 42", options: { ranges: true, loc: true } },
    { code: "a *= b", options: { ranges: true, loc: true } },
    { code: "(2[x,x],x)>x", options: { ranges: true, loc: true } },
    { code: "a&&(b=c)&&(d=e)", options: { ranges: true, loc: true } },
    { code: "x = {...y, b}", options: { ranges: true, loc: true } },
    { code: "x = {...[a, b]}", options: { ranges: true, loc: true } },
    { code: "[,]", options: { ranges: true, loc: true } },
  ]);

  it("Miscellaneous - loc (different line endings)", () => {
    const sourceLF =
      "// Single line comment\n// Single line comment\n// Single line comment\n// Single line comment\nfunction handleAutocomplete() {\n   var prp = this.props; // some error here\n\n   for(let xa=0; xa<100; xa++) {;}\n   }";
    const sourceCRLF = sourceLF.replaceAll("\n", "\r\n");
    t.deepEqual(
      parse(sourceLF, {
        loc: true,
      }),
      parse(sourceCRLF, {
        loc: true,
      }),
    );
  });
  // A carriage return that is not directly followed by a line feed is a line
  // terminator on its own, so the line feed after it starts another line.
  for (const [source, options, line, column] of [
    ["1\r \nb", {}, 3, 0],
    ["1\r\t\nb", {}, 3, 0],
    ["\r\u00a0\nb", {}, 3, 0],
    ["1\r/*\n*/b", {}, 3, 2],
    ["1\r\n \nb", {}, 3, 0],
    ["1\r\r\nb", {}, 3, 0],
    ["<a>\r \n<b/></a>", { jsx: true }, 3, 0],
    ["<a>x\r y\n<b/></a>", { jsx: true }, 3, 0],
  ] as const) {
    it(`Miscellaneous - loc (line feed after a carriage return) ${JSON.stringify(source)}`, () => {
      const statement = parse(source, { ...options, loc: true }).body.at(-1)!;
      const node =
        statement.type === "ExpressionStatement" &&
        statement.expression.type === "JSXElement"
          ? statement.expression.children.at(-1)!
          : statement;
      t.deepEqual(node.loc!.start, { line, column });
    });
  }

  for (const [source, line] of [
    ["tag`\\x\r`;\nb", 3],
    ["tag`\\x\\\r`;\nb", 3],
    ["tag`\\x\r\r\n`;\nb", 4],
    ["tag`\\x\r\n`;\nb", 3],
    ["tag`\\x\n`;\nb", 3],
  ] as const) {
    it(`Miscellaneous - loc (line terminator after an invalid escape) ${JSON.stringify(source)}`, () => {
      const node = parse(source, { loc: true }).body.at(-1)!;
      t.deepEqual(node.loc!.start, { line, column: 0 });
    });
  }

  it("Miscellaneous - loc (comment after a carriage return)", () => {
    const comments: { loc: unknown }[] = [];
    parse("a\r/*\n*/", {
      onComment(_type, _value, _start, _end, loc) {
        comments.push({ loc });
      },
    });
    t.deepEqual(comments, [
      { loc: { start: { line: 2, column: 0 }, end: { line: 3, column: 2 } } },
    ]);
  });
});
