import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";

describe("Miscellaneous - oninsertedSemicolon", () => {
  it("invokes the callback when automatic semicolon insertion occurs", () => {
    const semicolons: number[] = [];
    const lines = ['"use strict"', "self.a;", "self.b"];
    const input = lines.join("\n");
    parseSource(input, {
      onInsertedSemicolon: (pos) => semicolons.push(pos),
    });
    t.deepEqual(semicolons, [lines[0].length, input.length]);
  });

  it("reports the inserted semicolon after a do-while statement", () => {
    const statement = "do {} while (false)";

    for (const suffix of ["", "\nfoo();", " foo();", " /* comment */ foo();"]) {
      const semicolons: number[] = [];
      parseSource(statement + suffix, {
        onInsertedSemicolon: (pos) => semicolons.push(pos),
      });
      t.deepEqual(semicolons, [statement.length]);
    }
  });

  it("does not report an explicit do-while semicolon", () => {
    const semicolons: number[] = [];
    parseSource("do {} while (false); foo();", {
      onInsertedSemicolon: (pos) => semicolons.push(pos),
    });
    t.deepEqual(semicolons, []);
  });
});
