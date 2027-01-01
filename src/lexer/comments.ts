import { Chars } from "../chars.ts";
import { Context, type Location } from "../common.ts";
import { Errors } from "../errors.ts";
import type * as ESTree from "../estree.ts";
import { type Parser } from "../parser/parser.ts";
import { CharFlags, CharTypes } from "./charClassifier.ts";
import {
  advanceChar,
  consumeLineFeed,
  LexerState,
  scanNewLine,
} from "./common.ts";

export const enum CommentType {
  Single,
  Multi,
  HTMLOpen,
  HTMLClose,
  HashBang,
}

const CommentTypes: ESTree.CommentType[] = [
  "SingleLine",
  "MultiLine",
  "HTMLOpen",
  "HTMLClose",
  "HashbangComment",
];

/**
 * Skips hashbang (stage 3)
 *
 * @param parser  Parser object
 */
export function skipHashBang(parser: Parser): void {
  // HashbangComment ::
  //   #!  SingleLineCommentChars_opt
  const { source } = parser;
  if (
    parser.currentChar === Chars.Hash &&
    source.charCodeAt(parser.index + 1) === Chars.Exclamation
  ) {
    advanceChar(parser);
    advanceChar(parser);
    skipSingleLineComment(
      parser,
      source,
      LexerState.None,
      CommentType.HashBang,
      parser.tokenStart,
    );
  }
}

export function skipSingleHTMLComment(
  parser: Parser,
  source: string,
  state: LexerState,
  context: Context,
  type: CommentType,
  start: Location,
): LexerState {
  if (context & Context.Module) parser.report(Errors.Unexpected);
  return skipSingleLineComment(parser, source, state, type, start);
}

/**
 * Skips single line comment
 *
 * @param parser  Parser object
 * @param state  Lexer state
 */
export function skipSingleLineComment(
  parser: Parser,
  source: string,
  state: LexerState,
  type: CommentType,
  start: Location,
): LexerState {
  const { index } = parser;
  // Each code unit in a line comment advances the column by one.
  // Commit the position once, before consuming the line terminator.
  let end = index;
  while (end < parser.end) {
    const ch = source.charCodeAt(end);
    if (
      ch === Chars.LineFeed ||
      ch === Chars.CarriageReturn ||
      ch === Chars.LineSeparator ||
      ch === Chars.ParagraphSeparator
    ) {
      break;
    }
    end++;
  }

  parser.index = end;
  parser.column += end - index;
  parser.currentChar = source.charCodeAt(end);
  parser.tokenIndex = end;
  parser.tokenLine = parser.line;
  parser.tokenColumn = parser.column;
  if (end < parser.end) {
    const isCR = parser.currentChar === Chars.CarriageReturn;
    scanNewLine(parser);
    if (isCR && parser.currentChar === Chars.LineFeed)
      parser.currentChar = source.charCodeAt(++parser.index);
  }
  if (parser.options.onComment) {
    const loc: ESTree.SourceLocation = {
      start: {
        line: start.line,
        column: start.column,
      },
      end: {
        line: parser.tokenLine,
        column: parser.tokenColumn,
      },
    };
    if (parser.options.source) loc.source = parser.options.source;
    // For Single, start before "//",
    // For HTMLOpen, start before "<!--",
    // For HTMLClose, start before "\n-->"
    parser.options.onComment(
      CommentTypes[type & 0xff],
      source.slice(index, parser.tokenIndex),
      start.index,
      parser.tokenIndex,
      loc,
    );
  }
  return state | LexerState.NewLine;
}

/**
 * Skips multiline comment
 *
 * @param parser Parser object
 * @param state Lexer state
 */
export function skipMultiLineComment(
  parser: Parser,
  source: string,
  state: LexerState,
): LexerState | void {
  const { index } = parser;
  while (parser.index < parser.end) {
    if (parser.currentChar < 0x2b) {
      let skippedOneAsterisk = false;
      while (parser.currentChar === Chars.Asterisk) {
        skippedOneAsterisk = true;
        if (advanceChar(parser) === Chars.Slash) {
          advanceChar(parser);
          if (parser.options.onComment) {
            const loc: ESTree.SourceLocation = {
              start: {
                line: parser.tokenLine,
                column: parser.tokenColumn,
              },
              end: {
                line: parser.line,
                column: parser.column,
              },
            };
            if (parser.options.source) loc.source = parser.options.source;
            parser.options.onComment(
              CommentTypes[CommentType.Multi & 0xff],
              source.slice(index, parser.index - 2),
              index - 2, // start before '/*'
              parser.index, // end after '*/'
              loc,
            );
          }
          parser.tokenIndex = parser.index;
          parser.tokenLine = parser.line;
          parser.tokenColumn = parser.column;
          return state;
        }
      }

      if (skippedOneAsterisk) {
        continue;
      }

      if (CharTypes[parser.currentChar] & CharFlags.LineTerminator) {
        state |= LexerState.NewLine;
        if (parser.currentChar === Chars.CarriageReturn) {
          scanNewLine(parser);
        } else {
          consumeLineFeed(parser);
        }
      } else {
        advanceChar(parser);
      }
    } else if ((parser.currentChar ^ Chars.LineSeparator) <= 1) {
      state |= LexerState.NewLine;
      scanNewLine(parser);
    } else {
      advanceChar(parser);
    }
  }

  parser.report(Errors.UnterminatedComment);
}
