## License

Meriyah project is under ISC license, which is very similar to MIT license but shorter.

## Bun toolchain

Since v8.0.0, meriyah adopted full [Bun](https://bun.sh) toolchain, replaced typescript, rollup, eslint, prettier, and vitest.

Although meriyah is tested and built with Bun, the shipped npm package can be consumed in any runtime: Nodejs, Deno, Bun or any
modern browser.

Please follow Bun official website to install Bun in your environment.

Bun is also added in package.json's devDependencies and used in scripts. This made sure that even under Nodejs environment, "npm build" would still invoke Bun for the work.

## Linter and code formatter

Lint and format check is done by Bun's linter `bun lint` and Bun's formatter `bun fmt`. They are invoked in "check" script in package.json scripts section.

```bash
bun check # or bun run check
# "npm run check" also works
```

Note the script name is "check", not the usual name "lint", this is to avoid "bun lint" to get expanded every time when users really want to call internal Bun linter directly.

Automatic linting and formatting fix is done by:

```bash
bun check:fix # or bun run check:fix
# "npm run check:fix" also works
```

## Unit tests

```bash
bun test # or bun run test
# "npm test" also works
```

When [snapshots](https://bun.com/docs/test/snapshots) need to change, run:

```bash
bun test:update-snapshots # or bun run test:update-snapshots
# "npm run test:update-snapshots" also works.
```

Then commit all changed snapshots files.

### conformance tests

Conformance tests are in folder test/conformance/, notably the full test262 suite.

To run test individually

```bash
bun test ./test/conformance/test262-parser.test.ts
```

The above way also can be applied to any single `.test.ts` file in test/ folder.

If a bug fix reduced the size of test262/whitelist.txt, run:

```bash
bun generate-test262-whitelist
# "npm run generate-test262-whitelist" also works.
```

To update the whitelist file.

## Build

Normally contributors do not need to run this manually.

```bash
bun run build
# "npm run build" also works.
```

It will build `meriyah.mjs`, `meriyah.min.mjs`, and many `meriyah.d.mts` files in `dist/` folder. Note Bun doesn't bundle type definition yet, but those individual type definition files in `dist/src/` still work as expected.

## Version release

New version release is semi-automatic. First an admin gets latest "main" branch in her/his local computer, then manually run `npm version patch` or `npm version minor` or `npm version major`. Note we didn't use semantic-release to automate this part. Admin needs to pick correctly from patch/minor/major release.

The preversion, version, and postversion scripts in package.json will test, build, update change log, then tag and push up to GitHub. Note this doesn't publish the package locally.

Our GitHub "Publish" workflow, defined by `.github/workflows/publish.yml`, then publishes the new version to npmjs.com.

A new entry in GitHub releases needs to be created manually.
