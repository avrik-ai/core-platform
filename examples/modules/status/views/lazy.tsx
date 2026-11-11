"use client";

/** The status module's view as its own chunk (research R3; see the notes module's views/lazy.tsx). */
import dynamic from "next/dynamic";

export const StatusView = dynamic(() => import("./status-view").then((module) => module.StatusView));
