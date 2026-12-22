import Link from "next/link";
import type { Alert } from "@prisma/client";
import { CircleAlert, CircleCheck, Clock, DatabaseBackup, MonitorX, Moon, Server, TriangleAlert, Tv, Undo2, Users, VideoOff, type LucideIcon } from "lucide-react";
import { timeAgo } from "@/lib/status";
import type { Tone } from "./Status";

export const ALERT_LOOK: Record<Alert["kind"], { tone: Tone; icon: LucideIcon }> = {
  SOURCE_ERROR: { tone: "error", icon: CircleAlert },
  GUIDE_FAILING: { tone: "warning", icon: Tv },
  EXPIRING: { tone: "warning", icon: Clock },
  IDLE_DEVICE: { tone: "warning", icon: Moon },
  MIRROR_DOWN: { tone: "warning", icon: Server },
  STREAMS_FULL: { tone: "warning", icon: Users },
  NETWORK_UNDONE: { tone: "warning", icon: Undo2 },
  TV_PLAYBACK: { tone: "warning", icon: MonitorX },
  CHANNEL_DOWN: { tone: "warning", icon: VideoOff },
  BACKUP_OLD: { tone: "warning", icon: DatabaseBackup },
};

/** Alerts as compact message bars; resolved ones show when they cleared. */
export function AlertList({ alerts }: { alerts: Alert[] }) {
  return (
    <ul className="alert-list">
      {alerts.map((a) => {
        const { tone, icon: Icon } = a.resolvedAt ? { tone: "success" as const, icon: CircleCheck } : (ALERT_LOOK[a.kind] ?? { tone: "warning" as const, icon: TriangleAlert });
        return (
          <li key={a.id} className={`msgbar ${tone}${a.resolvedAt ? " resolved" : ""}`}>
            <Icon className="msgbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
            <div className="msgbar-body">
              <strong>{a.href ? <Link href={a.href}>{a.title}</Link> : a.title}</strong>
              {a.detail && <span>{a.detail}</span>}
            </div>
            <span className="msgbar-meta">
              {a.resolvedAt
                ? `Resolved ${timeAgo(a.resolvedAt)} · open ${Math.max(1, Math.round((a.resolvedAt.getTime() - a.openedAt.getTime()) / 3_600_000))} h`
                : `Since ${timeAgo(a.openedAt)}`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
