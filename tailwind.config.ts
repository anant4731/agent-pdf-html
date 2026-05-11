import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Light theme palette
        background: "#f6f7fb",       // app background
        surface: "#ffffff",           // cards, panels
        surfaceAlt: "#f0f2f7",        // muted surface (tabs, hover)
        surfaceSubtle: "#f9fafc",     // very muted surface
        border: "#e3e6ee",            // soft borders
        borderStrong: "#cdd2dc",      // emphasized borders
        accent: "#5b4dff",            // primary purple
        accentMuted: "#7062ff",       // hover
        accentDark: "#4636e8",        // active / pressed
        accentSoft: "#eeebff",        // tinted background
        textPrimary: "#0e1117",       // headings, primary text
        textSecondary: "#5b6473",     // body secondary
        textMuted: "#8b93a3",         // labels, captions
        success: "#10b981",
        warning: "#d97706",
        danger: "#dc2626",
      },
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica", "Arial", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", "monospace"],
      },
      boxShadow: {
        soft: "0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 1px rgba(15, 23, 42, 0.03)",
        elev: "0 4px 12px rgba(15, 23, 42, 0.06), 0 2px 4px rgba(15, 23, 42, 0.04)",
        elevLg: "0 16px 40px -12px rgba(15, 23, 42, 0.12), 0 4px 12px rgba(15, 23, 42, 0.06)",
      },
    },
  },
  plugins: [],
};

export default config;
