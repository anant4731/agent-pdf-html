import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PDF → Responsive HTML — Page Agent",
  description:
    "Upload a PDF and a screenshot of it. The agent decomposes the layout into components and generates a single responsive HTML+CSS page.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="font-sans antialiased bg-background text-textPrimary">
        {children}
      </body>
    </html>
  );
}
