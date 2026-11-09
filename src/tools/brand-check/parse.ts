import postcss from "postcss";

export type ParsedTheme = { light: Record<string, string>; dark: Record<string, string> };

/**
 * Reads custom properties from `:root` and `.dark`, and from scoped forms such as `:root[data-brand="x"]` and
 * `.dark:root[data-brand="x"]`. Property names are returned without the leading `--`. Throws on invalid CSS.
 */
export function parseThemeCss(css: string): ParsedTheme {
  const theme: ParsedTheme = { light: {}, dark: {} };
  postcss.parse(css).walkRules((rule) => {
    for (const selector of rule.selectors) {
      const isThemeSelector =
        selector.includes(":root") || selector.includes(".dark") || selector.includes("[data-brand");
      if (!isThemeSelector) continue;
      const target = selector.includes(".dark") ? theme.dark : theme.light;
      rule.walkDecls(/^--/, (declaration) => {
        target[declaration.prop.slice(2)] = declaration.value;
      });
    }
  });
  return theme;
}
