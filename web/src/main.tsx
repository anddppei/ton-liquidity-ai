import React from "react";
import ReactDOM from "react-dom/client";
import { TonConnectUIProvider } from "@tonconnect/ui-react";
import App from "./App";
import "./style.css";

const manifestUrl = import.meta.env.VITE_TONCONNECT_MANIFEST_URL
  || new URL("/tonconnect-manifest.json", window.location.origin).toString();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TonConnectUIProvider manifestUrl={manifestUrl} analytics={{ mode: "off" }}>
      <App />
    </TonConnectUIProvider>
  </React.StrictMode>,
);