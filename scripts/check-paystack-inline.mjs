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
  const checkoutPromise = app.waitForEvent("window", { timeout: 60_000 });
  await page.locator(".pay-now").first().click();
  const checkout = await checkoutPromise;
  await checkout.waitForURL(/checkout\.paystack\.com/, { timeout: 60_000 });
  await checkout.waitForTimeout(8000);
  const state = await checkout.evaluate(() => ({
    title: document.title,
    text: document.body.innerText.slice(0, 300),
    scripts: [...document.querySelectorAll("script[src]")].map(script => script.src).filter(src => /paystack/i.test(src)),
  }));
  if (!/paystack checkout/i.test(state.title)) throw new Error(`Paystack did not load: ${JSON.stringify(state)}`);
  if (errors.some(error => error.startsWith("error:"))) throw new Error(`Console errors: ${errors.join(" | ")}`);
  console.log(JSON.stringify({ state, errors }, null, 2));
} finally {
  await app.close();
}
