import { useEffect, useState } from "react";
import { openVault } from "../storage/vault";
import type { OutboxItem } from "../storage/types";
import { ApiError, api, setToken } from "./api";
import { currentNet } from "./network";
import { formFile } from "./uploadFile";

export interface Settings {
  wifiOnly: boolean;
}
export const DEFAULT_SETTINGS: Settings = { wifiOnly: true };

export async function getSettings(): Promise<Settings> {
  const v = await openVault();
  return {
    ...DEFAULT_SETTINGS,
    ...((await v.kvGet<Settings>("settings")) ?? {}),
  };
}

export interface SyncState {
  pending: number;
  failed: OutboxItem[];
  running: boolean;
  lastRun: number | null;
  blocked: null | "OFFLINE" | "WIFI_ONLY";
}

let state: SyncState = {
  pending: 0,
  failed: [],
  running: false,
  lastRun: null,
  blocked: null,
};
const listeners = new Set<(s: SyncState) => void>();
function emit(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
}

export function useSyncState(): SyncState {
  const [s, set] = useState(state);
  useEffect(() => {
    listeners.add(set);
    refreshCounts();
    return () => {
      listeners.delete(set);
    };
  }, []);
  return s;
}

export async function refreshCounts() {
  const items = await (await openVault()).list();
  emit({
    pending: items.filter((i) => i.status === "PENDING").length,
    failed: items.filter((i) => i.status === "FAILED" || !!i.last_error),
  });
}

/** Queue something for the server. Always succeeds offline. */
export async function enqueue(
  item: Parameters<Awaited<ReturnType<typeof openVault>>["enqueue"]>[0],
) {
  await (await openVault()).enqueue(item);
  await refreshCounts();
  void runSync({ reason: "enqueue" });
}

async function plotIdForCapture(captureUuid: string): Promise<string | null> {
  return (await openVault()).kvGet<string>(`capture:${captureUuid}`);
}

async function send(item: OutboxItem): Promise<void> {
  const v = await openVault();
  switch (item.kind) {
    case "SUBMIT_PLOT": {
      const r = await api<{ plot_id: string }>("/api/v1/plots/submit", {
        body: item.payload,
      });
      await v.kvSet(`capture:${item.payload.client_capture_uuid}`, r.plot_id);
      await v.kvSet(`status:${r.plot_id}`, r);
      return;
    }
    case "UPLOAD_PHOTO": {
      const plotId =
        item.payload.plot_id ??
        (await plotIdForCapture(item.payload.capture_uuid));
      if (!plotId)
        throw new ApiError(
          0,
          "WAITING_FOR_PLOT",
          "Waiting for the plot to sync",
          null,
        );
      const form = new FormData();
      form.append("client_media_uuid", item.payload.client_media_uuid);
      form.append("lat", String(item.payload.lat));
      form.append("lng", String(item.payload.lng));
      form.append("accuracy_m", String(item.payload.accuracy_m ?? 10));
      form.append("captured_at", item.payload.captured_at);
      for (const k of ["heading_deg", "heading_true_north", "heading_accuracy", "altitude_m"] as const) {
        if (item.payload[k] !== null && item.payload[k] !== undefined) form.append(k, String(item.payload[k]));
      }
      form.append("photo", formFile(item.blob!, "photo.jpg", "image/jpeg"));
      await api(`/api/v1/plots/${plotId}/media`, { form, timeoutMs: 60000 });
      return;
    }
    case "CHAT_MESSAGE":
      await api(`/api/v1/leads/${item.payload.lead_id}/messages`, {
        body: { body: item.payload.body, client_message_uuid: item.id },
      });
      return;
  }
}

let inflight: Promise<number> | null = null;

/**
 * Drain the outbox in order. Wi-Fi only by default (field data on 2G is slow and costs the user);
 * "Sync now" overrides. Server errors that will never succeed park the item as FAILED.
 */
export function runSync(opts: {
  reason: string;
  force?: boolean;
}): Promise<number> {
  inflight ??= (async () => {
    let synced = 0;
    try {
      const v = await openVault();
      const session = await v.kvGet<{ token: string }>("session");
      if (!session) return 0;
      setToken(session.token);
      const net = await currentNet();
      if (!net.online) {
        emit({ blocked: "OFFLINE" });
        return 0;
      }
      if ((await getSettings()).wifiOnly && !net.unmetered && !opts.force) {
        emit({ blocked: "WIFI_ONLY" });
        return 0;
      }
      emit({ running: true, blocked: null });
      const now = Date.now();
      const items = await v.list();
      const present = new Set(items.map((i) => i.id));
      const done = new Set<string>();
      let stop = false;
      // Several passes, so a photo queued before its plot still goes out once the plot has synced.
      for (let pass = 0; pass < 3 && !stop; pass++) {
        const before = synced;
        for (const item of items) {
          if (done.has(item.id)) continue;
          if (
            item.status !== "PENDING" ||
            (item.next_attempt_at > now && !opts.force)
          )
            continue;
          if (item.depends_on && present.has(item.depends_on)) continue; // its plot has not synced yet
          try {
            await send(item);
            await v.remove(item.id);
            present.delete(item.id);
            done.add(item.id);
            synced++;
          } catch (e) {
            const err =
              e instanceof ApiError
                ? e
                : new ApiError(0, "UNKNOWN", String(e), null);
            if (err.code === "NETWORK") {
              await v.update(item.id, {
                last_error: `${err.code}: ${err.message}`,
              });
              emit({ blocked: "OFFLINE" });
              stop = true;
              break;
            }
            done.add(item.id);
            const attempts = item.attempts + 1;
            await v.update(item.id, {
              attempts,
              last_error: `${err.code}: ${err.message}`,
              status: err.permanent ? "FAILED" : "PENDING",
              next_attempt_at:
                Date.now() +
                Math.min(600000, 5000 * 2 ** Math.min(attempts, 7)),
            });
          }
        }
        if (synced === before) break;
      }
      emit({ lastRun: Date.now() });
      return synced;
    } finally {
      emit({ running: false });
      await refreshCounts();
      inflight = null;
    }
  })();
  return inflight;
}

export async function retryFailed() {
  const v = await openVault();
  for (const i of await v.list())
    if (i.status === "FAILED")
      await v.update(i.id, { status: "PENDING", next_attempt_at: 0 });
  await refreshCounts();
  return runSync({ reason: "retry", force: true });
}

export async function discard(id: string) {
  await (await openVault()).remove(id);
  await refreshCounts();
}
