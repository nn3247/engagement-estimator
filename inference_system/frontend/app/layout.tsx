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
      <body className="min-h-full flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}
