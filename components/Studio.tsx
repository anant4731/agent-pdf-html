"use client";

import { useState } from "react";
import type { AnalyzeResponse } from "@/lib/types";
import { UploadForm, type UploadSubmission } from "./UploadForm";
import { MultiPageResults, type PageEntry } from "./MultiPageResults";

export function Studio() {
  /** Per-page progress list. Always non-empty during/after a run. */
  const [pages, setPages] = useState<PageEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [topError, setTopError] = useState<string | null>(null);
  const [progressNote, setProgressNote] = useState<string | null>(null);

  /**
   * Fire one /api/analyze call for a specific page. Updates the entry's
   * status as it transitions pending → processing → done / failed.
   */
  async function analyzePage(
    pdf: File,
    pageNumber: number
  ): Promise<AnalyzeResponse> {
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber ? { ...p, status: "processing" } : p
      )
    );
    const formData = new FormData();
    formData.append("pdf", pdf);
    formData.append("pageIndex", String(pageNumber));

    const res = await fetch("/api/analyze", {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody && errBody.error) ||
          `Request failed with status ${res.status}`
      );
    }
    const data: AnalyzeResponse = await res.json();
    setPages((prev) =>
      prev.map((p) =>
        p.pageNumber === pageNumber
          ? { ...p, status: "done", result: data }
          : p
      )
    );
    return data;
  }

  async function handleSubmit(submission: UploadSubmission) {
    setRunning(true);
    setTopError(null);
    setPages([]);

    try {
      if (submission.mode === "single") {
        // Single-page mode: one request, one entry.
        const seed: PageEntry = {
          pageNumber: submission.pageNumber,
          status: "processing",
        };
        setPages([seed]);
        setProgressNote(
          `Rendering page ${submission.pageNumber}, mapping sections, generating responsive HTML…`
        );
        try {
          await analyzePage(submission.pdf, submission.pageNumber);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unknown error";
          setPages((prev) =>
            prev.map((p) =>
              p.pageNumber === submission.pageNumber
                ? { ...p, status: "failed", error: msg }
                : p
            )
          );
          throw err;
        }
      } else {
        // All-pages mode: process page 1 first to learn the total page
        // count from the response, then queue the rest sequentially.
        console.log("[studio] all-pages mode: starting with page 1");
        setPages([{ pageNumber: 1, status: "processing" }]);
        setProgressNote("Rendering page 1 of the PDF…");
        let first: AnalyzeResponse;
        try {
          first = await analyzePage(submission.pdf, 1);
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unknown error";
          setPages([{ pageNumber: 1, status: "failed", error: msg }]);
          throw err;
        }
        // Use `||` not `??` — pdfPageCount can come back as 0 from a
        // failed/timed-out reportPdf call, and `0 ?? 1` evaluates to 0,
        // which would silently skip every subsequent page.
        const pageCount = first.grounding?.pdfPageCount || 1;
        console.log(
          `[studio] page 1 done. pdfPageCount from server = ${first.grounding?.pdfPageCount}, will process ${pageCount} page(s) total`
        );

        if (pageCount > 1) {
          // Seed pending entries for pages 2..N so the user immediately
          // sees the full queue.
          setPages((prev) => {
            const queue: PageEntry[] = [];
            for (let p = 2; p <= pageCount; p++) {
              queue.push({ pageNumber: p, status: "pending" });
            }
            return [...prev, ...queue];
          });

          for (let p = 2; p <= pageCount; p++) {
            setProgressNote(
              `Processing page ${p} of ${pageCount}… (each page is its own analyze + refine cycle)`
            );
            try {
              await analyzePage(submission.pdf, p);
            } catch (err) {
              const msg =
                err instanceof Error ? err.message : "Unknown error";
              setPages((prev) =>
                prev.map((entry) =>
                  entry.pageNumber === p
                    ? { ...entry, status: "failed", error: msg }
                    : entry
                )
              );
              // Keep going — one page failing shouldn't halt the rest.
            }
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      setTopError(msg);
    } finally {
      setRunning(false);
      setProgressNote(null);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <UploadForm
        onSubmit={handleSubmit}
        loading={running}
        progressNote={progressNote}
      />

      {topError && (
        <div className="rounded-xl border border-danger/30 bg-danger/5 px-5 py-4 text-sm text-danger">
          <p className="font-medium mb-1">Something went wrong</p>
          <p className="text-danger/90">{topError}</p>
        </div>
      )}

      {pages.length > 0 && <MultiPageResults pages={pages} />}
    </div>
  );
}
