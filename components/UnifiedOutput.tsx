"use client";

import { useMemo, useState } from "react";
import type { GeneratedCode } from "@/lib/claude";
import { buildFullDocument } from "@/lib/document";
import { ResizableFrame } from "./ResizableFrame";
import { CodePanel } from "./CodePanel";

type Tab = "preview" | "html" | "css";

type Props = {
  unifiedPage: GeneratedCode | null;
  unifiedError?: string;
};

export function UnifiedOutput({ unifiedPage, unifiedError }: Props) {
  const [tab, setTab] = useState<Tab>("preview");

  const fullDoc = useMemo(() => {
    if (!unifiedPage) return "";
    return buildFullDocument(unifiedPage.html, unifiedPage.css);
  }, [unifiedPage]);

  function downloadCombined() {
    if (!unifiedPage) return;
    const blob = new Blob([fullDoc], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "generated-page.html";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <article className="rounded-2xl border border-border bg-surface overflow-hidden shadow-elev">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5 border-b border-border bg-gradient-to-b from-surface to-surfaceSubtle/40">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
            Generated output
          </p>
          <h2 className="mt-1 text-xl font-semibold text-textPrimary">
            Unified responsive page
          </h2>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-surfaceAlt border border-border p-1">
            <button
              type="button"
              className={`tab-btn ${tab === "preview" ? "active" : ""}`}
              onClick={() => setTab("preview")}
            >
              Preview
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "html" ? "active" : ""}`}
              onClick={() => setTab("html")}
            >
              HTML
            </button>
            <button
              type="button"
              className={`tab-btn ${tab === "css" ? "active" : ""}`}
              onClick={() => setTab("css")}
            >
              CSS
            </button>
          </div>
          {unifiedPage && (
            <button
              type="button"
              onClick={downloadCombined}
              className="text-xs px-3 py-1.5 rounded-lg border border-border bg-surface text-textPrimary hover:bg-surfaceAlt hover:border-borderStrong transition-colors inline-flex items-center gap-1.5"
              title="Download a single self-contained .html file"
            >
              <DownloadIcon /> .html
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="p-5">
        {!unifiedPage && unifiedError && (
          <div className="rounded-lg border border-warning/30 bg-warning/5 p-4 text-sm text-warning">
            <p className="font-medium mb-1">Generation failed</p>
            <p className="opacity-90 text-xs">{unifiedError}</p>
          </div>
        )}

        {unifiedPage && (
          <>
            {tab === "preview" && <ResizableFrame doc={fullDoc} />}

            {tab === "html" && (
              <CodePanel
                language="html"
                code={unifiedPage.html}
                filename="page.html"
              />
            )}
            {tab === "css" && (
              <CodePanel
                language="css"
                code={unifiedPage.css}
                filename="page.css"
              />
            )}

            {unifiedPage.notes && tab === "preview" && (
              <p className="mt-3 text-xs text-textMuted leading-relaxed">
                <span className="text-textPrimary font-medium">Note · </span>
                {unifiedPage.notes}
              </p>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function DownloadIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

