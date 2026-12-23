import type { KnipConfig } from "knip";

const config: KnipConfig = {
  // Remove the `entry` when knip>6.57.0 released
  // https://github.com/meriyah/meriyah/pull/809#issuecomment-7982947251
  // https://github.com/webpro-nl/knip/commit/cf85c6259fea7e7a204b82600624d7df2e1a0e1f
  entry: ["src/meriyah.ts"],
  project: ["src/**/*.ts", "{scripts,test262,test}/**"],
  ignore: ["{scripts,test262}/**/*.d.mts"],
  ignoreDependencies: ["@unicode/unicode-*", "@types/*"],
  ignoreFiles: ["test/estree-compat.ts"],
  ignoreBinaries: ["lint"],
  rules: {
    enumMembers: "off",
  },
};

export default config;
