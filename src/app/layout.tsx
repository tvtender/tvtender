import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Inter (SIL Open Font License, fonts/OFL.txt), served from here: no page asks another site for a font.
const inter = localFont({ src: "./fonts/inter-latin.woff2", weight: "100 900", variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "TV Tender", template: "%s · TV Tender" },
  description: "Self-hosted IPTV guide and playlist manager",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  );
}
