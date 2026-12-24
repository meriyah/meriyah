import * as path from "node:path";
import run from "test262-parser-runner";
import downloadTest262 from "./download-test262.js";
import { shouldSkip, TEST262_DIRECTORY, whitelist } from "./shared.js";
import type * as Meriyah from "../src/index.ts";

async function runTest(meriyah: typeof Meriyah) {
  await downloadTest262();

  await run(
    (content: string, { sourceType }: { sourceType: "module" | "script" }) => {
      meriyah.parse(content, {
        webcompat: true,
        lexical: true,
        next: true,
        sourceType,
      });
    },
    {
      testsDirectory: TEST262_DIRECTORY,
      skip: shouldSkip,
      whitelist:
        path.sep === "/"
          ? whitelist
          : whitelist.map((file: string) => file.replaceAll("/", path.sep)),
    },
  );

  const { exitCode } = process;
  process.exitCode = 0;

  return exitCode;
}

export default runTest;
