import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "QuizDX",
  description: "ピリオド制・早押しサバイバルクイズ",
};
export const viewport: Viewport = { themeColor: "#0f172a" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body className="min-h-dvh bg-slate-900 text-slate-100 antialiased">{children}</body>
    </html>
  );
}
