import type { Metadata } from "next";
// Fonts are self-hosted from npm (@fontsource) instead of next/font/google,
// so builds don't depend on reaching Google Fonts. CSS variables are set in globals.css.
import "@fontsource/roboto/latin-100.css";
import "@fontsource/roboto/latin-300.css";
import "@fontsource/roboto/latin-400.css";
import "@fontsource/roboto/latin-500.css";
import "@fontsource/roboto/latin-700.css";
import "@fontsource/roboto/latin-900.css";
import "@fontsource/montserrat/latin-400.css";
import "@fontsource/montserrat/latin-500.css";
import "@fontsource/montserrat/latin-600.css";
import "@fontsource/montserrat/latin-700.css";
import "./globals.css";
import NavBar from "./nav-bar";
import { Context } from "./context";
import clsx from "clsx";
import { CONSTS } from "@/utils/constants";

const fontVars = "";

export const metadata: Metadata = {
  title: CONSTS.TITLE,
  description: CONSTS.DESCRIPTION,
  icons: {
    icon: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={fontVars}>
      <body className="font-monteserrat">
        <Context>
          {CONSTS.MULTIPLE_EVENTS && <NavBar />}
          <main
            className={clsx(
              "lg:px-24 sm:px-10 p-6",
              CONSTS.MULTIPLE_EVENTS ? "py-24" : "pt-12 pb-24"
            )}
          >
            {children}
          </main>
        </Context>
      </body>
    </html>
  );
}
