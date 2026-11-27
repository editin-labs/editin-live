import { useState } from "react";
import { ArrowUpRight, Download, Play } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { Moment, Source } from "@editin/live-core/types";
import { Accordion } from "@/components/arc/accordion/accordion";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { TextShimmer } from "@/components/arc/text-shimmer/text-shimmer";
import { motionTokens } from "@/components/arc/lib/motion-tokens";
import { clock, linkAt, range, youtubeId } from "@/lib/format";
import { withQuery, type ClipState } from "@/lib/job";
import styles from "./MomentCard.module.css";

const EDITIN_CLIP_URL = "https://editin.app/?utm_source=editin-live&utm_medium=oss&utm_campaign=clip";

type Props = {
  moment: Moment;
  source: Source | null;
  link: string;
  clip: ClipState | undefined;
  onRender: () => void;
};

export function MomentCard({ moment, source, link, clip, onRender }: Props) {
  const reduce = useReducedMotion();
  const [preview, setPreview] = useState(false);
  const titleId = `moment-${moment.id}`;
  const videoId = youtubeId(source?.url ?? link);
  const live = source?.kind === "live";
  // A YouTube video can play the moment in place. A live stream or another site opens in a new tab.
  const canEmbed = Boolean(videoId) && !live;
  const length = Math.round(moment.end - moment.start);

  const enter = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: motionTokens.duration.fast } }
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0 },
        transition: { duration: motionTokens.duration.considered, ease: [...motionTokens.ease.enter] as [number, number, number, number] },
      };
  const fade = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: motionTokens.duration.fast } }
    : { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] as [number, number, number, number] } };

  const rendering = clip?.status === "rendering";
  const failed = clip?.status === "failed";

  return (
    <motion.li className={styles.card} aria-labelledby={titleId} {...enter}>
      <div className={styles.meta}>
        <span className={styles.time}>
          {range(moment.start, moment.end)}
          <span className={styles.sep} aria-hidden="true">·</span>
          {length} s
        </span>
        <Badge tone="neutral" aria-label={`Score ${moment.score} of 100`}>
          {`Score ${Math.round(moment.score)}`}
        </Badge>
      </div>

      <h3 id={titleId} className={styles.title}>
        {moment.title}
      </h3>
      <p className={styles.hook}>{moment.hook}</p>

      <div className={styles.text}>
        <Accordion
          defaultOpen={-1}
          items={[
            {
              title: "What is said",
              content: (
                <div className={styles.said}>
                  <p>{moment.text}</p>
                  {moment.why && <p className={styles.why}>Why it works: {moment.why}</p>}
                </div>
              ),
            },
          ]}
        />
      </div>

      {preview && canEmbed && videoId && (
        <motion.div className={styles.preview} {...fade}>
          <iframe
            title={`Preview of ${moment.title}`}
            src={`https://www.youtube-nocookie.com/embed/${videoId}?start=${Math.floor(moment.start)}&end=${Math.ceil(moment.end)}&autoplay=1&rel=0&playsinline=1`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            loading="lazy"
          />
        </motion.div>
      )}

      {clip?.status !== "done" && (
        <div className={styles.actions}>
          <Button variant="secondary" onClick={onRender} loading={rendering}>
            {failed ? "Try again" : "Make clip"}
          </Button>
          {canEmbed ? (
            <Button variant="ghost" onClick={() => setPreview(open => !open)} aria-expanded={preview}>
              <Play size={16} strokeWidth={1.75} aria-hidden="true" />
              {preview ? "Hide preview" : "Preview"}
            </Button>
          ) : (
            <a className={styles.textLink} href={linkAt(source?.url ?? link, moment.start, source?.site ?? null)} target="_blank" rel="noreferrer">
              {live ? "Open the stream" : `Open at ${clock(moment.start)}`}
              <ArrowUpRight size={16} strokeWidth={1.75} aria-hidden="true" />
            </a>
          )}
          {rendering && (
            <span className={styles.pending} role="status">
              <TextShimmer>Making the clip</TextShimmer>
            </span>
          )}
        </div>
      )}

      {clip?.status === "failed" && (
        <Alert tone="danger" title="The clip could not be made">
          {clip.error}
        </Alert>
      )}

      {clip?.status === "done" && (
        <motion.div className={styles.clip} {...fade}>
          <video className={styles.video} src={clip.mp4Url} controls playsInline preload="metadata" aria-label={`Clip: ${moment.title}`} />
          <div className={styles.clipSide}>
            <p className={styles.ready} role="status">
              Clip ready
            </p>
            <p className={styles.clipMeta}>
              {Math.round(clip.clip.duration)} s, vertical 9:16, captions on
            </p>
            <div className={styles.downloads}>
              <a className={`${styles.linkButton} ${styles.primary}`} href={withQuery(clip.mp4Url, { download: "1" })} download>
                <Download size={16} strokeWidth={1.75} aria-hidden="true" />
                Download MP4
              </a>
              <a className={`${styles.linkButton} ${styles.secondary}`} href={withQuery(clip.srtUrl, { download: "1" })} download>
                Download SRT
              </a>
            </div>
            <a className={styles.upsell} href={EDITIN_CLIP_URL} target="_blank" rel="noreferrer">
              Add your brand, HD and auto-posting in Editin
            </a>
          </div>
        </motion.div>
      )}
    </motion.li>
  );
}
