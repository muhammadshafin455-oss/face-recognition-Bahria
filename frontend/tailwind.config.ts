import type { Config } from "tailwindcss";

const token = (name: string) => `rgb(var(--color-${name}) / <alpha-value>)`;

export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: token("canvas"),
        sidebar: token("sidebar"),
        surface: { DEFAULT: token("surface"), raised: token("surface-raised") },
        border: token("border"),
        brand: {
          DEFAULT: token("brand"),
          hover: token("brand-hover"),
          soft: token("brand-soft"),
          text: token("brand-text"),
        },
        text: { DEFAULT: token("text"), secondary: token("text-secondary"), muted: token("text-muted") },
        success: token("success"),
        warning: token("warning"),
        danger: token("danger"),
        info: token("info"),
        focus: token("focus"),
      },
      fontFamily: {
        display: ['"Space Grotesk"', "ui-sans-serif", "system-ui", "sans-serif"],
        sans: ["Manrope", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ['"IBM Plex Mono"', "ui-monospace", "SFMono-Regular", "monospace"],
      },
      borderRadius: { card: "12px", control: "8px" },
      spacing: { sidebar: "248px", rail: "72px", topbar: "64px" },
      maxWidth: { content: "1600px" },
      transitionDuration: { DEFAULT: "175ms" },
      keyframes: {
        shimmer: { "0%": { opacity: "0.45" }, "50%": { opacity: "0.8" }, "100%": { opacity: "0.45" } },
      },
      animation: { shimmer: "shimmer 1.6s ease-in-out infinite" },
    },
  },
  plugins: [],
} satisfies Config;
