import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "KYRON · Team Knowledge",
  description: "Know what happened. Understand why.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="th">
      <body className="min-h-dvh bg-canvas font-sans text-base text-text antialiased">
        {children}
      </body>
    </html>
  );
}
