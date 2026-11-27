import { useEffect, useState } from "react";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Progress } from "@/components/arc/progress/progress";
import { TextShimmer } from "@/components/arc/text-shimmer/text-shimmer";
import { clock, plural } from "@/lib/format";
import type { JobView } from "@/lib/job";
import styles from "./StatusPanel.module.css";

/** After this long with no source, the page says that a slow start is normal. */
const SLOW_MS = 12000;

export function StatusPanel({ view, onStop }: { view: JobView; onStop: () => void }) {
  const running = view.phase === "starting" || view.phase === "running";
  const source = view.source;
  const live = source?.kind === "live";
  const count = view.moments.length;

  // Slow start: no source after a while.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!running || source) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [running, source, view.jobId]);

  const statusText = (() => {
    switch (view.phase) {
      case "starting":
        return "Starting";
      case "running":
        return view.stopping ? "Stopping" : (view.status ?? "Opening the link");
      case "done":
        return live ? "The stream ended" : "Done";
      case "stopped":
        return "Stopped";
      case "failed":
        return "Stopped with an error";
      default:
        return "";
    }
  })();

  const countText = running ? (count === 0 ? "No moments yet" : `${plural(count, "moment")} so far`) : `${plural(count, "moment")} found`;
  const duration = source?.kind === "vod" ? source.duration : null;
  const readTo = duration ? Math.min(view.readTo, duration) : view.readTo;

  return (
    <section className={styles.panel} aria-labelledby="source-title" aria-busy={running}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <h2 id="source-title" className={styles.title}>
            {source?.title ?? (view.url ? shortLink(view.url) : "Your link")}
          </h2>
          {source && (
            <Badge tone={live && running ? "info" : "neutral"} dot={live && running}>
              {live ? (running ? "Live" : "Live stream") : duration ? clock(duration) : "Video"}
            </Badge>
          )}
        </div>
        {running && view.jobId && (
          <Button variant="secondary" size="sm" onClick={onStop} loading={view.stopping}>
            Stop
          </Button>
        )}
      </div>

      <p className={styles.status}>
        <TextShimmer active={running}>{statusText}</TextShimmer>
        <span className={styles.dot} aria-hidden="true">
          ·
        </span>
        <span className={styles.count}>{countText}</span>
      </p>

      {duration && view.phase !== "failed" ? (
        <Progress
          className={styles.progress}
          value={readTo}
          max={duration}
          label={`Read ${Math.floor(readTo / 60)} of ${Math.ceil(duration / 60)} min`}
          showValue
        />
      ) : null}

      {slow && running && !source && (
        <p className={styles.note}>Some sites take up to a minute to open. Long videos take longer. You can keep this page open.</p>
      )}
      {view.reconnecting && running && <p className={styles.note}>Reconnecting to the local server…</p>}
    </section>
  );
}

function shortLink(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") + (u.pathname === "/" ? "" : u.pathname) + u.search;
  } catch {
    return url;
  }
}
