import type { Metadata } from "next";
import Script from "next/script";
import { Archivo, IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import "./globals.css";
import SonnerToast from "@/component/ui/SonnerToast";
import SoundEnabler from "@/component/ui/SoundEnabler";
import FontSizeSync from "@/component/ui/FontSizeSync";
import { LocaleProvider } from "@/i18n/LocaleProvider";
import { getServerLocale } from "@/i18n/server";
import { envConfig } from "@/config/EnvConfig";
import { UpdateProvider } from "@/component/update/UpdateProvider";
import { FALLBACK_VERSION, normalizeRuntime, normalizeVersion } from "@/lib/appUpdate";

const archivo = Archivo({
  weight: ["500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-archivo",
  display: "swap",
});

const plexSans = IBM_Plex_Sans({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-plex-sans",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-plex-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Packet Tool",
  description: `Herramienta  Inteligente para automatizar y gestionar redes  compatible  con:
    - Simuladores : Cisco Packet Tracer, GNS3
    - Equipos Fisicos: Cisco , Huawei , Aruba, Juniper
    - Conexiones soportados: SSH, Telnet, Puerto Serial
  `,
};

const THEME_INIT_SCRIPT = `(function(){try{var raw=localStorage.getItem("ui-storage");var theme=null;var fontSize="md";if(raw){var parsed=JSON.parse(raw);if(parsed&&parsed.state&&(parsed.state.theme==="light"||parsed.state.theme==="dark")){theme=parsed.state.theme;}if(parsed&&parsed.state&&["xs","sm","md","lg","xl"].indexOf(parsed.state.fontSize)>=0){fontSize=parsed.state.fontSize;}}var root=document.documentElement;if(theme==="light"){root.classList.remove("dark");}else{root.classList.add("dark");}root.dataset.fontSize=fontSize;}catch(e){}})();`;

interface RootLayoutProps {
  children: React.ReactNode;
}

export default async function RootLayout({ children }: RootLayoutProps) {
  const locale = await getServerLocale();
  const runtimeBackendUrl = (
    process.env.PACKET_TOOLS_BACKEND_URL ?? ""
  )
    .trim()
    .replace(/\/+$/, "");
  const rawVersion =
    normalizeVersion(
      process.env.PACKET_TOOLS_VERSION || process.env.VERSION || envConfig.VERSION,
    ) || FALLBACK_VERSION;
  const rawRuntime = (process.env.PACKET_TOOLS_RUNTIME || "web").trim() || "web";
  const runtime = normalizeRuntime(rawRuntime);
  const updateToken = (process.env.PACKET_TOOLS_UPDATE_TOKEN ?? "").trim();
  const canInjectUpdateToken =
    rawRuntime === "app" &&
    process.env.PACKET_TOOLS_SELF_UPDATE === "1" &&
    process.env.PACKET_TOOLS_LAUNCHER_IPC === "1" &&
    updateToken !== "";
  const runtimeConfig = {
    backendUrl: runtimeBackendUrl,
    version: rawVersion,
    runtime: rawRuntime,
    ...(canInjectUpdateToken ? { updateToken } : {}),
  };
  const RUNTIME_CONFIG_SCRIPT = `window.__PACKET_TOOLS_RUNTIME__=${JSON.stringify(runtimeConfig).replace(/</g, "\\u003c")};`;

  return (
    <html
      suppressHydrationWarning
      lang={locale}
      className={`${archivo.variable} ${plexSans.variable} ${plexMono.variable} h-full antialiased`}
    >
      <head>
        <Script id="runtime-config" strategy="beforeInteractive">
          {RUNTIME_CONFIG_SCRIPT}
        </Script>
        <Script id="theme-init" strategy="beforeInteractive">
          {THEME_INIT_SCRIPT}
        </Script>
      </head>
      <body className="min-h-full flex flex-col">
        <LocaleProvider initialLocale={locale}>
          <UpdateProvider initialVersion={rawVersion} initialRuntime={runtime}>
            {children}
          </UpdateProvider>

          <SoundEnabler />
          <FontSizeSync />
          <SonnerToast />
        </LocaleProvider>
      </body>
    </html>
  );
}
