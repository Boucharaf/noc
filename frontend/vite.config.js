import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.js",
      injectManifest: {
        // App code changes far more often than the manifest needs
        // recompiling; keep the precache list from ballooning.
        globPatterns: ["**/*.{js,css,html,ico,png,svg}"],
      },
      devOptions: {
        enabled: true,
        type: "module",
      },
      manifest: {
        name: "ANPTIC — Network Operations Center",
        short_name: "ANPTIC NOC",
        description:
          "A web application for monitoring and managing network operations.",
        // Même couleur que <meta name="theme-color"> d'index.html et que le
        // thème clair par défaut (hooks/useSession.js::useThemeEffect).
        theme_color: "#202060",
        background_color: "#F1F1F1",
        display: "standalone",
        // Pas de verrouillage : le mur d'écrans et les tableaux de bord se
        // lisent en paysage, l'agent terrain tient son téléphone en portrait.
        orientation: "any",
        start_url: "/",
        icons: [
          {
            src: "/favicon.ico",
            type: "image/x-icon",
          },
          {
            src: "/apple-touch-icon.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/favicon-16x16.png",
            sizes: "16x16",
            type: "image/png",
          },
          {
            src: "/favicon-32x32.png",
            sizes: "32x32",
            type: "image/png",
          },
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:8000",
        ws: true,
      },
    },
  },
});
