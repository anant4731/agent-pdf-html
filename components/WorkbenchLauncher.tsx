"use client";

import { useEffect, useState } from "react";

const WORKBENCH_URL = "https://reader2-content-workbench.comprodls.com/";

/**
 * A header button that pops a full-screen modal containing the external
 * Reader Workbench app embedded as an iframe.
 *
 * Heads-up: the workbench is on a different origin. If its server sends
 * `X-Frame-Options: DENY` / `frame-ancestors 'self'` headers, the iframe
 * will be visibly blank — the browser refuses to render the document.
 * We can't detect that programmatically (cross-origin restrictions
 * prevent us from peeking into the iframe), so we keep an "Open in new
 * tab" link in the modal header as a graceful fallback.
 */
export function WorkbenchLauncher() {
  const [open, setOpen] = useState(false);

  // Close-on-escape + scroll lock while open.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-full bg-surface border border-border px-4 py-1.5 text-xs font-medium text-textPrimary hover:bg-surfaceAlt hover:border-borderStrong transition-colors shadow-soft"
        title="Open Reader Workbench in a modal"
      >
        <BookOpenIcon />
        Open Reader Workbench
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[100] flex items-stretch justify-stretch bg-black/60 backdrop-blur-sm p-4 md:p-8"
          role="dialog"
          aria-modal="true"
          aria-label="Reader Workbench"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex flex-col w-full h-full max-w-[1440px] mx-auto rounded-2xl bg-surface border border-border overflow-hidden shadow-elev"
          >
            <header className="flex items-center justify-between gap-3 px-5 py-3 border-b border-border bg-surfaceSubtle shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <span className="inline-flex items-center justify-center h-8 w-8 rounded-lg bg-accent/10 text-accent">
                  <BookOpenIcon />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-textPrimary truncate">
                    Reader Workbench
                  </p>
                  <p className="text-[11px] text-textMuted font-mono truncate">
                    {WORKBENCH_URL}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={WORKBENCH_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs text-textSecondary hover:text-textPrimary px-3 py-1.5 rounded-lg border border-border bg-surface hover:bg-surfaceAlt transition-colors"
                  title="Open in a new browser tab"
                >
                  <ExternalLinkIcon />
                  New tab
                </a>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-border bg-surface hover:bg-surfaceAlt text-textSecondary hover:text-textPrimary transition-colors"
                  aria-label="Close (Esc)"
                  title="Close (Esc)"
                >
                  <XIcon />
                </button>
              </div>
            </header>

            <div className="relative flex-1 min-h-0 bg-white">
              {/* Fallback message that's only visible if the iframe fails
                  to cover it (i.e. the site refused to embed). Sits at
                  z-0; the iframe sits at z-10 so it covers this when
                  loaded successfully. */}
              <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-textSecondary z-0 pointer-events-none">
                <div className="pointer-events-auto max-w-sm">
                  <p className="mb-2 text-textPrimary font-medium">
                    If this stays blank…
                  </p>
                  <p className="mb-3 text-xs">
                    The Reader Workbench may be blocking embedding. Open
                    it in a new tab instead:
                  </p>
                  <a
                    href={WORKBENCH_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accentMuted text-white text-xs font-medium px-3 py-1.5 transition-colors"
                  >
                    <ExternalLinkIcon />
                    Open Reader Workbench
                  </a>
                </div>
              </div>
              <iframe
                src={WORKBENCH_URL}
                title="Reader Workbench"
                className="absolute inset-0 w-full h-full border-0 z-10"
                // Let the embedded app run normally (scripts, forms,
                // same-origin XHR). The workbench is a trusted host
                // chosen by the user, not a sandboxed preview.
                allow="clipboard-read; clipboard-write; fullscreen"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function BookOpenIcon() {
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
    >
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </svg>
  );
}

function ExternalLinkIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}
