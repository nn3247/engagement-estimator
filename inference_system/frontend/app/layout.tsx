import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "リアルタイム集中度推論システム",
  description: "Webカメラ映像とMediaPipe/rPPGを用いたリアルタイム集中度モニタリング",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#0f172a] text-[#f1f5f9]">
        {children}
      </body>
    </html>
  );
}
