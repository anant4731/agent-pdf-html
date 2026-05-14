"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LivePreview } from "./LivePreview";

const MIN_WIDTH = 320;
const PRESETS = [
  { label: "Mobile", width: 390 },
  { label: "Tablet", width: 768 },
  { label: "Laptop", width: 1024 },
  { label: "Desktop", width: 1280 },
] as const;

// Mirror Chrome's zoom menu. Min/max picked to stay useful for accessibility
// without making the page collapse to a single column at every viewport.
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;
const ZOOM_MIN = ZOOM_STEPS[0];
const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];

type Props = {
  doc: string;
};

/**
 * A draggable, breakpoint-aware preview frame.
 *
 * - Drag the left or right handle to fluidly resize the preview width.
 * - Click a preset (Mobile / Tablet / Laptop / Desktop / Full) to snap.
 * - The iframe inside the frame fills 100% width and auto-sizes height,
 *   so reflow happens for real — exactly as in a browser at that width.
 */
export function ResizableFrame({ doc }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [hostWidth, setHostWidth] = useState<number>(0);
  const [width, setWidth] = useState<number>(1024);
  const [dragging, setDragging] = useState<null | "left" | "right">(null);
  const [zoom, setZoom] = useState<number>(1);

  function bumpZoom(direction: 1 | -1) {
    setZoom((curr) => {
      const idx = ZOOM_STEPS.reduce(
        (best, z, i) =>
          Math.abs(z - curr) < Math.abs(ZOOM_STEPS[best] - curr) ? i : best,
        0
      );
      const next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + direction))];
      return next;
    });
  }
  const canZoomOut = zoom > ZOOM_MIN + 1e-6;
  const canZoomIn = zoom < ZOOM_MAX - 1e-6;

  const dragStateRef = useRef<{
    startX: number;
    startWidth: number;
    side: "left" | "right";
  } | null>(null);

  // Track the host width so we can clamp the preview width to it.
  useEffect(() => {
    if (!hostRef.current) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setHostWidth(entry.contentRect.width);
    });
    observer.observe(hostRef.current);
    return () => observer.disconnect();
  }, []);

  // First measurement: clamp initial width to fit.
  useEffect(() => {
    if (hostWidth > 0) {
      setWidth((curr) => Math.min(Math.max(curr, MIN_WIDTH), Math.max(MIN_WIDTH, hostWidth)));
    }
  }, [hostWidth]);

  const maxWidth = Math.max(MIN_WIDTH, hostWidth);

  const onPointerDown = useCallback(
    (side: "left" | "right") =>
      (e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStateRef.current = {
          startX: e.clientX,
          startWidth: width,
          side,
        };
        setDragging(side);
      },
    [width]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      // Both handles change centered width by ~2*dx so the device stays
      // anchored to the middle of the host.
      const delta = drag.side === "right" ? dx * 2 : -dx * 2;
      const next = Math.max(
        MIN_WIDTH,
        Math.min(maxWidth, drag.startWidth + delta)
      );
      setWidth(next);
    },
    [maxWidth]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        /* no-op */
      }
      dragStateRef.current = null;
      setDragging(null);
    },
    []
  );

  const onPresetClick = useCallback(
    (target: number | "full") => {
      if (target === "full") {
        setWidth(maxWidth);
      } else {
        setWidth(Math.min(target, maxWidth));
      }
    },
    [maxWidth]
  );

  const isFull = Math.abs(width - maxWidth) < 4;

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1 rounded-lg bg-surfaceAlt border border-border p-1 flex-wrap">
          {PRESETS.map((p) => {
            const active = !isFull && Math.abs(width - p.width) < 4;
            return (
              <button
                key={p.label}
                type="button"
                className={`tab-btn ${active ? "active" : ""}`}
                onClick={() => onPresetClick(p.width)}
                title={`${p.width}px`}
              >
                {p.label}
              </button>
            );
          })}
          <button
            type="button"
            className={`tab-btn ${isFull ? "active" : ""}`}
            onClick={() => onPresetClick("full")}
          >
            Full
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs text-textSecondary tabular-nums">
          {/* Browser-style zoom controls. Apply to the iframe's inner
              documentElement.style.zoom — content reflows at the new
              effective viewport, mirroring Ctrl+/Ctrl- in Chrome. */}
          <div className="flex items-center gap-0.5 rounded-lg bg-surfaceAlt border border-border p-0.5">
            <button
              type="button"
              className="tab-btn text-base px-2 disabled:opacity-30"
              onClick={() => bumpZoom(-1)}
              disabled={!canZoomOut}
              aria-label="Zoom out"
              title="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              className={`tab-btn font-mono ${
                Math.abs(zoom - 1) < 1e-6 ? "" : "active"
              }`}
              onClick={() => setZoom(1)}
              aria-label="Reset zoom to 100%"
              title="Reset zoom to 100%"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="tab-btn text-base px-2 disabled:opacity-30"
              onClick={() => bumpZoom(1)}
              disabled={!canZoomIn}
              aria-label="Zoom in"
              title="Zoom in"
            >
              +
            </button>
          </div>
          <span className="hidden sm:inline">Drag handles or pick a preset.</span>
          <span className="font-mono text-textPrimary font-semibold rounded-md bg-surfaceAlt border border-border px-2.5 py-1">
            {Math.round(width)}px
          </span>
        </div>
      </div>

      {/* Host — provides horizontal scroll if user drags wider than container */}
      <div
        ref={hostRef}
        className="rounded-xl border border-border bg-surfaceSubtle shadow-soft overflow-auto relative"
        style={{ padding: "20px", minHeight: 520 }}
      >
        {/* Grid backdrop for visual anchor */}
        <div
          aria-hidden
          className="absolute inset-0 pointer-events-none opacity-[0.45]"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgba(99,102,241,0.06) 1px, transparent 1px)",
            backgroundSize: "32px 32px",
          }}
        />

        <div
          className="relative mx-auto"
          style={{ width: `${width}px`, maxWidth: "100%" }}
        >
          {/* Left handle */}
          <ResizeHandle
            side="left"
            active={dragging === "left"}
            onPointerDown={onPointerDown("left")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
          {/* Right handle */}
          <ResizeHandle
            side="right"
            active={dragging === "right"}
            onPointerDown={onPointerDown("right")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />

          {/* Device frame */}
          <div
            className="relative rounded-2xl overflow-hidden bg-white border border-border"
            style={{
              boxShadow:
                "0 30px 80px -30px rgba(15, 23, 42, 0.22), 0 8px 18px rgba(15, 23, 42, 0.06)",
            }}
          >
            {/* Address-bar-ish chrome */}
            <div className="flex items-center gap-2 px-4 h-9 border-b border-border bg-surfaceSubtle">
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: "#ff605c" }}
              />
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: "#ffbd44" }}
              />
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: "#00ca4e" }}
              />
              <div className="ml-2 flex-1 h-5 rounded-md bg-surface border border-border flex items-center px-2">
                <span className="text-[11px] text-textMuted font-mono truncate">
                  preview://generated-page · {Math.round(width)}px
                </span>
              </div>
            </div>

            <LivePreview
              doc={doc}
              fallbackHeight={760}
              maxHeight={4200}
              zoom={zoom}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ResizeHandle({
  side,
  active,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  side: "left" | "right";
  active: boolean;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} edge`}
      className="absolute top-0 bottom-0 z-10 flex items-center justify-center group select-none touch-none"
      style={{
        width: 18,
        [side]: -9,
        cursor: "ew-resize",
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <div
        className="rounded-full transition-all"
        style={{
          width: active ? 6 : 4,
          height: 56,
          background: active ? "#5b4dff" : "#cdd2dc",
          boxShadow: active
            ? "0 0 0 4px rgba(91, 77, 255, 0.18)"
            : "0 1px 2px rgba(15, 23, 42, 0.08)",
        }}
      />
    </div>
  );
}
