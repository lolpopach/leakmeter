import type { Metadata } from "next";
import {
  IBM_Plex_Mono,
  IBM_Plex_Sans_KR,
  Instrument_Serif,
} from "next/font/google";
import "./globals.css";

const instrumentSerif = Instrument_Serif({
  weight: ["400"],
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-instrument-serif",
  display: "swap",
});

const ibmPlexSansKr = IBM_Plex_Sans_KR({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-ibm-plex-sans-kr",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  weight: ["400", "500", "600", "700"],
  style: ["normal", "italic"],
  subsets: ["latin"],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Leakmeter by ERA — Claude Code Statusline Meter & Cache-Leak X-Ray",
  description:
    "Measure cache hit rate, subagent leaks, 5m/1h TTL countdown, and session leak cost live in Claude Code statusLine. 100% local zero-upload CLI & share card viewer.",
  icons: {
    icon: "/icon.svg",
  },
  openGraph: {
    title: "Leakmeter by ERA — Claude Code Statusline Meter & Cache-Leak X-Ray",
    description:
      "A precision utility meter for your Claude Code bill: incremental statusline hook, 3-bucket cache X-Ray, and zero-upload PNG cards.",
    type: "website",
  },
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var params = new URLSearchParams(window.location.search);
    if (params.get('lang') === 'ko') {
      document.documentElement.lang = 'ko';
    }
    var urlTheme = params.get('theme');
    var saved = localStorage.getItem('leakmeter_theme') || localStorage.getItem('contextdiet_theme');
    var useDark = urlTheme === 'dark' || (urlTheme !== 'light' && saved === 'dark');
    if (useDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${instrumentSerif.variable} ${ibmPlexSansKr.variable} ${ibmPlexMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--paper)] font-sans text-[var(--ink)] antialiased selection:bg-[var(--ink)] selection:text-[var(--paper)]">
        {children}
      </body>
    </html>
  );
}
