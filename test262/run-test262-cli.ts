#!/usr/bin/env node
import * as meriyah from "../src/index.ts";
import runTest from "./run-test262.ts";

await runTest(meriyah);
