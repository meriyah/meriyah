import * as baseline from "meriyah-baseline";
import * as current from "../src/index.ts";
import { Bench } from "tinybench";
import prettyBytes from "pretty-bytes";
import fs from "node:fs";
import * as acorn from "acorn";

await import("../scripts/build.ts");
const bundled = (await import(
  new URL("../dist/meriyah.mjs", import.meta.url).href
)) as typeof current;

const cacheDirectory = new URL("../.cache/benchmark/", import.meta.url);

for (const { name, url } of [
  {
    name: "jQuery v4.0.0",
    url: "https://unpkg.com/jquery@4.0.0/dist/jquery.js",
  },
  {
    name: "React v19.2.8",
    url: "https://unpkg.com/react@19.2.8/cjs/react.development.js",
  },
  {
    name: "TypeScript v6.0.3",
    url: "https://unpkg.com/typescript@6.0.3/lib/typescript.js",
  },
]) {
  const code = await downloadFixture(new URL(url));
  const bench = new Bench({ name });

  for (const { name, parse } of [
    { name: "baseline", parse: (text: string) => baseline.parse(text) },
    { name: "current", parse: (text: string) => current.parse(text) },
    { name: "current (bundled)", parse: (text: string) => bundled.parse(text) },
    {
      name: "acorn",
      parse: (text: string) => acorn.parse(text, { ecmaVersion: "latest" }),
    },
  ]) {
    bench.add(name, () => {
      parse(code);
    });
  }

  await bench.run();
  console.log(`${name} (${prettyBytes(code.length)})`);
  console.table(bench.table());
}

function hash(string: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(string);
  return hasher.digest("hex").slice(0, 7);
}

async function downloadFixture(url: URL) {
  const basename = `${hash(url.href)}-${url.pathname.split("/").at(-1)}`;
  const cacheFile = new URL(basename, cacheDirectory);

  if (fs.existsSync(cacheFile)) {
    return fs.promises.readFile(cacheFile, "utf8");
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Fetch '${url}' failed.`);
  }

  const text = await response.text();

  await fs.promises.mkdir(cacheDirectory, { recursive: true });
  await fs.promises.writeFile(cacheFile, text);

  return text;
}
