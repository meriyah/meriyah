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

  const imports = { sourceType: "module", next: true, lexical: true } as const;
  const jsx = { jsx: true };
  for (const [options, source, description, range] of [
    // The local name is `source` in a default import and `from` in the source phase import below.
    [
      imports,
      'let source; import source from "m";',
      "Duplicate binding 'source'",
      [19, 25],
    ],
    [
      imports,
      'let source; import source, { x } from "m";',
      "Duplicate binding 'source'",
      [19, 25],
    ],
    [
      imports,
      'let from; import source from from "m";',
      "Duplicate binding 'from'",
      [24, 28],
    ],
    [
      imports,
      "import source from 0;",
      "Import source must be string",
      [19, 20],
    ],
    [jsx, "<>text</div>", "Expected '>'", [8, 11]],
    [jsx, "<input value={name disabled />", "Expected '}'", [19, 27]],
    [jsx, "<div>{name;}</div>", "Expected '}'", [10, 11]],
    [jsx, "<div>{...items;}</div>", "Expected '}'", [14, 15]],
  ] as const) {
    test(`reports ${description} at the unexpected token in ${source}`, () => {
      let error: unknown;
      try {
        parse(source, options);
      } catch (caught) {
        error = caught;
      }
      expect(isParseError(error)).toBe(true);
      expect(error).toMatchObject({ description, range });
    });
  }

  test("`range` and `loc` are the same position", () => {
    for (const [source, range, start, end] of [
      // Identifier escape
      ["a\\u{", [1, 4], [1, 1], [1, 4]],
      ["a\\u{110000}", [1, 9], [1, 1], [1, 9]],
      // Numeric separator
      ["x = 1_;", [6, 7], [1, 6], [1, 7]],
      ["x = 1__0;", [6, 7], [1, 6], [1, 7]],
      ["x = .1_;", [7, 8], [1, 7], [1, 8]],
      ["x = .1__0;", [7, 8], [1, 7], [1, 8]],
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
});
