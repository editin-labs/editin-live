// The state of one job on the page, fed by the server's Server-Sent Events.

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { JobEvent, Moment, RenderedClip, Source } from "@editin/live-core/types";

export type Phase = "idle" | "starting" | "running" | "done" | "stopped" | "failed";

export type ClipState =
  | { status: "rendering" }
  | { status: "done"; clip: RenderedClip; mp4Url: string; srtUrl: string }
  | { status: "failed"; error: string };

export type JobView = {
  phase: Phase;
  jobId: string | null;
  url: string | null;
  source: Source | null;
  status: string | null;
  moments: Moment[];
  /** Seconds of the source that the engine has read. */
  readTo: number;
  /** The last error that did not stop the job. */
  warning: string | null;
  /** The error that stopped the job, or the start error. */
  fatal: string | null;
  /** True after the page clicked Stop, until the server confirms. */
  stopping: boolean;
  /** True while the event stream tries to reconnect. */
  reconnecting: boolean;
  clips: Record<string, ClipState>;
};

const initial: JobView = {
  phase: "idle", jobId: null, url: null, source: null, status: null, moments: [], readTo: 0,
  warning: null, fatal: null, stopping: false, reconnecting: false, clips: {},
};

type Action =
  | { type: "start"; url: string }
  | { type: "started"; jobId: string }
  | { type: "startFailed"; error: string }
  | { type: "event"; event: JobEvent }
  | { type: "state"; state: "running" | "done" | "stopped" | "failed" }
  | { type: "stopping" }
  | { type: "connection"; reconnecting: boolean }
  | { type: "lost"; error: string }
  | { type: "dismissWarning" }
  | { type: "clip"; momentId: string; clip: ClipState };

/**
 * The token of the local server. The CLI opens the page with "?token=..." in the link.
 * Each /api and /files request sends it, so another site cannot use the server.
 */
const token = new URLSearchParams(window.location.search).get("token") ?? "";

/** Adds query values (and the token) to a path. */
export function withQuery(path: string, values: Record<string, string> = {}): string {
  const [base, query] = path.split("?");
  const params = new URLSearchParams(query);
  for (const [k, v] of Object.entries(values)) params.set(k, v);
  if (token && !params.has("token")) params.set("token", token);
  const text = params.toString();
  return text ? `${base}?${text}` : base!;
}

export function fileUrl(jobId: string, path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return withQuery(`/files/${jobId}/${encodeURIComponent(name)}`);
}

function reduce(view: JobView, action: Action): JobView {
  switch (action.type) {
    case "start":
      return { ...initial, phase: "starting", url: action.url };
    case "started":
      return { ...view, phase: "running", jobId: action.jobId };
    case "startFailed":
      return { ...view, phase: "failed", fatal: action.error };
    case "stopping":
      return { ...view, stopping: true };
    case "connection":
      return { ...view, reconnecting: action.reconnecting };
    case "lost":
      return view.phase === "running" ? { ...view, phase: "failed", fatal: action.error, reconnecting: false } : view;
    case "dismissWarning":
      return { ...view, warning: null };
    case "clip":
      return { ...view, clips: { ...view.clips, [action.momentId]: action.clip } };
    case "state":
      if (action.state === "running") return view;
      return { ...view, phase: action.state, stopping: false, reconnecting: false };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "source":
          return { ...view, source: event.source };
        case "status":
          return { ...view, status: event.message };
        case "transcript": {
          const last = event.segments.reduce((max, s) => Math.max(max, s.end), view.readTo);
          return { ...view, readTo: last };
        }
        case "moment":
          if (view.moments.some(m => m.id === event.moment.id)) return view;
          return { ...view, moments: [...view.moments, event.moment] };
        case "rendered": {
          if (!view.jobId) return view;
          const clip = event.clip;
          return {
            ...view,
            clips: {
              ...view.clips,
              [clip.momentId]: { status: "done", clip, mp4Url: fileUrl(view.jobId, clip.mp4), srtUrl: fileUrl(view.jobId, clip.srt) },
            },
          };
        }
        case "error":
          return event.fatal ? { ...view, fatal: event.message } : { ...view, warning: event.message };
        case "done":
          return view;
      }
    }
  }
  return view;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Editin-Live-Token": token }, body: JSON.stringify(body) });
  } catch {
    throw new Error("The local server does not answer. Check that editin-live still runs in your terminal.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `The server answered with status ${res.status}.`);
  return data as T;
}

export function useJob() {
  const [view, dispatch] = useReducer(reduce, initial);
  const source = useRef<EventSource | null>(null);

  const close = () => {
    source.current?.close();
    source.current = null;
  };
  useEffect(() => close, []);

  const listen = useCallback((jobId: string) => {
    close();
    const es = new EventSource(withQuery(`/api/jobs/${jobId}/events`));
    source.current = es;
    es.onopen = () => dispatch({ type: "connection", reconnecting: false });
    es.onmessage = msg => {
      try {
        dispatch({ type: "event", event: JSON.parse(msg.data) as JobEvent });
      } catch {
        /* skip a broken line */
      }
    };
    es.addEventListener("state", msg => {
      const { state } = JSON.parse((msg as MessageEvent<string>).data) as { state: "running" | "done" | "stopped" | "failed" };
      dispatch({ type: "state", state });
      // The job is over: keep the page, close the stream.
      if (state !== "running") close();
    });
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        dispatch({ type: "lost", error: "The connection to the local server stopped. If you restarted editin-live, start the job again." });
        close();
      } else {
        dispatch({ type: "connection", reconnecting: true });
      }
    };
  }, []);

  const start = useCallback(
    async (url: string) => {
      close();
      dispatch({ type: "start", url });
      try {
        const { id } = await postJson<{ id: string }>("/api/jobs", { url, options: {} });
        dispatch({ type: "started", jobId: id });
        listen(id);
      } catch (error) {
        dispatch({ type: "startFailed", error: (error as Error).message });
      }
    },
    [listen],
  );

  const stop = useCallback(async () => {
    if (!view.jobId) return;
    dispatch({ type: "stopping" });
    try {
      await postJson("/api/jobs/" + view.jobId + "/stop", {});
    } catch {
      /* the state event still tells the truth */
    }
  }, [view.jobId]);

  const render = useCallback(
    async (momentId: string) => {
      if (!view.jobId) return;
      const jobId = view.jobId;
      dispatch({ type: "clip", momentId, clip: { status: "rendering" } });
      try {
        const clip = await postJson<RenderedClip>(`/api/jobs/${jobId}/render`, {
          momentId,
          options: { aspect: "9:16", captions: true },
        });
        dispatch({
          type: "clip",
          momentId,
          clip: { status: "done", clip, mp4Url: fileUrl(jobId, clip.mp4), srtUrl: fileUrl(jobId, clip.srt) },
        });
      } catch (error) {
        dispatch({ type: "clip", momentId, clip: { status: "failed", error: (error as Error).message } });
      }
    },
    [view.jobId],
  );

  const dismissWarning = useCallback(() => dispatch({ type: "dismissWarning" }), []);

  return { view, start, stop, render, dismissWarning };
}
