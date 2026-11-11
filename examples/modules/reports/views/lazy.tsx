"use client";

/**
 * The reports module's views, each loaded as its own chunk (feature 007, research R3). Turbopack merges a route's client
 * components into shared chunks, and every module page is behind the console's one catch-all route, so a module loads
 * its views through next/dynamic: opening another module's page then never downloads them (SC-009).
 */
import dynamic from "next/dynamic";

export const ReportsView = dynamic(() => import("./reports-view").then((module) => module.ReportsView));
