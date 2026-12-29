import { Chars } from "../chars.ts";
import { Context } from "../common.ts";
import { Errors, ParseError } from "../errors.ts";
import { type Parser } from "../parser/parser.ts";
import {
  descKeywordTable,
  maxKeywordLength,
  minKeywordLength,
  Token,
} from "./../token.ts";
import {
  CharFlags,
  CharTypes,
  isIdentifierPart,
  isIdentifierStart,
  isIdPart,
} from "./charClassifier.ts";
import { advanceChar, consumePossibleSurrogatePair, toHex } from "./common.ts";

/**
 * Scans identifier
 * For identifier doesn't start with unicode escape, but might contain
 * unicode escape after the start.
 *
 * @param parser  Parser object
 * @param context Context masks
 */
export function scanIdentifier(
  parser: Parser,
  context: Context,
  isValidAsKeyword: 0 | 1,
): Token {
  while (isIdPart[advanceChar(parser)]);
  parser.tokenValue = parser.source.slice(parser.tokenIndex, parser.index);

  if (parser.currentChar === Chars.Backslash || parser.currentChar > 0x7e) {
    return scanIdentifierSlowCase(parser, context, 0, isValidAsKeyword);
  }

  // An identifier shorter or longer than every `descKeywordTable` entry cannot
  // be a keyword and can skip the lookup. Same bound as the escaped path below.
  const length = parser.index - parser.tokenIndex;
  if (length < minKeywordLength || length > maxKeywordLength)
    return Token.Identifier;

  return descKeywordTable.get(parser.tokenValue) ?? Token.Identifier;
}

/**
 * Scans unicode identifier
 * For identifier starts with unicode escape.
 *
 * @param parser  Parser object
 * @param context Context masks
 */
export function scanUnicodeIdentifier(parser: Parser, context: Context): Token {
  const cookedChar = scanIdentifierUnicodeEscape(parser);
  if (!isIdentifierStart(cookedChar))
    parser.report(Errors.InvalidUnicodeEscapeSequence);
  parser.tokenValue = String.fromCodePoint(cookedChar);
  return scanIdentifierSlowCase(
    parser,
    context,
    /* hasEscape */ 1,
    CharTypes[cookedChar] & CharFlags.KeywordCandidate,
  );
}

/**
 * Scans identifier slow case
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param hasEscape True if contains a unicode sequence
 * @param isValidAsKeyword
 */
export function scanIdentifierSlowCase(
  parser: Parser,
  context: Context,
  hasEscape: 0 | 1,
  isValidAsKeyword: number,
): Token {
  let start = parser.index;

  while (parser.index < parser.end) {
    if (parser.currentChar === Chars.Backslash) {
      parser.tokenValue += parser.source.slice(start, parser.index);
      hasEscape = 1;
      const code = scanIdentifierUnicodeEscape(parser);
      if (!isIdentifierPart(code))
        parser.report(Errors.InvalidUnicodeEscapeSequence);
      isValidAsKeyword =
        isValidAsKeyword && CharTypes[code] & CharFlags.KeywordCandidate;
      parser.tokenValue += String.fromCodePoint(code);
      start = parser.index;
    } else {
      const merged = consumePossibleSurrogatePair(parser);
      if (merged > 0) {
        if (!isIdentifierPart(merged)) {
          parser.report(Errors.IllegalCharacter, String.fromCodePoint(merged));
        }
        parser.currentChar = merged;
        parser.index++;
        parser.column++;
      } else if (!isIdentifierPart(parser.currentChar)) {
        // Stop
        break;
      }
      advanceChar(parser);
    }
  }

  if (parser.index <= parser.end) {
    parser.tokenValue += parser.source.slice(start, parser.index);
  }

  const { length } = parser.tokenValue;
  if (
    isValidAsKeyword &&
    length >= minKeywordLength &&
    length <= maxKeywordLength
  ) {
    return hasEscape
      ? getEscapedWordToken(context, parser.tokenValue)
      : (descKeywordTable.get(parser.tokenValue) ?? Token.Identifier);
  }
  return Token.Identifier | (hasEscape ? Token.IsEscaped : 0);
}

function getEscapedWordToken(context: Context, word: string): Token {
  const token = descKeywordTable.get(word);
  if (token === void 0) return Token.Identifier | Token.IsEscaped;

  // `eval` and `arguments` are identifiers, but keep their flag for the strict mode checks
  if ((token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments)
    return token | Token.IsEscaped;

  if (token === Token.AwaitKeyword) {
    // await is only reserved word in async functions or modules
    if ((context & (Context.Module | Context.InAwaitContext)) === 0) {
      return token | Token.IsEscaped;
    }
    return Token.EscapedReserved;
  }

  if (context & Context.Strict) {
    if (token === Token.StaticKeyword) {
      return Token.EscapedFutureReserved;
    }
    if ((token & Token.FutureReserved) === Token.FutureReserved) {
      return Token.EscapedFutureReserved;
    }
    if ((token & Token.Reserved) === Token.Reserved) {
      if (
        context & Context.AllowEscapedKeyword &&
        (context & Context.InGlobal) === 0
      ) {
        return token | Token.IsEscaped;
      } else {
        return Token.EscapedReserved;
      }
    }
    return Token.AnyIdentifier | Token.IsEscaped;
  }
  if (
    context & Context.AllowEscapedKeyword &&
    (context & Context.InGlobal) === 0 &&
    (token & Token.Reserved) === Token.Reserved
  ) {
    return token | Token.IsEscaped;
  }
  if (token === Token.YieldKeyword) {
    return context & Context.AllowEscapedKeyword
      ? Token.AnyIdentifier | Token.IsEscaped
      : context & Context.InYieldContext
        ? Token.EscapedReserved
        : token | Token.IsEscaped;
  }

  // async is not reserved; it can be used as a variable name
  // or statement label without restriction
  if (token === Token.AsyncKeyword) {
    // Escaped "async" such as \u0061sync can only be identifier
    // not as "async" keyword
    return Token.AnyIdentifier | Token.IsEscaped;
  }
  if ((token & Token.FutureReserved) === Token.FutureReserved) {
    // In non-strict mode, future reserved can be identifier.
    return token | Token.Contextual | Token.IsEscaped;
  }
  if ((token & Token.Reserved) === Token.Reserved) {
    return Token.EscapedReserved;
  }
  // Contextual keywords such as `get` or `of` are plain identifiers when escaped
  return Token.AnyIdentifier | Token.IsEscaped;
}

/**
 * Classifies an escaped word again. The first token after a directive or a function
 * is scanned before the context that it belongs to is known.
 */
export function rescanEscapedWord(parser: Parser, context: Context): void {
  if (parser.getToken() & Token.IsEscaped) {
    parser.setToken(getEscapedWordToken(context, parser.tokenValue), true);
  }
}

/**
 * Scans private name
 *
 * @param parser  Parser object
 */
export function scanPrivateIdentifier(parser: Parser): Token {
  let char = advanceChar(parser);
  // When nextChar is Backslash "\", it's
  // #\uXXXX unicode escaped private identifier.
  // Unicode escape is scanned next.
  if (char === Chars.Backslash) return Token.PrivateField;

  const merged = consumePossibleSurrogatePair(parser);
  if (merged) char = merged;
  if (!isIdentifierStart(char)) parser.report(Errors.MissingPrivateIdentifier);

  return Token.PrivateField;
}

/**
 * Scans unicode identifier
 *
 * @param parser  Parser object
 */
function scanIdentifierUnicodeEscape(parser: Parser): number {
  // Check for Unicode escape of the form '\uXXXX'
  // and return code point value if valid Unicode escape is found.
  if (parser.source.charCodeAt(parser.index + 1) !== Chars.LowerU) {
    parser.report(Errors.InvalidUnicodeEscapeSequence);
  }
  parser.currentChar = parser.source.charCodeAt((parser.index += 2));
  parser.column += 2;
  return scanUnicodeEscape(parser);
}

/**
 * Scans unicode escape value
 *
 * @param parser  Parser object
 */
function scanUnicodeEscape(parser: Parser): number {
  // Accept both \uXXXX and \u{XXXXXX}
  let codePoint = 0;
  const char = parser.currentChar;
  // First handle a delimited Unicode escape, e.g. \u{1F4A9}
  if (char === Chars.LeftBrace) {
    // Start of the escape, before `\u`
    const start = {
      index: parser.index - 2,
      line: parser.line,
      column: parser.column - 2,
    };
    while (CharTypes[advanceChar(parser)] & CharFlags.Hex) {
      codePoint = (codePoint << 4) | toHex(parser.currentChar);
      if (codePoint > Chars.NonBMPMax)
        throw new ParseError(
          start,
          parser.currentLocation,
          Errors.UnicodeOverflow,
        );
    }

    // At least 4 characters have to be read
    if ((parser.currentChar as number) !== Chars.RightBrace) {
      throw new ParseError(
        start,
        parser.currentLocation,
        Errors.InvalidHexEscapeSequence,
      );
    }
    advanceChar(parser); // consumes '}'
    return codePoint;
  }

  if ((CharTypes[char] & CharFlags.Hex) === 0)
    parser.report(Errors.InvalidHexEscapeSequence); // first one is mandatory

  const char2 = parser.source.charCodeAt(parser.index + 1);
  if ((CharTypes[char2] & CharFlags.Hex) === 0)
    parser.report(Errors.InvalidHexEscapeSequence);
  const char3 = parser.source.charCodeAt(parser.index + 2);
  if ((CharTypes[char3] & CharFlags.Hex) === 0)
    parser.report(Errors.InvalidHexEscapeSequence);
  const char4 = parser.source.charCodeAt(parser.index + 3);
  if ((CharTypes[char4] & CharFlags.Hex) === 0)
    parser.report(Errors.InvalidHexEscapeSequence);

  codePoint =
    (toHex(char) << 12) |
    (toHex(char2) << 8) |
    (toHex(char3) << 4) |
    toHex(char4);

  parser.currentChar = parser.source.charCodeAt((parser.index += 4));
  parser.column += 4;
  return codePoint;
}
