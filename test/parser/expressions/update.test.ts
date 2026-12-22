import { describe } from "bun:test";
import { fail, pass } from "../../test-utils.ts";

describe("Expressions - Update", () => {
  fail("Expressions - Update (fail)", [
    "foo\n++",
    "if (foo\n++);",
    "++[]",
    "++([])",
    "(++[])",
    "++[a]",
    "[a]++",
    "[]++",
    "--{x}",
    "x = ++{}",
    "x = [a]--",
    "({x}--)",
    "[[a]++]",
    "[{a}--]",
    "[...[a]++]",
    "({a: [b]++})",
    "({a: {b}--})",
    "({...[a]++})",
    "x = [[a]--]",
    "f(...[a]++)",
  ]);
  pass("Expressions - Update (pass)", [
    "foo\n++\nbar",
    "++\nfoo;",
    "foo\n++bar",
    "++\nfoo;",
    '"foo"\n++bar',
    "+a++ / 1",
    "a=b\n++c",
    "a,b\n++c",
    "a++\nb",
    "a\n++\nb",
    "a.a--",
    "++a.a",
    "foo\n++bar",
    "--a.a",
    "++foo",
    "bar++",
  ]);
});
