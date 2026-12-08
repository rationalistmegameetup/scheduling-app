import type { Config } from "tailwindcss";
const defaultTheme = require("tailwindcss/defaultTheme");

const spans: Record<string, string> = {};
for (let i = 13; i <= 38; i++) spans[`span-${i}`] = `span ${i} / span ${i}`;

const config: Config = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    fontFamily: {
      roboto: ["var(--font-roboto)", ...defaultTheme.fontFamily.sans],
      monteserrat: ["var(--font-monteserrat)", ...defaultTheme.fontFamily.sans],
    },
    extend: {
      backgroundImage: {
        "gradient-radial": "radial-gradient(var(--tw-gradient-stops))",
        "gradient-conic":
          "conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))",
      },
      // span-13 through span-38
      gridRow: spans,
    },
  },
  plugins: [require("@tailwindcss/forms")],
};
export default config;
