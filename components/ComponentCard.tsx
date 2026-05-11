"use client";

import type { AnalyzedComponent } from "@/lib/types";

type Props = {
  component: AnalyzedComponent;
  index: number;
  accent: string;
};

export function ComponentCard({ component, index, accent }: Props) {
  return (
    <article className="rounded-xl border border-border bg-surface overflow-hidden flex flex-col shadow-soft card-hover">
      <div
        className="px-4 py-3 border-b border-border flex items-center gap-2 bg-surfaceSubtle"
        style={{ borderLeft: `3px solid ${accent}` }}
      >
        <span className="rounded-md bg-white border border-border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-textSecondary">
          #{String(index).padStart(2, "0")}
        </span>
        <span
          className="text-[11px] uppercase tracking-[0.08em] font-medium"
          style={{ color: accent }}
        >
          {component.role}
        </span>
        <span className="ml-auto text-[11px] text-textMuted font-mono">
          {component.croppedWidth}×{component.croppedHeight}
        </span>
      </div>

      <div className="bg-[#f8f9fc] border-b border-border">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={component.croppedImage}
          alt={component.name}
          className="block w-full h-auto max-h-[320px] object-contain"
        />
      </div>

      <div className="px-4 py-3 flex-1 flex flex-col">
        <h4 className="text-sm font-semibold text-textPrimary">
          {component.name}
        </h4>
        {component.description && (
          <p className="mt-1 text-xs text-textSecondary leading-relaxed line-clamp-3">
            {component.description}
          </p>
        )}
      </div>
    </article>
  );
}
