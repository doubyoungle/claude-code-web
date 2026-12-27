"use client";

import { useMemo } from "react";
import { createStoredChoice } from "@/hooks/useStoredChoice";

export const webOptions = {
  groupThreshold: [0, 2, 3, 4, 5, 6, 8, 10],
  toolOutputLimit: [0, 1000, 4000, 12000, 30000],
  searchLimit: [10, 25, 50, 100],
  searchDelay: [0, 100, 220, 500, 1000],
  recentTasks: [0, 3, 5, 10, 20, 30],
  terminalFontSize: [0, ...Array.from({ length: 17 }, (_, i) => 10 + i)],
  terminalScrollback: [1000, 4000, 8000, 16000, 32000],
};
const switches = {
  navigation: true,
  showErrors: false,
  showRunning: false,
  terminalCursorBlink: true,
};
export type WebPreferences = typeof switches & Record<keyof typeof webOptions, number>;
export const defaultWebPreferences: WebPreferences = {
  ...switches,
  groupThreshold: 3,
  toolOutputLimit: 0,
  searchLimit: 100,
  searchDelay: 220,
  recentTasks: 30,
  terminalFontSize: 0,
  terminalScrollback: 8000,
};
const storage = createStoredChoice("claude-web-preferences", (raw) => raw ?? "", "");

function decode(raw: string): WebPreferences {
  if (!raw) return defaultWebPreferences;
  const prefs = { ...defaultWebPreferences };
  try {
    const data = JSON.parse(raw);
    for (const key of Object.keys(webOptions) as (keyof typeof webOptions)[]) {
      if (webOptions[key].includes(data[key])) prefs[key] = data[key];
    }
    for (const key of Object.keys(switches) as (keyof typeof switches)[]) {
      if (typeof data[key] === "boolean") prefs[key] = data[key];
    }
  } catch {
    return defaultWebPreferences;
  }
  return prefs;
}

export function setWebPreferences(patch: Partial<WebPreferences>) {
  storage.set(JSON.stringify({ ...decode(storage.get()), ...patch }));
}

export function useWebPreferences() {
  const raw = storage.use();
  return useMemo(() => decode(raw), [raw]);
}
