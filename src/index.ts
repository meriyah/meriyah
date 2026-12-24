import { type Program } from "./estree.ts";
import { type Options } from "./options.ts";
import { parseSource } from "./parser.ts";

/**
 * Parse a module or a script, optionally with various options.
 */
export function parse(source: string, options?: Options): Program {
  return parseSource(source, options);
}

export { type Options } from "./options.ts";
export type * as ESTree from "./estree.ts";
export { isParseError, type ParseError } from "./errors.ts";
