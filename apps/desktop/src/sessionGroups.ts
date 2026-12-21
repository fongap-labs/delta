// Sidebar organisation helpers: date buckets for the Recent list and the "projects" hook.
// Projects are named groups of sessions owned by the Rust runtime (projects.json); this module
// only mirrors the runtime's answer and sends intents, never persisting grouping itself.
import { useCallback, useEffect, useState } from "react";
import {
  assignProject,
  createProject,
  getProjects,
  addProjectFile,
  removeProject,
  removeProjectFile,
  renameProject,
  setProjectInstructions,
  toggleProject,
  type ProjectStoreView,
} from "./api";

export type DateBucket = "today" | "yesterday" | "last7" | "earlier";
export const DATE_BUCKETS: DateBucket[] = ["today", "yesterday", "last7", "earlier"];

/** Session timestamps arrive as "YYYY-MM-DD HH:MM:SS" (or ISO); both parse as local time. */
function parseStamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(ms) ? null : ms;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function dateBucket(updatedAt: string | null | undefined, now: number = Date.now()): DateBucket {
  const ms = parseStamp(updatedAt);
  if (ms === null) return "earlier";
  const today = startOfDay(now);
  if (ms >= today) return "today";
  if (ms >= startOfDay(today - 1)) return "yesterday";
  const weekAgo = new Date(today);
  weekAgo.setDate(weekAgo.getDate() - 7);
  return ms >= weekAgo.getTime() ? "last7" : "earlier";
}

/** Keeps the incoming (already newest-first) order inside each bucket; empty buckets are dropped. */
export function groupByDate<T extends { updated_at?: string | null }>(
  items: T[],
  now: number = Date.now(),
): { bucket: DateBucket; items: T[] }[] {
  const map = new Map<DateBucket, T[]>();
  for (const item of items) {
    const bucket = dateBucket(item.updated_at, now);
    const list = map.get(bucket);
    if (list) list.push(item);
    else map.set(bucket, [item]);
  }
  return DATE_BUCKETS.filter((bucket) => map.has(bucket)).map((bucket) => ({ bucket, items: map.get(bucket)! }));
}

// ---- projects -------------------------------------------------------------------------------

const EMPTY: ProjectStoreView = { projects: [], assign: {} };

/**
 * Mirror the runtime's project grouping and expose the same intents the sidebar used to apply
 * locally. Reads load once on mount; each mutation replaces the mirror with the runtime's answer.
 */
export function useProjects() {
  const [store, setStore] = useState<ProjectStoreView>(EMPTY);

  useEffect(() => {
    let alive = true;
    getProjects()
      .then((next) => {
        if (alive) setStore(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const apply = useCallback(async (next: Promise<ProjectStoreView>) => {
    const view = await next;
    setStore(view);
    return view;
  }, []);

  return {
    projects: store.projects,
    assign: store.assign,
    /** Creates the project and returns its runtime-assigned id (empty when the call failed). */
    create: async (name: string): Promise<string> => {
      try {
        const created = await createProject(name);
        setStore(created);
        return created.id;
      } catch {
        return "";
      }
    },
    rename: (id: string, name: string) => {
      void apply(renameProject(id, name)).catch(() => {});
    },
    remove: (id: string) => {
      void apply(removeProject(id)).catch(() => {});
    },
    toggle: (id: string) => {
      void apply(toggleProject(id)).catch(() => {});
    },
    move: (sessionId: string, projectId: string | null) => {
      void apply(assignProject(sessionId, projectId)).catch(() => {});
    },
    setInstructions: (id: string, instructions: string) => {
      void apply(setProjectInstructions(id, instructions)).catch(() => {});
    },
    addFile: (id: string, path: string) => {
      void apply(addProjectFile(id, path)).catch(() => {});
    },
    removeFile: (id: string, path: string) => {
      void apply(removeProjectFile(id, path)).catch(() => {});
    },
  };
}
