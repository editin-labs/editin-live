import { useEffect, useRef, useState } from "react";
import { SearchX } from "lucide-react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { LinkForm } from "@/components/LinkForm";
import { MomentCard } from "@/components/MomentCard";
import { StatusPanel } from "@/components/StatusPanel";
import { useJob } from "@/lib/job";
import styles from "./App.module.css";

const EDITIN_URL = "https://editin.app/?utm_source=editin-live&utm_medium=oss&utm_campaign=footer";

export function App() {
  const { view, start, stop, render, dismissWarning } = useJob();
  const [link, setLink] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = view.phase === "starting" || view.phase === "running";
  const finished = view.phase === "done" || view.phase === "stopped";

  // Say each new moment to screen readers, once.
  const [announce, setAnnounce] = useState("");
  const seen = useRef(0);
  useEffect(() => {
    if (view.moments.length > seen.current) {
      const latest = view.moments[view.moments.length - 1]!;
      setAnnounce(`New moment: ${latest.title}`);
    }
    seen.current = view.moments.length;
  }, [view.moments]);

  const focusLink = () => {
    inputRef.current?.focus();
    inputRef.current?.select();
  };

  return (
    <div className={styles.shell}>
      <header className={styles.top}>
        <span className={styles.wordmark}>editin-live</span>
      </header>

      <main className={styles.page}>
        <section className={styles.hero} aria-labelledby="link-heading">
          <LinkForm ref={inputRef} value={link} onChange={setLink} onSubmit={start} busy={busy} starting={view.phase === "starting"} />
        </section>

        {view.phase !== "idle" && (
          <StatusPanel view={view} onStop={stop} />
        )}

        {view.phase === "failed" && view.fatal && (
          <div className={styles.block}>
            <Alert tone="danger" title={view.jobId ? "We could not finish this link" : "We could not start"}>
              {view.fatal}
            </Alert>
            {view.url && (
              <div className={styles.retry}>
                <Button variant="secondary" onClick={() => view.url && start(view.url)}>
                  Try again
                </Button>
                <Button variant="ghost" onClick={focusLink}>
                  Use another link
                </Button>
              </div>
            )}
          </div>
        )}

        {view.warning && view.phase !== "failed" && (
          <Alert tone="warning" title="The job goes on after an error" onDismiss={dismissWarning}>
            {view.warning}
          </Alert>
        )}

        {view.moments.length > 0 && view.jobId && (
          <section aria-labelledby="moments-heading" className={styles.block}>
            <h2 id="moments-heading" className="sr-only">
              Moments
            </h2>
            <ol className={styles.moments}>
              {view.moments.map(moment => (
                <MomentCard
                  key={moment.id}
                  moment={moment}
                  source={view.source}
                  link={view.url ?? ""}
                  clip={view.clips[moment.id]}
                  onRender={() => render(moment.id)}
                />
              ))}
            </ol>
          </section>
        )}

        {view.phase === "running" && view.source && view.moments.length === 0 && (
          <div className={styles.placeholder}>
            <Skeleton label="Looking for the first moment" lines={3} />
          </div>
        )}

        {finished && view.moments.length === 0 && (
          <EmptyState
            icon={<SearchX size={24} strokeWidth={1.75} />}
            label="No moments"
            title="No moments found"
            description={
              view.phase === "stopped"
                ? "You stopped before the first moment. Start again to keep listening."
                : "No part of this video works alone as a short clip. Try a longer video or one with more talk."
            }
            action={
              <Button variant="secondary" onClick={focusLink}>
                Try another link
              </Button>
            }
          />
        )}

        <p className="sr-only" role="status" aria-live="polite">
          {announce}
        </p>
      </main>

      <footer className={styles.footer}>
        <p>
          Free and open source (MIT). Made by{" "}
          <a href={EDITIN_URL} target="_blank" rel="noreferrer">
            Editin
          </a>
          .
        </p>
      </footer>
    </div>
  );
}
