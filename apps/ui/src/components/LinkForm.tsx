import { forwardRef, useState, type FormEvent } from "react";
import { Button } from "@/components/arc/button/button";
import { normalizeLink } from "@/lib/format";
import styles from "./LinkForm.module.css";

type Props = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (url: string) => void;
  /** A job runs: the field and the button are off. */
  busy: boolean;
  starting: boolean;
};

/** The one field and its button in one row (Arc's compact pill form). */
export const LinkForm = forwardRef<HTMLInputElement, Props>(function LinkForm({ value, onChange, onSubmit, busy, starting }, ref) {
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!value.trim()) {
      setError("Paste a link first");
      return;
    }
    const url = normalizeLink(value);
    if (!url) {
      setError("Enter a full link, like https://www.youtube.com/watch?v=abc123");
      return;
    }
    setError(null);
    onSubmit(url);
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      <h1 id="link-heading" className={styles.heading}>
        <label htmlFor="link">Paste a live stream or video link</label>
      </h1>
      <div className={styles.pill} data-invalid={error ? "" : undefined} data-disabled={busy ? "" : undefined}>
        <input
          ref={ref}
          id="link"
          name="link"
          className={styles.input}
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="youtube.com/watch?v=…"
          value={value}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "link-error" : undefined}
          onChange={event => {
            onChange(event.target.value);
            if (error) setError(null);
          }}
        />
        <Button type="submit" className={styles.button} loading={starting} disabled={busy && !starting}>
          Find clips
        </Button>
      </div>
      <p id="link-error" className={styles.error} role="alert">
        {error}
      </p>
    </form>
  );
});
