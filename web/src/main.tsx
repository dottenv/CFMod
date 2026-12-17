import React from "react";
import ReactDOM from "react-dom/client";
import "./tokens.css";
import App from "./App";
import "./index.css";

const root = document.getElementById("root");
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

// Push работает и на localhost: registration нужна также в dev-сборке.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    try {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Регистрация SW — best effort: планер остаётся рабочим без кэша.
      });
    } catch {
      // Некоторые браузеры запрещают регистрацию в приватных режимах.
    }
  });
}
