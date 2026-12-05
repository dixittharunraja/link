import js from "@eslint/js";
import tseslint from "typescript-eslint";
import unusedImports from "eslint-plugin-unused-imports";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

// Every word the user reads goes through t() so it can be translated. This rule flags words written straight
// into JSX: text children, string literals in {...} children, and the user-facing attributes below. Text made
// only of punctuation, digits and symbols ("·", "%", "×", "→", "4K") has no letters to translate and passes.
const USER_FACING_ATTRIBUTES = new Set([
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "title",
  "placeholder",
  "alt",
]);
// Two or more letters in a row: a lone letter is a key cap or unit symbol ("A", "x"), not a word.
// URLs and URL schemes ("http://") are addresses, not words.
const HAS_WORD = { test: (text) => /\p{L}{2,}/u.test(text) && !/^\s*[a-z][a-z0-9+.-]*:\/\/\S*\s*$/i.test(text) };

/** The string pieces an expression can evaluate to, looking through ternaries and && / ||. */
function literalStrings(node) {
  if (!node) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [{ node, text: node.value }] : [];
    case "TemplateLiteral":
      return node.quasis.map((q) => ({ node: q, text: q.value.cooked ?? "" }));
    case "ConditionalExpression":
      return [...literalStrings(node.consequent), ...literalStrings(node.alternate)];
    case "LogicalExpression":
      return [...literalStrings(node.left), ...literalStrings(node.right)];
    default:
      return [];
  }
}

const noLiteralUiText = {
  meta: {
    type: "problem",
    docs: { description: "Disallow untranslated text in JSX and in user-facing attributes" },
    messages: { literal: 'Untranslated text "{{text}}": move it to an i18n catalog and use t().' },
    schema: [],
  },
  create(context) {
    const report = (node, text) =>
      context.report({ node, messageId: "literal", data: { text: text.trim().slice(0, 40) } });
    const checkExpression = (expression) => {
      for (const piece of literalStrings(expression)) {
        if (HAS_WORD.test(piece.text)) report(piece.node, piece.text);
      }
    };
    return {
      JSXText(node) {
        if (HAS_WORD.test(node.value)) report(node, node.value);
      },
      JSXExpressionContainer(node) {
        if (node.parent.type === "JSXElement" || node.parent.type === "JSXFragment") checkExpression(node.expression);
      },
      JSXAttribute(node) {
        const name = node.name.type === "JSXIdentifier" ? node.name.name : "";
        if (!USER_FACING_ATTRIBUTES.has(name) || !node.value) return;
        if (node.value.type === "Literal") checkExpression(node.value);
        else if (node.value.type === "JSXExpressionContainer") checkExpression(node.value.expression);
      },
    };
  },
};

// The same rule for plain .ts modules (hooks, utils, bridges), where there is no JSX to inspect: text that is
// handed to a display sink (an info dialog, a toast, an error setter, a modal) must come from t(). Other
// strings (log lines, error codes matched against native code, keys) are not UI and are left alone.
const DISPLAY_SINKS = /^(showInfo|addToast|toast|setErrorw*|setActiveModal|setModal|setNotice|setStatusMessage)$/;
const DISPLAY_PROPERTIES = new Set(["title", "message", "body", "label", "text", "confirmLabel", "cancelLabel"]);
const noLiteralUiTextTs = {
  meta: {
    type: "problem",
    docs: { description: "Disallow untranslated text passed to display sinks in .ts modules" },
    messages: { literal: 'Untranslated text "{{text}}": move it to an i18n catalog and use t().' },
    schema: [],
  },
  create(context) {
    const report = (node, text) =>
      context.report({ node, messageId: "literal", data: { text: text.trim().slice(0, 40) } });
    const check = (expression) => {
      for (const piece of literalStrings(expression)) {
        if (HAS_WORD.test(piece.text)) report(piece.node, piece.text);
      }
    };
    const sinkName = (callee) => {
      if (callee.type === "Identifier") return callee.name;
      if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier") {
        // toast.error(...), toast.info(...)
        return callee.object.type === "Identifier" && callee.object.name === "toast" ? "toast" : callee.property.name;
      }
      return "";
    };
    return {
      CallExpression(node) {
        if (!DISPLAY_SINKS.test(sinkName(node.callee))) return;
        for (const arg of node.arguments) {
          if (arg.type === "ObjectExpression") {
            for (const prop of arg.properties) {
              if (prop.type !== "Property" || prop.computed) continue;
              const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.value;
              if (DISPLAY_PROPERTIES.has(key)) check(prop.value);
            }
          } else {
            check(arg);
          }
        }
      },
    };
  },
};

export default tseslint.config(
  {
    ignores: ["dist/**", "dist_electron/**", "android/**", "src-tauri/**", "node_modules/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      "unused-imports": unusedImports,
      "react-hooks": reactHooks,
    },
    rules: {
      "unused-imports/no-unused-imports": "error",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-declaration-merging": "off",
      "@typescript-eslint/no-require-imports": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "unused-imports/no-unused-vars": [
        "error",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // A promise nobody waits on loses its rejection: the user never hears that the action failed. Each call
    // either handles its failure, or says with `void` (it reports its own) or `.catch(() => {})` (harmless) why not.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/**/*.test.{ts,tsx}", "src/test/**"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["src/**/*.test.tsx", "src/test/**"],
    plugins: { link: { rules: { "no-literal-ui-text": noLiteralUiText } } },
    rules: { "link/no-literal-ui-text": "error" },
  },
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/test/**", "src/i18n/**"],
    plugins: { link: { rules: { "no-literal-ui-text": noLiteralUiTextTs } } },
    rules: { "link/no-literal-ui-text": "error" },
  }
);
