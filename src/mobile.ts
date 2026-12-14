import { Capacitor, registerPlugin } from "@capacitor/core";
import { createMobileAi, type MobilePlugin } from "./mobileAi";

export function installMobileDesktop(): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  const plugin = registerPlugin<MobilePlugin>("StudyGuideAi");
  window.studyGuideDesktop = {
    ai: createMobileAi(plugin),
    platform: Capacitor.getPlatform(),
    onOpenFile: () => () => {},
    onConverting: () => () => {},
    onOpenFailed: () => () => {},
    onTabCommand: () => () => {},
    onMenuCommand: () => () => {},
    setCanPrint: () => {},
    getPrinters: async () => [],
    printSheets: async () => ({ ok: false, error: "Printing is unavailable on this phone." }),
    openDocument: async () => ({ name: "", data: new Uint8Array() }),
    ready: async () => true,
    fetchPdf: async () => null,
    cancelFetchPdf: async () => true,
    getAppInfo: async () => ({ version: "", mode: "package" as const, location: "", platform: Capacitor.getPlatform(), notifyOnly: true }),
    openDownload: async () => {},
    downloadOcrModel: async () => new Uint8Array(),
    openInstallation: async () => "",
    setTheme: () => {},
    installUpdate: () => {},
    onUpdateStatus: (callback: (status: UpdateStatus) => void) => { callback({ state: "unsupported" }); return () => {}; },
    checkForUpdates: () => {},
    getAutoUpdateEnabled: async () => false,
    setAutoUpdateEnabled: async () => false,
  } as unknown as StudyGuideDesktop;
  document.documentElement.classList.add("phone", `platform-${Capacitor.getPlatform()}`);
  return true;
}

export async function takeIncomingMobileFile(): Promise<{ name: string; file: File } | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const plugin = registerPlugin<MobilePlugin>("StudyGuideAi");
    const result = await plugin.takeIncomingFile?.();
    if (!result?.data) return null;
    const binary = atob(result.data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const name = result.name || "document";
    return { name, file: new File([bytes], name, { type: result.mime || "application/octet-stream" }) };
  } catch {
    return null;
  }
}
