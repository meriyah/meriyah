import type { KnipConfig } from "knip";

const config: KnipConfig = {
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
