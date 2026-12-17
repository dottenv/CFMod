import cfTheme from "./tailwind.theme.mjs";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  presets: [{ theme: { extend: cfTheme } }],
  theme: {
    extend: {
      colors: {
        cf: {
          "primary-dark": "var(--cf-primary-dark)",
          "primary-soft": "var(--cf-primary-soft)",
          "on-primary": "var(--cf-text-on-primary)",
          "border-soft": "var(--cf-border-soft)",
          "input-border": "var(--cf-input-border)",
          "warn-bg": "var(--cf-warn-bg)",
          "err-bg": "var(--cf-err-bg)",
          "ok-bg": "var(--cf-ok-bg)",
          "info-bg": "var(--cf-info-bg)",
          "soft-2": "var(--cf-soft-2)",
          overlay: "var(--cf-overlay)",
          live: "var(--cf-live)",
          "live-busy": "var(--cf-live-busy)",
          "glass-strong": "var(--cf-glass-strong)",
          "glass-border": "var(--cf-glass-border)",
          "glass-line": "var(--cf-glass-line)",
          "text-2": "var(--cf-text-2)",
          "text-3": "var(--cf-text-3)",
          "card-solid": "var(--cf-card-solid)"
        }
      },
      boxShadow: {
        "cf-drawer": "var(--cf-shadow-drawer)"
      }
    }
  },
  plugins: []
};
