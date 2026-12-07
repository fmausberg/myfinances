import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { getSession } from "@/lib/session";
import { buildNavigation } from "@/lib/navigation/model";
import { NavigationShell } from "@/components/navigation-shell";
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
  title: "My Finances",
  description: "Your personal finance workspace.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Signed-out visitors (login/register) get the bare page without navigation.
  const session = await getSession();
  const navigation = session ? buildNavigation(session.user) : null;
  return (
    <html
      lang="de"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {navigation ? <NavigationShell data={navigation}>{children}</NavigationShell> : children}
      </body>
    </html>
  );
}
