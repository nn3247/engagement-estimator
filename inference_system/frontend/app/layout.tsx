import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "集中度アシスト",
  description: "Webカメラから集中度をリアルタイム推定し、講義視聴を支援するシステム",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ja" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-[#F7F6F2] text-[#18181B] overflow-x-hidden">
        {children}
      </body>
    </html>
  );
}
