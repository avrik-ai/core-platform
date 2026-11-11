import type { ReactNode } from "react";

import { cp } from "../console";

import "./globals.css";

export const generateMetadata = cp.metadata;
export const viewport = cp.viewport;

export default function RootLayout({ children }: { children: ReactNode }) {
  return cp.RootLayout({ children });
}
