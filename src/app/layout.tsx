import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "TV Tender", template: "%s · TV Tender" },
  description: "Self-hosted IPTV guide and playlist manager",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
