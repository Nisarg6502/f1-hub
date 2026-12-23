/**
 * The visitor's best lap at each circuit, kept in this browser only.
 *
 * Stored in the same compact form a shared link uses, so there is one format to
 * get right and every read is checked the way a stranger's link is.
 */

import { cleanInitials, peekGhost, type GhostTag } from "./share";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const BESTS_KEY = "apex.ghost.bests";
const INITIALS_KEY = "apex.ghost.initials";

const slot = (season: number, round: number) => `${season}-${round}`;

function storage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // blocked by the browser
  }
}

function readAll(store: StorageLike | null): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(BESTS_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  } catch {
    return {};
  }
}

export function loadBest(season: number, round: number, store = storage()): string | null {
  return readAll(store)[slot(season, round)] ?? null;
}

export function saveBest(season: number, round: number, code: string, store = storage()): boolean {
  try {
    store?.setItem(BESTS_KEY, JSON.stringify({ ...readAll(store), [slot(season, round)]: code }));
    return store !== null;
  } catch {
    return false; // full, or blocked
  }
}

/** Every stored best, by round, for one season. */
export function listBests(season: number, store = storage()): Map<number, GhostTag> {
  const out = new Map<number, GhostTag>();
  for (const code of Object.values(readAll(store))) {
    const tag = peekGhost(code);
    if (tag && tag.season === season) out.set(tag.round, tag);
  }
  return out;
}

export function loadInitials(store = storage()): string | null {
  try {
    return cleanInitials(store?.getItem(INITIALS_KEY) ?? "");
  } catch {
    return null;
  }
}

export function saveInitials(initials: string, store = storage()) {
  try {
    store?.setItem(INITIALS_KEY, initials);
  } catch {
    // Nothing depends on this being remembered.
  }
}
