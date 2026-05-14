"use client";

import { useState } from "react";
import type { AnalyzeResponse } from "@/lib/types";
import { ComponentCard } from "./ComponentCard";
import { UnifiedOutput } from "./UnifiedOutput";

type Props = { result: AnalyzeResponse };

const PALETTE = [
  "#5b4dff",
  "#0ea5e9",
  "#10b981",
  "#f43f5e",
  "#d97706",
  "#8b5cf6",
  "#3b82f6",
  "#ec4899",
  "#eab308",
  "#22c55e",
  "#06b6d4",
  "#ef4444",
];

export function ResultsView({ result }: Props) {
  // Detected-sections / reference material starts collapsed — most users
  // only need the unified output. Toggle to see the per-component crops
  // and the annotated overlay.
  const [showRefs, setShowRefs] = useState<boolean>(false);

  return (
    <div className="flex flex-col gap-6">
      {/* Primary deliverable: the unified responsive page */}
      <UnifiedOutput
        unifiedPage={result.unifiedPage}
        unifiedError={result.unifiedError}
      />

      {/* Reference panel */}
      <section className="rounded-2xl border border-border bg-surface overflow-hidden shadow-soft">
        <button
          type="button"
          onClick={() => setShowRefs((v) => !v)}
          className="w-full flex items-center justify-between gap-4 px-6 py-4 border-b border-border hover:bg-surfaceSubtle transition-colors text-left"
        >
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
              Reference material
            </p>
            <h2 className="mt-1 text-base font-semibold text-textPrimary">
              Detected sections used to inform the output
            </h2>
            <p className="mt-1 text-xs text-textSecondary">
              {result.components.length} sections ·{" "}
              {result.imageWidth}×{result.imageHeight}px source
            </p>
          </div>
          <span className="text-xs text-textSecondary inline-flex items-center gap-1">
            {showRefs ? "Hide" : "Show"}
            <Chevron open={showRefs} />
          </span>
        </button>

        {showRefs && (
          <div className="p-6 flex flex-col gap-6 bg-surfaceSubtle/40">
            <AnnotatedImage result={result} />

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {result.components.map((c, i) => (
                <ComponentCard
                  key={c.id}
                  component={c}
                  index={i + 1}
                  accent={PALETTE[i % PALETTE.length]}
                />
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{
        transform: open ? "rotate(180deg)" : "rotate(0deg)",
        transition: "transform 150ms ease",
      }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function AnnotatedImage({ result }: { result: AnalyzeResponse }) {
  return (
    <div className="relative w-full overflow-hidden rounded-xl border border-border bg-surface shadow-soft">
      <div className="relative w-full">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={result.fullImage}
          alt="Source"
          className="block w-full h-auto"
        />
        <svg
          viewBox={`0 0 ${result.imageWidth} ${result.imageHeight}`}
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full pointer-events-none"
        >
          {result.components.map((c, idx) => {
            const color = PALETTE[idx % PALETTE.length];
            return (
              <g key={c.id}>
                <rect
                  x={c.bbox.x}
                  y={c.bbox.y}
                  width={c.bbox.width}
                  height={c.bbox.height}
                  fill={color}
                  fillOpacity={0.06}
                  stroke={color}
                  strokeWidth={2}
                  strokeOpacity={0.95}
                />
                <text
                  x={c.bbox.x + 10}
                  y={c.bbox.y + 24}
                  fontSize={16}
                  fontWeight={700}
                  fill={color}
                  stroke="rgba(255,255,255,0.9)"
                  strokeWidth={3}
                  paintOrder="stroke"
                >
                  {idx + 1}. {c.name}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
