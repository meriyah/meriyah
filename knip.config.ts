import type { KnipConfig } from "knip";

const config: KnipConfig = {
  project: ["src/**/*.ts", "{scripts,test262,test}/**"],
  ignoreDependencies: ["@unicode/unicode-*", "@types/*"],
  ignoreFiles: ["test/estree-compat.ts"],
  rules: {
    enumMembers: "off",
  },
};

export default config;
