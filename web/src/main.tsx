import "./utils/browser-load-diagnostics.js";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { AppErrorBoundary } from "./components/AppErrorBoundary.js";
import { LoginGate } from "./components/LoginPage.js";
import { checkLogin, installLoginRequiredWatcher } from "./browser-login.js";
import { installBrowserPerfDebugHooks } from "./utils/browser-perf-debug.js";
import { installUiCrashDebugHooks } from "./utils/ui-crash-debug.js";
import { installPressFeedback } from "./utils/press-feedback.js";
import { installScrollbarVisibility } from "./utils/scrollbar-visibility.js";
import { resumeWebPushOnThisDevice } from "./utils/web-push.js";
import { installUserActivityReporter } from "./utils/user-activity.js";
import { installQuietMode } from "./utils/quiet-mode.js";
import { installPortableSelectionCopy } from "./utils/copy-utils.js";
import { installKeepTypingInView } from "./utils/keep-typing-in-view.js";
import { purgeStoredDataThumbnails } from "./utils/image-thumbnail-load-memory.js";
import { installTypingFeel } from "./scenic/typing-feel.js";
import { getTypingEffectOn, getTypingThrow } from "./scenic/scenic-styles.js";
import "./index.css";
import "./scenic/scenic.css";
import "./scenic/ink-textures.css";

purgeStoredDataThumbnails();
installUiCrashDebugHooks();
installLoginRequiredWatcher();
installPressFeedback();
installScrollbarVisibility();
installUserActivityReporter();
installQuietMode();
installPortableSelectionCopy();
installKeepTypingInView();
installTypingFeel(getTypingEffectOn, getTypingThrow);
if (import.meta.env.DEV) {
  installBrowserPerfDebugHooks();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <LoginGate>
        <App />
      </LoginGate>
    </AppErrorBoundary>
  </StrictMode>,
);

checkLogin()
  .then(resumeWebPushOnThisDevice)
  .catch((error) => console.warn("[web-push] Could not resume on this device", error));
