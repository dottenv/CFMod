/** Local Tailwind preset: values reference cf-* tokens only. */
export const cfTheme = {
  colors: {
    cf: {
      text: "var(--cf-text)",
      muted: "var(--cf-muted)",
      "muted-2": "var(--cf-muted-2)",
      "sidebar-bg": "var(--cf-sidebar-bg)",
      border: "var(--cf-border)",
      primary: "var(--cf-primary)",
      primaryDark: "var(--cf-primary-dark)",
      primarySoft: "var(--cf-primary-soft)",
      accent: "var(--cf-accent)",
      ok: "var(--cf-ok)",
      err: "var(--cf-err)",
      warn: "var(--cf-warn)",
      soft: "var(--cf-soft)",
      surface: "var(--cf-surface)",
      card: "var(--cf-card)",
      bg: "var(--cf-bg)",
      glass: "var(--cf-glass)"
    }
  },
  spacing: {
    "cf-1": "var(--cf-space-1)",
    "cf-2": "var(--cf-space-2)",
    "cf-3": "var(--cf-space-3)",
    "cf-4": "var(--cf-space-4)",
    "cf-5": "var(--cf-space-5)",
    "cf-6": "var(--cf-space-6)",
    "cf-8": "var(--cf-space-8)"
  },
  borderRadius: {
    "cf-sm": "var(--cf-radius-sm)",
    cf: "var(--cf-radius)",
    "cf-lg": "var(--cf-radius-lg)",
    "cf-xl": "var(--cf-radius-xl)",
    "cf-pill": "var(--cf-radius-pill)"
  },
  boxShadow: {
    "cf-1": "var(--cf-shadow-1)",
    "cf-2": "var(--cf-shadow-2)",
    "cf-3": "var(--cf-shadow-3)",
    "cf-focus": "var(--cf-shadow-focus)"
  }
};

export default cfTheme;
