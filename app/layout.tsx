import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "People's Priorities | Civic Intelligence Platform",
    template: "%s | People's Priorities",
  },
  description:
    "A citizen-first civic intelligence platform that turns multilingual community feedback into transparent, evidence-backed development priorities.",
  applicationName: "People's Priorities",
  keywords: [
    "People's Priorities",
    "CivicTech",
    "Citizen feedback",
    "Public service intelligence",
    "AI development priorities",
    "India",
  ],
  openGraph: {
    title: "People's Priorities | Civic Intelligence Platform",
    description:
      "Turn citizen voice into evidence-backed development decisions.",
    type: "website",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
