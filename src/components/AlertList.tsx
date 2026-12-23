import Link from "next/link";
import type { Alert } from "@prisma/client";
import { CircleAlert, CircleCheck, Clock, DatabaseBackup, MonitorX, Moon, Server, TriangleAlert, Tv, Undo2, Users, VideoOff, type LucideIcon } from "lucide-react";
import { timeAgo } from "@/lib/status";
import type { Tone } from "./Status";

const ALERT_LOOK: Record<Alert["kind"], { tone: Tone; icon: LucideIcon }> = {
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

/** What the button of an alert opens, from its link. */
function openLabel(href: string) {
  if (href.startsWith("/admin/sources")) return "Open playlist";
  if (href.startsWith("/admin/users")) return "Open People";
  if (href.startsWith("/admin/guides")) return "Open Guide";
  if (href.startsWith("/admin/settings/network")) return "Open Network";
  return "Open Settings";
}

/** "20 minutes", "1 hour", "3 days" */
function lasted(ms: number) {
  const min = Math.max(1, Math.round(ms / 60_000));
  const [n, unit] = min < 60 ? [min, "minute"] : min < 48 * 60 ? [Math.round(min / 60), "hour"] : [Math.round(min / 1440), "day"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** Alerts as rows in a card. With `buttons`, each open one gets a button to where it's fixed (the Alerts page). */
export function AlertList({ alerts, buttons = false }: { alerts: Alert[]; buttons?: boolean }) {
  return (
    <ul className="alert-list">
      {alerts.map((a) => {
        const { tone, icon: Icon } = a.resolvedAt ? { tone: "success" as const, icon: CircleCheck } : (ALERT_LOOK[a.kind] ?? { tone: "warning" as const, icon: TriangleAlert });
        return (
          <li key={a.id} className={`msgbar ${tone}${a.resolvedAt ? " resolved" : ""}`}>
            <Icon className="msgbar-icon" size={16} strokeWidth={2} aria-hidden="true" />
            <div className="msgbar-body">
              <strong>{a.href ? <Link href={a.href}>{a.title}</Link> : a.title}</strong>
              {a.resolvedAt ? (
                <span>Fixed {timeAgo(a.resolvedAt)} · lasted {lasted(a.resolvedAt.getTime() - a.openedAt.getTime())}</span>
              ) : (
                a.detail && <span>{a.detail}</span>
              )}
            </div>
            {a.resolvedAt ? <span className="pill success">Fixed</span> : <span className="msgbar-meta">Since {timeAgo(a.openedAt)}</span>}
            {buttons && !a.resolvedAt && a.href && (
              <Link href={a.href} className="button-link secondary" aria-label={`${openLabel(a.href)}: ${a.title}`}>{openLabel(a.href)}</Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
