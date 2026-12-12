const { BrowserWindow } = require("electron");

const ALLOWED_ORIGINS = new Set([
  "https://api.paystack.co",
  "https://checkout.paystack.com",
  "https://js.paystack.co",
  "https://www.paystack.com",
  "https://scaldive.scalmint.com",
  "https://flash.scalmint.com",
  "https://www.scalmint.com",
  "https://scalmint.com",
]);

function isCheckoutUrlAllowed(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ALLOWED_ORIGINS.has(parsed.origin);
  } catch {
    return false;
  }
}

function registerPayments(handle, parentWindow) {
  handle("studyguide:payments-checkout", async (_event, url) => {
    if (!isCheckoutUrlAllowed(url)) throw new Error("Checkout address not allowed");
    const parent = parentWindow();
    const checkout = new BrowserWindow({
      parent: parent || undefined,
      modal: !!parent,
      width: 520,
      height: 760,
      minWidth: 420,
      minHeight: 560,
      show: false,
      autoHideMenuBar: true,
      title: "Secure payment",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    checkout.once("ready-to-show", () => {
      checkout.show();
      checkout.focus();
    });
    checkout.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    checkout.on("will-navigate", (event, next) => {
      if (!isCheckoutUrlAllowed(next)) event.preventDefault();
    });
    checkout.on("will-redirect", (event, next) => {
      if (!isCheckoutUrlAllowed(next)) event.preventDefault();
    });
    checkout.loadURL(url).catch(() => checkout.close());
    return new Promise(resolve => checkout.once("closed", () => resolve({ ok: true })));
  });
}

module.exports = { registerPayments, isCheckoutUrlAllowed };
