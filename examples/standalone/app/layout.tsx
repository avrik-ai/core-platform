import type { ReactNode } from "react";

import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";

import { cp } from "../console";

import "./globals.css";

export const generateMetadata = cp.metadata;
export const viewport = cp.viewport;

/** The brand's fonts, loaded by the product with next/font; they set --font-sans and --font-mono. */
const fonts = `${GeistSans.variable} ${GeistMono.variable}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return cp.RootLayout({ children, className: fonts });
}
