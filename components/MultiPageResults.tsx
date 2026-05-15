"use client";

import { useEffect, useMemo, useState } from "react";
import type { AnalyzeResponse } from "@/lib/types";
import { ResultsView } from "./ResultsView";

export type PageStatus = "pending" | "processing" | "done" | "failed";

export type PageEntry = {
  pageNumber: number;
  status: PageStatus;
  result?: AnalyzeResponse;
  error?: string;
};

type Props = {
  pages: PageEntry[];
};

type ViewMode = "list" | "single" | "spread";

/**
 * Multi-page results, with three layout modes:
 *
 *   • List    — vertical accordion. Each page is collapsible. Best for
 *               scanning status across many pages.
 *   • Single  — one completed page at a time, prev/next nav. Reading mode.
 *   • Spread  — two completed pages side by side (left + right, like an
 *               open book), prev/next advances by two.
 *
 * Pending / processing / failed pages don't show up in single/spread —
 * those modes only navigate through pages that have results to render.
 */
export function MultiPageResults({ pages }: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [navIndex, setNavIndex] = useState<number>(0);

  // Auto-expand the first completed page (List mode) if the user hasn't
  // manually touched any panel yet.
  useEffect(() => {
    if (Object.keys(expanded).length > 0) return;
    const firstDone = pages.find((p) => p.status === "done");
    if (firstDone) {
      setExpanded({ [firstDone.pageNumber]: true });
    }
  }, [pages, expanded]);

  function toggle(pageNumber: number) {
    setExpanded((prev) => ({ ...prev, [pageNumber]: !prev[pageNumber] }));
  }

  const total = pages.length;
  const donePages = useMemo(
    () => pages.filter((p) => p.status === "done" && p.result),
    [pages]
  );
  const doneCount = donePages.length;
  const failedCount = pages.filter((p) => p.status === "failed").length;
  const inFlight = pages.find((p) => p.status === "processing");

  // Clamp nav index whenever the done-page list shrinks/grows.
  useEffect(() => {
    if (viewMode === "single") {
      setNavIndex((i) => Math.min(Math.max(0, i), Math.max(0, doneCount - 1)));
    } else if (viewMode === "spread") {
      // Spread is paginated in pairs; index 0 → pages 0–1, 1 → 2–3, …
      const maxSpreadIndex = Math.max(0, Math.ceil(doneCount / 2) - 1);
      setNavIndex((i) => Math.min(Math.max(0, i), maxSpreadIndex));
    } else {
      setNavIndex(0);
    }
  }, [viewMode, doneCount]);

  return (
    <section className="flex flex-col gap-3">
      <header className="rounded-xl border border-border bg-surface px-5 py-4 shadow-soft flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
            {total > 1 ? "Multi-page run" : "Run"}
          </p>
          <h2 className="mt-0.5 text-base font-semibold text-textPrimary">
            {doneCount}/{total} page{total === 1 ? "" : "s"} complete
            {failedCount > 0 && (
              <span className="ml-2 text-danger">
                · {failedCount} failed
              </span>
            )}
          </h2>
        </div>

        <div className="flex items-center gap-3">
          {inFlight && (
            <div className="flex items-center gap-2 text-xs text-textSecondary">
              <span className="spinner" aria-hidden />
              processing page {inFlight.pageNumber}…
            </div>
          )}

          {/* View-mode segmented control. We always show it so the user
              can switch into reader modes as pages start completing. */}
          <div className="flex items-center gap-1 rounded-lg bg-surfaceAlt border border-border p-1">
            <ModeBtn
              active={viewMode === "list"}
              onClick={() => setViewMode("list")}
              label="List"
              title="Vertical accordion — see all pages with status"
            />
            <ModeBtn
              active={viewMode === "single"}
              onClick={() => setViewMode("single")}
              label="Single"
              title="One page at a time"
              disabled={doneCount === 0}
            />
            <ModeBtn
              active={viewMode === "spread"}
              onClick={() => setViewMode("spread")}
              label="Spread"
              title="Two pages side by side, like an open book"
              disabled={doneCount === 0}
            />
          </div>
        </div>
      </header>

      {viewMode === "list" && (
        <div className="flex flex-col gap-3">
          {pages.map((page) => (
            <PagePanel
              key={page.pageNumber}
              page={page}
              isExpanded={!!expanded[page.pageNumber]}
              onToggle={() => toggle(page.pageNumber)}
              soloPage={total === 1}
            />
          ))}
        </div>
      )}

      {viewMode === "single" && (
        <ReaderView
          mode="single"
          donePages={donePages}
          navIndex={navIndex}
          onNav={setNavIndex}
        />
      )}

      {viewMode === "spread" && (
        <ReaderView
          mode="spread"
          donePages={donePages}
          navIndex={navIndex}
          onNav={setNavIndex}
        />
      )}
    </section>
  );
}

function ModeBtn({
  active,
  onClick,
  label,
  title,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`tab-btn ${active ? "active" : ""} ${
        disabled ? "opacity-40 cursor-not-allowed" : ""
      }`}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {label}
    </button>
  );
}

function ReaderView({
  mode,
  donePages,
  navIndex,
  onNav,
}: {
  mode: "single" | "spread";
  donePages: PageEntry[];
  navIndex: number;
  onNav: (i: number) => void;
}) {
  const doneCount = donePages.length;
  if (doneCount === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-surfaceSubtle/60 px-6 py-10 text-center text-sm text-textSecondary">
        No completed pages yet. They&apos;ll appear here as the run finishes.
      </div>
    );
  }

  // Resolve which page(s) are visible right now.
  let visible: PageEntry[];
  let totalSpreads: number;
  if (mode === "single") {
    visible = [donePages[navIndex]].filter(Boolean);
    totalSpreads = doneCount;
  } else {
    // Spread: pair pages by their POSITION in the donePages list.
    const start = navIndex * 2;
    visible = [donePages[start], donePages[start + 1]].filter(
      Boolean
    ) as PageEntry[];
    totalSpreads = Math.ceil(doneCount / 2);
  }

  const canPrev = navIndex > 0;
  const canNext = navIndex < totalSpreads - 1;

  return (
    <div className="flex flex-col gap-3">
      <nav className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 shadow-soft">
        <button
          type="button"
          onClick={() => canPrev && onNav(navIndex - 1)}
          disabled={!canPrev}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-30 disabled:cursor-not-allowed hover:bg-surfaceAlt"
          aria-label="Previous"
        >
          <ArrowLeft />
          Previous
        </button>

        <div className="text-xs text-textSecondary tabular-nums">
          {mode === "single" ? (
            <>
              Page <strong className="text-textPrimary font-semibold">
                {visible[0]?.pageNumber}
              </strong>{" "}
              of {donePages[donePages.length - 1]?.pageNumber}
            </>
          ) : (
            <>
              {visible.length === 2 ? (
                <>
                  Pages{" "}
                  <strong className="text-textPrimary font-semibold">
                    {visible[0].pageNumber}–{visible[1].pageNumber}
                  </strong>
                </>
              ) : (
                <>
                  Page{" "}
                  <strong className="text-textPrimary font-semibold">
                    {visible[0]?.pageNumber}
                  </strong>
                </>
              )}{" "}
              · spread {navIndex + 1} of {totalSpreads}
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => canNext && onNav(navIndex + 1)}
          disabled={!canNext}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-30 disabled:cursor-not-allowed hover:bg-surfaceAlt"
          aria-label="Next"
        >
          Next
          <ArrowRight />
        </button>
      </nav>

      <div
        className={
          mode === "spread"
            ? "grid grid-cols-1 lg:grid-cols-2 gap-4"
            : "flex flex-col gap-4"
        }
      >
        {visible.map((page) => (
          <article
            key={page.pageNumber}
            className="rounded-2xl border border-border bg-surface overflow-hidden shadow-soft"
          >
            <div className="px-4 py-2 border-b border-border bg-surfaceSubtle text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
              Page {page.pageNumber}
            </div>
            <div className="p-4 bg-surfaceSubtle/40 flex flex-col gap-4">
              {page.result?.saved && (
                <SavedUrlBanner urlPath={page.result.saved.contentUrlPath} />
              )}
              {page.result && <ResultsView result={page.result} />}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function PagePanel({
  page,
  isExpanded,
  onToggle,
  soloPage,
}: {
  page: PageEntry;
  isExpanded: boolean;
  onToggle: () => void;
  soloPage: boolean;
}) {
  const canExpand = page.status === "done" && !!page.result;
  // A single-page run renders the ResultsView always expanded so users
  // don't have to click through one accordion just to see the result.
  const showBody = soloPage ? canExpand : isExpanded && canExpand;
  const score =
    page.result?.refinement?.bestScore != null
      ? Math.round(page.result.refinement.bestScore * 100)
      : null;

  return (
    <article className="rounded-2xl border border-border bg-surface overflow-hidden shadow-soft">
      <button
        type="button"
        onClick={onToggle}
        disabled={!canExpand}
        className={`w-full flex items-center justify-between gap-4 px-5 py-4 text-left ${
          canExpand
            ? "hover:bg-surfaceSubtle cursor-pointer"
            : "cursor-default"
        } transition-colors`}
      >
        <div className="flex items-center gap-4 min-w-0">
          <PageBadge status={page.status} />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-textPrimary">
              Page {page.pageNumber}
            </p>
            <p className="text-xs text-textSecondary mt-0.5 truncate">
              <StatusLabel page={page} score={score} />
            </p>
          </div>
        </div>
        {canExpand && !soloPage && (
          <span className="text-xs text-textSecondary inline-flex items-center gap-1 shrink-0">
            {isExpanded ? "Collapse" : "Expand"}
            <Chevron open={isExpanded} />
          </span>
        )}
      </button>

      {showBody && page.result && (
        <div className="border-t border-border bg-surfaceSubtle/40 p-5 flex flex-col gap-4">
          {page.result.saved && (
            <SavedUrlBanner urlPath={page.result.saved.contentUrlPath} />
          )}
          <ResultsView result={page.result} />
        </div>
      )}

      {page.status === "failed" && page.error && (
        <div className="border-t border-border bg-danger/5 px-5 py-3 text-xs text-danger">
          {page.error}
        </div>
      )}
    </article>
  );
}

/**
 * Surfaces the on-disk URL of the generated page so the user can paste
 * it into the Reader Workbench's "Page path" field. Uses the browser's
 * current origin (window.location.origin) so the URL stays correct when
 * the dev server is accessed from a LAN IP (e.g. 192.168.1.17:3000).
 */
function SavedUrlBanner({ urlPath }: { urlPath: string }) {
  const [absoluteUrl, setAbsoluteUrl] = useState<string>(urlPath);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const origin = window.location.origin;
    // ngrok's free tier injects a "You are about to visit" interstitial
    // HTML page on first cross-origin fetch — that page has no CORS
    // headers, so the Workbench's fetch fails with a misleading "missing
    // Access-Control-Allow-Origin" error. Adding this query param tells
    // ngrok to skip the warning and serve our content directly.
    const isNgrok = /\.ngrok-(free\.)?(dev|app)$|\.ngrok\.io$/.test(
      new URL(origin).hostname
    );
    const suffix = isNgrok ? "?ngrok-skip-browser-warning=true" : "";
    setAbsoluteUrl(`${origin}${urlPath}${suffix}`);
  }, [urlPath]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(absoluteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — user can still triple-click to select */
    }
  }

  return (
    <div className="rounded-xl border border-accent/30 bg-accent/5 px-4 py-3 flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-2 text-accent shrink-0">
        <LinkIcon />
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em]">
          Reader Workbench path
        </span>
      </div>
      <code className="flex-1 min-w-0 text-xs font-mono text-textPrimary truncate select-all">
        {absoluteUrl}
      </code>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface hover:bg-surfaceAlt text-xs font-medium text-textPrimary px-2.5 py-1 transition-colors"
          title="Copy URL"
        >
          {copied ? (
            <>
              <CheckMini /> Copied
            </>
          ) : (
            <>
              <CopyIcon /> Copy
            </>
          )}
        </button>
        <a
          href={urlPath}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface hover:bg-surfaceAlt text-xs font-medium text-textPrimary px-2.5 py-1 transition-colors"
          title="Open content.html in a new tab"
        >
          <OpenIcon /> Open
        </a>
      </div>
    </div>
  );
}

function LinkIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}
function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}
function CheckMini() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
function OpenIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

function PageBadge({ status }: { status: PageStatus }) {
  const styles =
    status === "done"
      ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
      : status === "processing"
      ? "bg-accent/10 text-accent border-accent/20"
      : status === "failed"
      ? "bg-danger/10 text-danger border-danger/20"
      : "bg-surfaceAlt text-textMuted border-border";
  return (
    <span
      className={`inline-flex items-center justify-center h-9 w-9 rounded-full border text-xs font-semibold ${styles}`}
      aria-hidden
    >
      {status === "processing" ? (
        <span className="spinner" />
      ) : status === "done" ? (
        <CheckIcon />
      ) : status === "failed" ? (
        <XIcon />
      ) : (
        <ClockIcon />
      )}
    </span>
  );
}

function StatusLabel({
  page,
  score,
}: {
  page: PageEntry;
  score: number | null;
}) {
  if (page.status === "pending") return <>queued</>;
  if (page.status === "processing") return <>generating responsive page…</>;
  if (page.status === "failed") return <>failed — see details below</>;
  // done
  const sections = page.result?.components.length ?? 0;
  const refIters = page.result?.refinement?.iterations.length ?? 0;
  return (
    <>
      {sections} sections detected
      {score != null && <> · {score}% pixel match</>}
      {refIters > 1 && <> · {refIters - 1} refinement pass{refIters - 1 === 1 ? "" : "es"}</>}
    </>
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

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
function XIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15 14" />
    </svg>
  );
}
function ArrowLeft() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 12H5" />
      <path d="m12 19-7-7 7-7" />
    </svg>
  );
}
function ArrowRight() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}
