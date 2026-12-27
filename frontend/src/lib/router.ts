/**
 * Routes, in the URL hash, so a reload or a shared link lands on the same screen.
 *
 * Every dataset section lives at `#/datasets/{id}/{section}`. `?run=` pins the result
 * screens to one stored run; without it they follow the current plan version. The four
 * routes the earlier interface used are still understood, because people have them open
 * and bookmarked.
 */

import { useEffect, useState } from "react";

export const SECTIONS = [
  "overview",
  "target",
  "preprocessing",
  "pipeline",
  "execution",
  "evaluation",
  "explainability",
  "artifacts",
  "history",
] as const;
export type Section = (typeof SECTIONS)[number];

export const ACCOUNT_PAGES = ["sign-in", "sign-up", "forgot-password"] as const;
export type AccountPage = (typeof ACCOUNT_PAGES)[number];

export type Route =
  | { screen: "landing" }
  | { screen: "datasets" }
  | { screen: "account"; page: AccountPage }
  | { screen: "models" }
  | { screen: "model"; modelId: string }
  | { screen: "dataset"; datasetId: string; section: Section; runId: string | null; query: URLSearchParams }
  /** The editor on its own, in a second window. Rendered without the shell. */
  | { screen: "code"; datasetId: string };

const LEGACY: Record<string, Section> = {
  problem: "target",
  plan: "preprocessing",
  workspace: "pipeline",
};

export function parseHash(hash: string): Route {
  const [path, search = ""] = hash.replace(/^#\/?/, "").split("?");
  const parts = path.split("/").filter(Boolean);
  const query = new URLSearchParams(search);

  if (parts.length === 0) return { screen: "landing" };
  const account = ACCOUNT_PAGES.find((one) => one === parts[0]);
  if (account) return { screen: "account", page: account };
  if (parts[0] === "models") return parts[1] ? { screen: "model", modelId: parts[1] } : { screen: "models" };
  if (parts[0] === "code" && parts[1]) return { screen: "code", datasetId: parts[1] };
  if (LEGACY[parts[0]] && parts[1]) {
    return { screen: "dataset", datasetId: parts[1], section: LEGACY[parts[0]], runId: null, query };
  }
  if (parts[0] === "datasets" && parts[1]) {
    const section = SECTIONS.find((one) => one === parts[2]) ?? "overview";
    return { screen: "dataset", datasetId: parts[1], section, runId: query.get("run"), query };
  }
  if (parts[0] === "datasets" || parts[0] === "upload") return { screen: "datasets" };
  return { screen: "landing" };
}

export const sectionHref = (datasetId: string, section: Section, runId?: string | null): string =>
  `#/datasets/${datasetId}/${section}${runId ? `?run=${runId}` : ""}`;

export const modelHref = (modelId: string): string => `#/models/${modelId}`;

export function navigate(href: string): void {
  window.location.hash = href.replace(/^#/, "");
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
