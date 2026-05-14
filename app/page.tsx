import { Studio } from "@/components/Studio";
import { WorkbenchLauncher } from "@/components/WorkbenchLauncher";

export default function Home() {
  return (
    <main className="min-h-screen">
      <header className="hero-grain">
        <div className="mx-auto max-w-6xl px-6 pt-20 pb-14">
          <div className="flex items-center justify-between flex-wrap gap-3 mb-7">
            <span className="chip">
              <span className="dot" />
              PDF → Responsive HTML · Page Agent
            </span>
            <WorkbenchLauncher />
          </div>
          <h1 className="text-[2.5rem] md:text-[3.25rem] font-semibold tracking-[-0.02em] text-textPrimary max-w-3xl leading-[1.05]">
            Turn a PDF screenshot into one
            <span className="text-accent"> responsive </span>
            HTML page.
          </h1>
          <p className="mt-5 text-textSecondary max-w-2xl text-[15px] leading-relaxed">
            Upload a PDF and an image of the page. The agent decomposes the
            layout into sections, uses each crop as zoom-in reference, and
            generates a single self-contained HTML+CSS page that mirrors the
            design and reflows from desktop down to mobile.
          </p>
        </div>
      </header>

      <section className="mx-auto max-w-6xl px-6 py-12">
        <Studio />
      </section>

      <footer className="border-t border-border bg-surface/40">
        <div className="mx-auto max-w-6xl px-6 py-6 text-xs text-textMuted flex flex-wrap items-center justify-between gap-3">
          <span>
            Built with Next.js 15 · Anthropic Claude · sharp · pdf-parse
          </span>
          <span>Bring your own ANTHROPIC_API_KEY in .env.local</span>
        </div>
      </footer>
    </main>
  );
}
