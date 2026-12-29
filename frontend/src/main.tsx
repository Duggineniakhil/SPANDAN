import { MotionConfig } from "framer-motion";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { MachineProvider } from "./lib/machine";
import { LangRoot } from "./lib/i18n";
import { ThemeRoot } from "./lib/theme";
import { registerPwa } from "./pwa";
import "@fontsource-variable/space-grotesk";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./styles.css";

registerPwa();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ThemeRoot>
        <LangRoot>
          {/* every framer animation respects the device's "reduce motion" setting */}
          <MotionConfig reducedMotion="user">
            <MachineProvider>
              <App />
            </MachineProvider>
          </MotionConfig>
        </LangRoot>
      </ThemeRoot>
    </BrowserRouter>
  </StrictMode>,
);
