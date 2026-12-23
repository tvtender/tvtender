import { Circle, CircleCheck, LoaderCircle } from "lucide-react";
import type { guideStatus } from "@/lib/epg/refresh";

type Step = NonNullable<ReturnType<typeof guideStatus>["step"]>;

const STEPS = [
  { label: "Download feeds", from: 0, span: 60 },
  { label: "Match channels and logos", from: 60, span: 15 },
  { label: "Store programs", from: 75, span: 25 },
];

/** "2m 14s", "45s" */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

/** The running guide refresh as three steps with a bar (Admin → Guide). Re-rendered every few seconds. */
export function GuideProgress({ step }: { step: Step }) {
  const cur = STEPS[step.phase - 1] ?? STEPS[0];
  const within = step.of ? (step.at - 1) / step.of : 0;
  const pct = Math.min(99, Math.round(cur.from + within * cur.span));
  return (
    <section className="card guide-progress" aria-live="polite" aria-label="Guide refresh progress">
      <div className="gp-head">
        <LoaderCircle size={16} className="spin" aria-hidden="true" />
        <strong>Refreshing the guide</strong>
        <span className="muted">{duration(Date.now() - step.startedAt)}</span>
        <span className="spacer" />
        <strong>{pct}%</strong>
      </div>
      <div className="gp-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <ol className="gp-steps">
        {STEPS.map((s, i) => {
          const n = i + 1;
          const state = n < step.phase ? "done" : n === step.phase ? "now" : "todo";
          const Icon = state === "done" ? CircleCheck : state === "now" ? LoaderCircle : Circle;
          return (
            <li key={s.label} className={state}>
              <Icon size={16} className={state === "now" ? "spin" : undefined} aria-hidden="true" />
              <span>{s.label}</span>
              {state === "now" && step.of > 0 && (
                <span className="muted">
                  {step.phase === 2 ? `playlist ${step.at} of ${step.of}${step.item === "logos" ? " · logos" : ""}` : `${step.item} · ${step.at} of ${step.of}`}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="muted gp-note">Players keep their current guide until this finishes. You can leave this page.</p>
    </section>
  );
}
