import { Chars } from "../chars.ts";
import { Context } from "../common.ts";
import { Errors, type ParseError } from "../errors.ts";
import { type Parser } from "../parser/parser.ts";
import { Token } from "../token.ts";
import { advanceChar } from "./common.ts";
import { Escape, handleStringError, parseEscape } from "./string.ts";

/**
 * Scan a template section. It can start either from the quote or closing brace.
 */
export function scanTemplate(parser: Parser, context: Context): Token {
  const { index: start } = parser;
  let token: Token = Token.TemplateSpan;
  let ret: string | null = "";
  let hasCarriageReturn = false;
  parser.templateEscapeError = undefined;

  let char = advanceChar(parser);
  // Copy unchanged text in runs, as in scanString.
  let marker = parser.index;

  while (char !== Chars.Backtick) {
    if (
      char === Chars.Dollar &&
      parser.source.charCodeAt(parser.index + 1) === Chars.LeftBrace
    ) {
      advanceChar(parser); // Skip: '$'
      token = Token.TemplateContinuation;
      break;
    } else if (char === Chars.Backslash) {
      if (marker < parser.index) {
        ret += parser.source.slice(marker, parser.index);
      }
      char = advanceChar(parser);
      if (char === Chars.CarriageReturn) hasCarriageReturn = true;
      if (
        char > 0x7e &&
        char !== Chars.LineSeparator &&
        char !== Chars.ParagraphSeparator
      ) {
        ret += String.fromCodePoint(char);
      } else {
        const { index, line, column } = parser;
        const code = parseEscape(
          parser,
          context | Context.Strict,
          char,
          /* isTemplate */ 1,
        );
        if (code >= 0) {
          ret += String.fromCodePoint(code);
        } else if (code !== Escape.Empty) {
          // Keep the error for the parser, which reports it if the template is not tagged
          try {
            handleStringError(parser, code as Escape, /* isTemplate */ 1);
          } catch (error) {
            parser.templateEscapeError = error as ParseError;
          }
          // Restore before the error in parseEscape
          parser.index = index;
          parser.line = line;
          parser.column = column;
          ret = null;
          char = scanBadTemplate(parser, char, () => {
            hasCarriageReturn = true;
          });
          if (char < 0) token = Token.TemplateContinuation;
          break;
        }
      }
      marker = parser.index + 1;
    } else if (parser.index < parser.end) {
      if (char === Chars.CarriageReturn) {
        hasCarriageReturn = true;
        ret += parser.source.slice(marker, parser.index) + "\n";
        if (parser.source.charCodeAt(parser.index + 1) === Chars.LineFeed) {
          parser.currentChar = parser.source.charCodeAt(++parser.index);
        }
        marker = parser.index + 1;
        char = Chars.LineFeed;
      }

      if (
        ((char & 83) < 3 && char === Chars.LineFeed) ||
        (char ^ Chars.LineSeparator) <= 1
      ) {
        parser.column = -1;
        parser.line++;
      }
    }
    if (parser.index >= parser.end) parser.report(Errors.UnterminatedTemplate);
    char = advanceChar(parser);
  }

  advanceChar(parser); // Consume the quote or opening brace
  const end = parser.index - (token === Token.TemplateSpan ? 1 : 2);
  const tokenRaw = parser.source.slice(start + 1, end);
  if (ret !== null) {
    ret += marker === start + 1 ? tokenRaw : parser.source.slice(marker, end);
  }
  parser.tokenValue = ret;
  parser.tokenRaw = hasCarriageReturn
    ? tokenRaw.replaceAll(/\r\n?/g, "\n")
    : tokenRaw;

  return token;
}

/**
 * Scans looser template segment
 *
 * @param parser Parser state
 * @param ch Code point
 * @param onCarriageReturn Callback invoked when a carriage return character is encountered
 */
function scanBadTemplate(
  parser: Parser,
  ch: number,
  onCarriageReturn: () => void,
): number {
  while (ch !== Chars.Backtick) {
    if (ch === Chars.Backslash) {
      // The escaped character can neither end the template nor start a substitution
      ch = advanceChar(parser);
    } else if (ch === Chars.Dollar) {
      const index = parser.index + 1;
      if (
        index < parser.end &&
        parser.source.charCodeAt(index) === Chars.LeftBrace
      ) {
        parser.index = index;
        parser.column++;
        return -ch;
      }
    }

    switch (ch) {
      case Chars.CarriageReturn:
        onCarriageReturn();
        // `<CR><LF>` is one line terminator, counted at the `<LF>`
        if (parser.source.charCodeAt(parser.index + 1) !== Chars.LineFeed) {
          parser.column = -1;
          parser.line++;
        }
        break;
      case Chars.LineFeed:
      case Chars.LineSeparator:
      case Chars.ParagraphSeparator:
        parser.column = -1;
        parser.line++;
      // falls through

      default:
      // do nothing
    }
    if (parser.index >= parser.end) parser.report(Errors.UnterminatedTemplate);
    ch = advanceChar(parser);
  }

  return ch;
}

export function scanTemplateTail(parser: Parser, context: Context): Token {
  if (parser.index >= parser.end) parser.report(Errors.Unexpected);
  parser.index--;
  parser.column--;
  return scanTemplate(parser, context);
}
