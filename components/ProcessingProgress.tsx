import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatProgressPercent } from "../utils/formatters";
import type { VideoItem } from "../utils/video";

type ProcessingProgressProps = {
  items: VideoItem[];
};

const normalizeProgressValue = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  const scaled = numeric <= 1 ? numeric * 100 : numeric;
  return Math.min(100, Math.max(0, scaled));
};

const ProcessingProgress = ({ items }: ProcessingProgressProps) => {
  const activeItems = items.filter((item) => {
    const status = (item.status || "").toLowerCase();
    return status === "in_progress" || status === "queued";
  });

  if (!activeItems.length) return null;

  return (
    <div className="mb-4 rounded-xl border border-border/60 bg-card/85 p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
        Processing
      </div>
      <div className="flex flex-col gap-3">
        {activeItems.map((item) => {
          const normalized = normalizeProgressValue(item.progress);
          const percentLabel =
            normalized !== null ? formatProgressPercent(normalized) ?? "" : "";
          const title =
            item.title?.toString().trim() || "Processing video";
          return (
            <div
              key={item.id}
              className="space-y-2 rounded-lg border border-border/60 bg-muted/40 px-3 py-2"
            >
              <div className="flex items-center justify-between gap-2 text-sm text-foreground">
                <span className="truncate" title={title}>
                  {title}
                </span>
                <span className="text-[11px] font-semibold text-amber-700">
                  {percentLabel ? `Processing ${percentLabel}%` : "Processing…"}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-amber-100">
                <div
                  className={cn(
                    "h-full rounded-full bg-amber-500 transition-all duration-300 ease-out",
                    percentLabel ? "" : "animate-pulse"
                  )}
                  style={{
                    width: percentLabel ? `${normalized ?? 0}%` : "40%",
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default ProcessingProgress;
