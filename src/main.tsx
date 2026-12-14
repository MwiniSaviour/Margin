import { installMobileDesktop } from "./mobile";
import { createRoot } from "react-dom/client";
import { DocumentTabs, type ReaderFrame } from "./documentTabs";
import { ErrorBoundary } from "./ErrorBoundary";
import { takeUpgradeNotes } from "./releaseNotes";
import { recordReaderError } from "./errorLog";
import { setActiveDocument } from "./session";
import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import "./reading-tools.css";

installMobileDesktop();

window.addEventListener("error", event => {
  if (event.target && event.target !== window) return;
  recordReaderError(event.error ?? new Error(event.message), "window.onerror");
});
window.addEventListener("unhandledrejection", event => {
  recordReaderError(event.reason, "unhandledrejection");
});

const savedTheme = localStorage.getItem("studyguide:theme");
document.documentElement.dataset.theme = ["light", "dark", "porcelain", "midnight"].includes(savedTheme ?? "") ? savedTheme! : "midnight";

const root = document.getElementById("root")!;
const reader = (window.frameElement as ReaderFrame | null)?.readerContext;
if (reader) {
  const desktop = window.parent.studyGuideDesktop;
  if (desktop) {
    window.studyGuideDesktop = { ...desktop, installUpdate: () => {
      if (reader.tabs.all.some(tab => tab.dirty) && !window.parent.confirm("Restart studyGuide and discard unsaved changes?")) return;
      desktop.installUpdate();
    } };
    document.documentElement.classList.add("desktop", `platform-${desktop.platform}`);
  }
  // No StrictMode: the pdf.js viewer binds imperatively to its container once.
  void import("./App").then(({ default: App }) => {
    const frame = window.frameElement as ReaderFrame | null;
    if (!frame) return;
    const app = createRoot(root);
    frame.disposeReader = () => app.unmount();
    const upgradeNotes = desktop && reader.tabs.active === reader.key ? takeUpgradeNotes() : [];
    app.render(<ErrorBoundary onError={() => { setActiveDocument(null); reader.tabs.markReady(reader.key); }}><App tabs={reader.tabs} tabKey={reader.key} upgradeNotes={upgradeNotes} /></ErrorBoundary>);
  });
} else {
  void new DocumentTabs(root).start();
}

