"use client";

import { useRef, useState } from "react";

export type UploadSubmission =
  | { pdf: File; mode: "single"; pageNumber: number }
  | { pdf: File; mode: "all" };

type Props = {
  onSubmit: (data: UploadSubmission) => void;
  loading: boolean;
  progressNote?: string | null;
};

export function UploadForm({ onSubmit, loading, progressNote }: Props) {
  const [pdf, setPdf] = useState<File | null>(null);
  // 1-based to match what users see in PDF viewers.
  const [pageNumber, setPageNumber] = useState<number>(1);
  // All-pages is the default: it's the headline feature for multi-page
  // PDFs. Uncheck to limit the run to the single page specified above.
  const [allPages, setAllPages] = useState<boolean>(true);

  const pdfInputRef = useRef<HTMLInputElement>(null);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pdf) return;
    if (allPages) {
      onSubmit({ pdf, mode: "all" });
    } else {
      onSubmit({
        pdf,
        mode: "single",
        pageNumber: Math.max(1, pageNumber || 1),
      });
    }
  }

  const canSubmit = !!pdf && !loading;

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-border bg-surface p-6 shadow-soft"
    >
      <div className="grid md:grid-cols-[1fr_auto] gap-5 items-end">
        <DropTile
          label="PDF document"
          accept="application/pdf"
          inputRef={pdfInputRef}
          file={pdf}
          onFile={setPdf}
          icon={<PdfIcon />}
          hint="Drop a .pdf or click to browse"
        />

        <div className="md:w-32">
          <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
            Page
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            value={pageNumber}
            onChange={(e) => {
              const n = parseInt(e.target.value, 10);
              setPageNumber(Number.isFinite(n) && n > 0 ? n : 1);
            }}
            className={`w-full h-[72px] rounded-xl border border-border bg-surfaceAlt px-4 text-2xl font-semibold text-textPrimary text-center focus:outline-none focus:ring-2 focus:ring-accent focus:border-accent transition disabled:opacity-40 disabled:cursor-not-allowed`}
            disabled={loading || allPages}
            aria-label="Page number to convert"
          />
          <p className="mt-1 text-[11px] text-textMuted text-center">
            {allPages ? "ignored" : "1-based"}
          </p>
        </div>
      </div>

      {/* All-pages toggle */}
      <label
        className={`mt-4 flex items-center gap-3 rounded-xl border px-4 py-3 cursor-pointer transition-colors ${
          allPages
            ? "border-accent bg-accent/5"
            : "border-border bg-surfaceSubtle hover:border-borderStrong"
        } ${loading ? "opacity-60 cursor-not-allowed" : ""}`}
      >
        <input
          type="checkbox"
          checked={allPages}
          onChange={(e) => setAllPages(e.target.checked)}
          disabled={loading}
          className="h-4 w-4 accent-accent"
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-textPrimary">
            Convert every page in the PDF
          </p>
          <p className="text-xs text-textSecondary mt-0.5">
            Pages are processed one at a time and appear below as they
            finish. Multi-page PDFs may take several minutes total.
          </p>
        </div>
      </label>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border/70">
        <p className="text-xs text-textMuted max-w-md leading-relaxed">
          We render the selected page(s) server-side and use them as the
          visual ground truth. The PDF&apos;s text layer + fonts feed the
          model directly.
        </p>
        <button
          type="submit"
          disabled={!canSubmit}
          className="inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-accent hover:bg-accentMuted active:bg-accentDark text-white shadow-soft hover:shadow-elev"
        >
          {loading && <span className="spinner" aria-hidden />}
          {loading
            ? "Analyzing…"
            : allPages
            ? "Analyze all pages"
            : "Analyze & generate"}
          {!loading && <ArrowRight />}
        </button>
      </div>

      {progressNote && (
        <p className="mt-4 text-xs text-textSecondary flex items-center gap-2">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
          {progressNote}
        </p>
      )}
    </form>
  );
}

type TileProps = {
  label: string;
  accept: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  file: File | null;
  onFile: (f: File | null) => void;
  icon: React.ReactNode;
  hint: string;
  previewUrl?: string | null;
};

function DropTile({
  label,
  accept,
  inputRef,
  file,
  onFile,
  icon,
  hint,
  previewUrl,
}: TileProps) {
  const [dragging, setDragging] = useState(false);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-textMuted">
          {label}
        </span>
        {file && (
          <button
            type="button"
            className="text-[11px] text-textSecondary hover:text-textPrimary transition-colors"
            onClick={() => {
              onFile(null);
              if (inputRef.current) inputRef.current.value = "";
            }}
          >
            clear
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) onFile(dropped);
        }}
        className={`dropzone w-full rounded-xl px-5 py-5 text-left flex items-center gap-4 ${
          dragging ? "is-dragging" : ""
        }`}
      >
        <div className="h-14 w-14 rounded-lg bg-surfaceAlt flex items-center justify-center overflow-hidden shrink-0 border border-border">
          {previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={previewUrl}
              alt="preview"
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="text-accent">{icon}</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-textPrimary font-medium truncate">
            {file ? file.name : hint}
          </p>
          <p className="text-xs text-textMuted mt-0.5">
            {file
              ? `${(file.size / 1024).toFixed(1)} KB`
              : "or drag and drop here"}
          </p>
        </div>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => onFile(e.target.files?.[0] ?? null)}
      />
    </div>
  );
}

function PdfIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <path d="M9 13h1.5a1.5 1.5 0 0 1 0 3H9v-3z" />
      <path d="M14 13v3" />
      <path d="M14 14.5h2" />
    </svg>
  );
}

function ArrowRight() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}
