import type { ReactNode } from "react";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/big-shoulders-display";
import "./globals.css";
import { PRODUCT_NAME } from "@/lib/product";

export const metadata = {
  title: PRODUCT_NAME,
  description:
    "Statistics watch your logs for free. An AI reads only the windows they flag, decides if they are real incidents, and names the commit most likely responsible.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
