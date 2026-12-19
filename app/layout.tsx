import Sidebar from "./components/sidebar";
import Header from "./components/header";
import Player from "./components/player";
import MobileNav from "./components/MobileNav";
import ThemeProvider from "./components/ThemeProvider";
import { Roboto } from "next/font/google";
import type { Viewport } from "next";
import "./globals.css";

const roboto = Roboto({
  subsets: ["latin"],
  weight: ["400", "500", "700", "900"],
  variable: "--font-roboto",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={roboto.variable}>
      <body
        className="font-sans h-dvh bg-black text-white antialiased overflow-hidden"
      >
        <ThemeProvider>
          <div className="flex h-dvh w-full">
            {/* Sidebar: static on lg+, slide-in drawer below lg */}
            <Sidebar />

            <div className="flex flex-col flex-1 min-w-0 h-full">
              <Header />

              {/* Phones: clear tab bar (4rem) + player bar (5rem) */}
              <main
                className="
                  flex-1 min-h-0 overflow-y-auto overscroll-contain
                  pt-16
                  pb-[calc(10rem+env(safe-area-inset-bottom))]
                  lg:pb-28
                  px-4 sm:px-5 md:px-6 lg:px-8
                "
              >
                {children}
              </main>
            </div>
          </div>

          {/* Phone-only bottom tabs */}
          <MobileNav />

          {/* Player portals itself to <body> */}
          <Player />
        </ThemeProvider>
      </body>
    </html>
  );
}