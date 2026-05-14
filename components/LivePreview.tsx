"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  doc: string;
  /** Initial height before content is measured. */
  fallbackHeight?: number;
  /** Hard cap on how tall the iframe can grow. */
  maxHeight?: number;
  /**
   * Browser-style zoom factor (1.0 = 100%). Applied via the iframe's
   * documentElement.style.zoom — that's what Chrome's Ctrl+/Ctrl- does
   * internally: content gets visually bigger AND layout reflows at the
   * new effective viewport (unlike CSS transform: scale, which makes
   * things bigger without reflowing).
   */
  zoom?: number;
};

/**
 * Auto-height sandboxed iframe that renders a complete HTML document.
 *
 * The iframe always fills 100% of its parent's width, so the *responsive*
 * behavior is controlled by giving it a parent with the desired width.
 * `ResizableFrame` does exactly that.
 */
export function LivePreview({
  doc,
  fallbackHeight = 480,
  maxHeight = 4200,
  zoom = 1,
}: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>(fallbackHeight);

  useEffect(() => {
    setHeight(fallbackHeight);
  }, [doc, fallbackHeight]);

  function measure() {
    const frame = iframeRef.current;
    if (!frame) return;
    try {
      const innerDoc = frame.contentDocument;
      if (!innerDoc) return;

      // Prefer the .page-root's actual rendered bottom over body.scrollHeight.
      // The model often emits `min-height: 100vh` on either body or page-root,
      // which inflates scrollHeight to the iframe's current viewport — a moving
      // target that we then match again, leaving a long blank tail.
      const root = innerDoc.querySelector(".page-root") as HTMLElement | null;
      let measured = 0;
      if (root) {
        const rect = root.getBoundingClientRect();
        // rect.bottom is relative to the viewport; add scrollY to get document-space.
        measured = Math.ceil(
          rect.bottom + (innerDoc.defaultView?.scrollY ?? 0)
        );
      }
      if (measured <= 0) {
        measured = Math.max(
          innerDoc.body?.scrollHeight ?? 0,
          innerDoc.documentElement?.scrollHeight ?? 0
        );
      }
      if (measured > 0) {
        setHeight(Math.min(maxHeight, Math.max(220, measured + 16)));
      }
    } catch {
      // Cross-origin — keep fallback height.
    }
  }

  function handleLoad() {
    measure();
    setTimeout(measure, 250);
    setTimeout(measure, 800);
  }

  // Re-measure when the parent's width changes (so vertical reflow
  // updates the iframe height).
  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(() => {
      // Tiny debounce: measure once after a layout settle.
      setTimeout(measure, 60);
    });
    obs.observe(frame);
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  // Apply browser-style zoom to the iframe's inner document. The `zoom`
  // CSS property reflows content at the new effective viewport size
  // (Chrome / Safari / Edge behaviour). We re-apply on every change to
  // either the zoom level or the document itself.
  useEffect(() => {
    const frame = iframeRef.current;
    if (!frame) return;
    let cancelled = false;
    function apply() {
      if (cancelled) return;
      const f = iframeRef.current;
      try {
        const innerDoc = f?.contentDocument;
        if (!innerDoc?.documentElement) return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (innerDoc.documentElement.style as any).zoom = String(zoom);
        setTimeout(measure, 30);
        setTimeout(measure, 200);
      } catch {
        /* cross-origin, ignore */
      }
    }
    // Apply once immediately (covers re-renders without a load event),
    // and again after onLoad has fired so we cover the first-paint case.
    apply();
    const t = setTimeout(apply, 80);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, doc]);

  return (
    <iframe
      ref={iframeRef}
      title="Generated unified preview"
      srcDoc={doc}
      sandbox="allow-same-origin"
      onLoad={handleLoad}
      style={{
        width: "100%",
        height: `${height}px`,
        border: "0",
        display: "block",
        background: "white",
      }}
    />
  );
}
