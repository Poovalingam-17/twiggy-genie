import type { Metadata } from "next";
import { Anek_Latin } from "next/font/google";
import "./globals.css";

const anekLatin = Anek_Latin({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-anek-latin",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Twiggy Genie — The order slip",
  description: "Indian food ordering counter powered by code-enforced safety rules and MCP.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={anekLatin.variable}>
      <body className="min-h-screen font-sans antialiased">{children}</body>
    </html>
  );
}
