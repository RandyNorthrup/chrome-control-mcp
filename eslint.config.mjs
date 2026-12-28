import js from "@eslint/js";
import globals from "globals";

const strictRules = {
  "array-callback-return": [
    "error",
    { allowImplicit: false, checkForEach: true },
  ],
  curly: ["error", "all"],
  "default-case-last": "error",
  eqeqeq: ["error", "always", { null: "ignore" }],
  "no-constructor-return": "error",
  "no-duplicate-imports": "error",
  "no-eval": "error",
  "no-extend-native": "error",
  "no-implicit-coercion": "error",
  "no-implied-eval": "error",
  "no-new-func": "error",
  "no-promise-executor-return": "error",
  "no-proto": "error",
  "no-return-assign": ["error", "always"],
  "no-script-url": "error",
  "no-self-compare": "error",
  "no-sequences": "error",
  "no-shadow": "error",
  "no-template-curly-in-string": "error",
  "no-throw-literal": "error",
  "no-unmodified-loop-condition": "error",
  "no-unreachable-loop": "error",
  "no-unused-expressions": "error",
  "no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      caughtErrors: "all",
      caughtErrorsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
    },
  ],
  "no-var": "error",
  "object-shorthand": "error",
  "prefer-const": "error",
  "prefer-promise-reject-errors": "error",
  radix: "error",
};

export default [
  {
    ignores: [
      "browser/extension/vendor/**",
      "build*/**",
      // The browser the live suites download on demand. CI never sees it -- the
      // lint job installs no Chrome -- so only a local run trips over its
      // bundled resource scripts.
      ".chrome-for-testing/**",
      "coverage/**",
      "dist/**",
      "**/node_modules/**",
      "release/**",
      "vscode/bin/**",
      "vscode/out/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["browser/extension/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      globals: {
        ...globals.browser,
        ...globals.webextensions,
      },
      sourceType: "script",
    },
    rules: {
      ...strictRules,
      // Native-host connection state is useful in chrome://extensions diagnostics.
      "no-console": ["error", { allow: ["error", "info", "warn"] }],
    },
  },
  {
    files: ["browser/extension/background.js", "browser/extension/lib/**/*.js"],
    languageOptions: {
      sourceType: "module",
    },
  },
  {
    files: ["**/*.mjs", "tests/**/*.js", "eslint.config.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      globals: globals.node,
      sourceType: "module",
    },
    rules: strictRules,
  },
  {
    // Unit tests that explicitly compile serialized page-injected worker helpers
    // via `new Function(...)` or test `javascript:` URL refusal.
    files: [
      "tests/test_browser_extension_pure.mjs",
      "tests/test_browser_extension_uploads.mjs",
      "tests/fuzz_browser_extension.js",
    ],
    rules: {
      "no-new-func": "off",
      "no-script-url": "off",
    },
  },
];
