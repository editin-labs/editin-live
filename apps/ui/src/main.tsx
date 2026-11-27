import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/inter";
import "@/components/arc/foundation.css";
import "./index.css";
import { App } from "./App";

// Keep the theme in step with the system setting.
const media = matchMedia("(prefers-color-scheme: dark)");
media.addEventListener("change", event => {
  document.documentElement.dataset.theme = event.matches ? "dark" : "light";
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
