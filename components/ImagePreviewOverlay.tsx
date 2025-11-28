"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ImagePreviewOverlayProps {
  isOpen: boolean;
  url: string | null;
  label?: string;
  title?: string;
  onClose: () => void;
}

const ImagePreviewOverlay = ({
  isOpen,
  url,
  label,
  title,
  onClose,
}: ImagePreviewOverlayProps) => {
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen || !url) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/75 px-4 py-8 backdrop-blur"
      role="dialog"
      aria-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-border/60 bg-card/95 shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-4">
          <div className="min-w-0">
            {label ? (
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                {label}
              </div>
            ) : null}
            {title ? (
              <div className="truncate text-lg font-semibold text-foreground">
                {title}
              </div>
            ) : null}
            {!title && !label ? (
              <div className="text-sm text-muted-foreground">Image preview</div>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            className="h-9 w-9 rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Close image preview"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-1 items-center justify-center bg-black p-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt={label || "Image preview"}
            className={cn(
              "max-h-full max-w-full rounded-xl shadow-lg",
              "object-contain"
            )}
          />
        </div>
      </div>
    </div>
  );
};

export default ImagePreviewOverlay;
