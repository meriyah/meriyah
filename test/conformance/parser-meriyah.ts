import type * as ESTree from "../../src/estree.ts";
import * as meriyah from "../../src/index.ts";

export type MeriyahAstWithComments = ESTree.Program & {
  comments: ESTree.Comment[];
};

function parseMeriyah(
  text: string,
  options?: Omit<meriyah.Options, "OnComment">,
) {
  const comments: ESTree.Comment[] = [];
  const ast = meriyah.parse(text, {
    webcompat: true,
    lexical: true,
    next: true,
    ranges: true,
    loc: true,
    raw: true,
    preserveParens: true,
    jsx: false,
    ...options,
    onComment: comments,
  });

  return { ...ast, comments };
}

export { parseMeriyah };
