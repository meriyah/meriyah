import { describe, expect, test } from "bun:test";
import { isParseError, parse, type ParseError } from "../src/index.ts";

describe("ParseError", () => {
  let parseError: ParseError;

  try {
    parse("invalid code");
  } catch (error) {
    parseError = error as ParseError;
  }

  test("isParseError", () => {
    expect(isParseError(parseError)).toBe(true);
    expect(isParseError(parseError.constructor)).toBe(false);
    expect(isParseError(new Error("message"))).toBe(false);
    expect(isParseError(1)).toBe(false);
  });

  test("ParseError properties", () => {
    expect({ ...parseError, message: parseError.message })
      .toMatchInlineSnapshot(`
      {
        "description": "Unexpected token: 'identifier'",
        "end": 12,
        "loc": {
          "end": {
            "column": 12,
            "line": 1,
          },
          "start": {
            "column": 8,
            "line": 1,
          },
        },
        "message": "[1:8-1:12]: Unexpected token: 'identifier'",
        "range": [
          8,
          12,
        ],
        "start": 8,
      }
    `);
  });

  test("string that ends in a backslash at the end of the source", () => {
    for (const source of ["'\\", '"\\', "'a\\"]) {
      let error: unknown;
      try {
        parse(source);
      } catch (caught) {
        error = caught;
      }
      expect(isParseError(error)).toBe(true);
      expect(error).toMatchObject({
        description: "Unterminated string literal",
        range: [0, source.length],
      });
    }
  });

  test("deeply nested input throws a parse error instead of a stack overflow", () => {
    // A flat, long expression must keep working - only nesting recurses deeply.
    expect(parse("1" + "+1".repeat(20000)).type).toBe("Program");

    for (const [open, close] of [
      ["(", ")"],
      ["[", "]"],
    ]) {
      const source = open.repeat(100000) + "1" + close.repeat(100000);

      let error: unknown;
      try {
        parse(source);
      } catch (caught) {
        error = caught;
      }

      expect(isParseError(error)).toBe(true);
      expect(error).toMatchObject({
        description: "Not enough stack space to parse input",
      });
    }
  });

  test("`range` and `loc` are the same position", () => {
    for (const [source, range, start, end] of [
      // Identifier escape
      ["a\\u{", [1, 4], [1, 1], [1, 4]],
      ["a\\u{110000}", [1, 9], [1, 1], [1, 9]],
      // Numeric separator
      ["x = 1_;", [5, 6], [1, 5], [1, 6]],
      ["x = 1__0;", [6, 7], [1, 6], [1, 7]],
      ["x = .1_;", [6, 7], [1, 6], [1, 7]],
      ["x = .1__0;", [7, 8], [1, 7], [1, 8]],
      ["x = 0x1_;", [7, 8], [1, 7], [1, 8]],
      ["x = 0o7_;", [7, 8], [1, 7], [1, 8]],
      ["x = 0b1_;", [7, 8], [1, 7], [1, 8]],
      ["x = 0x1_n;", [7, 8], [1, 7], [1, 8]],
      ["x = 0x1__0;", [8, 9], [1, 8], [1, 9]],
      ["x = 0b_1;", [6, 7], [1, 6], [1, 7]],
      ["x;\ny = 0o7_;", [10, 11], [2, 7], [2, 8]],
      ["x = 0_1;", [5, 6], [1, 5], [1, 6]],
      ["x = 08_1;", [6, 7], [1, 6], [1, 7]],
      ["x = 07_1;", [6, 7], [1, 6], [1, 7]],
      ["x = 0778_1;", [8, 9], [1, 8], [1, 9]],
      // Line terminator in a regular expression
      ["x = /ab\n/;", [4, 7], [1, 4], [1, 7]],
      ["x = /ab\r\n/;", [4, 7], [1, 4], [1, 7]],
      // End of the source after a line terminator
      ["x(a\n", [3, 4], [1, 3], [2, 0]],
      ["x(a\r\n", [3, 5], [1, 3], [2, 0]],
    ] as const) {
      let error: unknown;
      try {
        parse(source);
      } catch (caught) {
        error = caught;
      }
      expect(error).toMatchObject({
        range,
        loc: {
          start: { line: start[0], column: start[1] },
          end: { line: end[0], column: end[1] },
        },
      });
    }
  });

  test("deeply nested code that runs out of stack", () => {
    const depth = 100_000;
    for (const [source, sourceType] of [
      ["(".repeat(depth) + "1" + ")".repeat(depth), "script"],
      ["[".repeat(depth) + "]".repeat(depth), "script"],
      ["{".repeat(depth) + "}".repeat(depth), "script"],
      ["a(".repeat(depth) + ")".repeat(depth), "module"],
    ] as const) {
      let error: unknown;
      try {
        parse(source, { sourceType });
      } catch (caught) {
        error = caught;
      }
      expect(isParseError(error)).toBe(true);
      const { description, range } = error as ParseError;
      expect(description).toBe("Not enough stack space to parse input");
      expect(range[0]).toBeGreaterThan(0);
      expect(range[1]).toBeLessThan(source.length);
    }
  });
});
