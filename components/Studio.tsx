"use client";

import { useState } from "react";
import type { AnalyzeResponse } from "@/lib/types";
import { UploadForm } from "./UploadForm";
import { ResultsView } from "./ResultsView";

export function Studio() {
  const [result, setResult] = useState<AnalyzeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progressNote, setProgressNote] = useState<string | null>(null);

  async function handleSubmit(files: { pdf: File; image: File }) {
    setLoading(true);
    setError(null);
    setResult(null);
    setProgressNote(
      "Reading the image, extracting PDF text, mapping sections, and asking Claude to generate one responsive page…"
    );

    try {
      const formData = new FormData();
      formData.append("pdf", files.pdf);
      formData.append("image", files.image);

      const res = await fetch("/api/analyze", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(
          errBody?.error || `Request failed with status ${res.status}`
        );
      }

      const data: AnalyzeResponse = await res.json();
      setResult(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      setError(message);
    } finally {
      setLoading(false);
      setProgressNote(null);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <UploadForm
        onSubmit={handleSubmit}
        loading={loading}
        progressNote={progressNote}
      />

      {error && (
        <div className="rounded-xl border border-danger/30 bg-danger/5 px-5 py-4 text-sm text-danger">
          <p className="font-medium mb-1">Something went wrong</p>
          <p className="text-danger/90">{error}</p>
        </div>
      )}

      {result && <ResultsView result={result} />}
    </div>
  );
}
