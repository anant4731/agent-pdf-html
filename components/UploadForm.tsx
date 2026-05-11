"use client";

import { useRef, useState } from "react";

type Props = {
  onSubmit: (files: { pdf: File; image: File }) => void;
  loading: boolean;
  progressNote?: string | null;
};

export function UploadForm({ onSubmit, loading, progressNote }: Props) {
  const [pdf, setPdf] = useState<File | null>(null);
  const [image, setImage] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  function handleImageChange(file: File | null) {
    setImage(file);
    if (imagePreview) URL.revokeObjectURL(imagePreview);
    if (file) {
      const url = URL.createObjectURL(file);
      setImagePreview(url);
    } else {
      setImagePreview(null);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pdf && image) onSubmit({ pdf, image });
  }

  const canSubmit = !!pdf && !!image && !loading;

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-2xl border border-border bg-surface p-6 shadow-soft"
    >
      <div className="grid md:grid-cols-2 gap-5">
        <DropTile
          label="PDF document"
          accept="application/pdf"
          inputRef={pdfInputRef}
          file={pdf}
          onFile={setPdf}
          icon={<PdfIcon />}
          hint="Drop a .pdf or click to browse"
        />

        <DropTile
          label="Image of the PDF page"
          accept="image/png,image/jpeg,image/webp"
          inputRef={imageInputRef}
          file={image}
          onFile={handleImageChange}
          icon={<ImageIcon />}
          hint="PNG / JPG / WEBP — a screenshot or render"
          previewUrl={imagePreview}
        />
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-border/70">
        <p className="text-xs text-textMuted max-w-md leading-relaxed">
          The image is the visual ground truth. The PDF gives the model
          accurate text content. Both are processed server-side.
        </p>
        <button
          type="submit"
          disabled={!canSubmit}
          className="inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium transition-all disabled:opacity-40 disabled:cursor-not-allowed bg-accent hover:bg-accentMuted active:bg-accentDark text-white shadow-soft hover:shadow-elev"
        >
          {loading && <span className="spinner" aria-hidden />}
          {loading ? "Analyzing…" : "Analyze & generate"}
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

function ImageIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="m21 15-5-5-9 9" />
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
