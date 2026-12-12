import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { electronPath } from "./electron-path.mjs";
import { readerPage } from "./reader-page.mjs";

const root = path.resolve(import.meta.dirname, "..");
const env = { ...process.env, STUDYGUIDE_TEST_USER_DATA: mkdtempSync(path.join(tmpdir(), "studyguide-paystack-")), STUDYGUIDE_TEST_HIDDEN: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath(env), args: [root, "--mute-audio"], env, timeout: 60_000 });

try {
  const window = await app.firstWindow();
  const errors = [];
  window.on("console", message => errors.push(`${message.type()}: ${message.text()}`));
  const page = readerPage(window);
  await page.getByRole("button", { name: "Subscription" }).waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Subscription" }).click();
  await page.locator('input[type="email"]').fill("paystack-check@example.com");
  await page.locator(".pay-now").first().click();
  await page.waitForTimeout(8000);
  const state = await page.evaluate(() => ({
    message: document.querySelector(".pay-message")?.textContent ?? "",
    hasPop: typeof window.PaystackPop !== "undefined",
    frames: [...document.querySelectorAll("iframe")].map(frame => ({ src: frame.src, title: frame.title })),
    resources: performance.getEntriesByType("resource").map(entry => entry.name).filter(name => /paystack|scalmint/i.test(name)),
    body: document.body.textContent?.slice(0, 400) ?? "",
  }));
  console.log(JSON.stringify({ state, errors }, null, 2));
  await page.window.screenshot({ path: "C:/Users/pc/AppData/Local/Temp/opencode/paystack-inline.png" });
} finally {
  await app.close();
}
