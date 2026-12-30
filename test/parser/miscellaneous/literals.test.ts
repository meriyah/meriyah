import * as t from "node:assert/strict";
import { describe, it } from "bun:test";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Miscellaneous - Literal", () => {
  for (const text of [
    String.raw`('\u{0000000000F8}')`,
    String.raw`('\u{00F8}')`,
    String.raw`('\7a')`,
    String.raw`('\5a')`,
    String.raw`('\2111')`,
    String.raw`('\1')`,
    "('\u202a')",
    "('\\\u2028')",
    "('\\\n')",
    String.raw`("\\\"")`,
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

  for (const text of [
    String.raw`'use strict'; ('\1')`,
    String.raw`'use strict'; ('\4')`,
    String.raw`'use strict'; ('\11')`,
    String.raw`'use strict'; ('\000')`,
    String.raw`'use strict'; ('\00')`,
    String.raw`'use strict'; ('\123')`,
    String.raw`('\x')`,
    '(")',
    String.raw`\0009`,
    String.raw`("\u{FFFFFFF}")`,
    "'",
    "(')",
    "('\n')",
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

  pass("Miscellaneous - Literal (pass)", [
    String.raw`('\\\'')`,
    '("x")',
    String.raw`('\0')`,
    String.raw`('\7a')`,
  ]);

  // Legacy octal integer literals and decimal integer literals with a leading zero
  fail("Miscellaneous - Literal, leading zero in strict mode (fail)", [
    '"use strict"; 01',
    '"use strict"; 0777',
    '"use strict"; 01n',
    '"use strict"; 08',
    '"use strict"; 0789',
    '"use strict"; 09.5',
    '"use strict"; 08e1',
    "class C { 08() {} }",
    "function f() { 'use strict'; x = 019; }",
    { code: "export default 07;", options: { sourceType: "module" } },
    { code: "x = 09;", options: { impliedStrict: true } },
  ]);
});
