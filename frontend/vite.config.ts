import { defineConfig, loadEnv, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";

// The admin API token stays on the dev server and is never shipped to the browser.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.API_URL || "http://localhost:8000";
  // No fallback token: without API_TOKEN the backend answers 401 instead of trusting a public default.
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    // Admin token only for requests that carry no device token of their own (setup, <audio> voice notes).
    configure: (p) =>
      p.on("proxyReq", (req) => {
        if (env.API_TOKEN && !req.getHeader("authorization")) req.setHeader("Authorization", `Bearer ${env.API_TOKEN}`);
      }),
  };
  return {
    plugins: [react()],
    server: { port: 5173, proxy: { "/api": proxy, "/health": proxy } },
    // The built app may be opened through a Cloudflare quick tunnel (https, so a phone can install it).
    // The tunnel makes this proxy, and so the admin token, reachable by anyone with the link: demo data only,
    // and stop the tunnel after the demo.
    preview: { proxy: { "/api": proxy, "/health": proxy }, allowedHosts: [".trycloudflare.com"] },
    test: { environment: "node" },
  };
});
