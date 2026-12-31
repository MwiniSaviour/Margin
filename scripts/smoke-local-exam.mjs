import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { electronPath } from "./electron-path.mjs";
import { readerPage } from "./reader-page.mjs";

const root = path.resolve(import.meta.dirname, "..");
const pdfPath = process.env.MARGIN_LOCAL_PDF || path.join(root, "public", "sample.pdf");
const modelId = process.env.MARGIN_LOCAL_MODEL || "qwen2.5:1.5b";
const env = { ...process.env, MARGIN_TEST_USER_DATA: mkdtempSync(path.join(tmpdir(), "margin-local-exam-")), MARGIN_TEST_HIDDEN: "1" };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: electronPath(env), args: [root, "--mute-audio"], env, timeout: 60_000 });

async function waitForText(page, text, timeout = 120_000) {
  try { await page.getByText(text).first().waitFor({ timeout }); return true; }
  catch { return false; }
}

try {
  const bytes = readFileSync(pdfPath);
  await app.evaluate(({ net, webContents }, data) => {
    const state = globalThis.localExamTest = { requests: [], responses: [], errors: [] };
    const original = net.fetch;
    net.fetch = async (url, options) => {
      const response = await original.call(net, url, options);
      if (String(url).includes("11434") && /\/(api\/chat|v1\/chat\/completions)$/.test(String(url))) { state.requests.push(String(options?.body ?? "")); response.clone().text().then(text => state.responses.push(text)).catch(() => {}); }
      return response;
    };
    const target = webContents.getAllWebContents().find(item => item.getURL().startsWith("app://margin/"));
    const originalSend = target.send.bind(target);
    target.send = (channel, ...args) => {
      if (channel === "margin:ai-event" && args[0]?.type === "error") state.errors.push(args[0]);
      return originalSend(channel, ...args);
    };
    target.send("margin:open-file", { name: data.name, data: Buffer.from(data.bytes) });
  }, { name: path.basename(pdfPath), bytes: Array.from(bytes) });

  const window = await app.firstWindow();
  const page = readerPage(window);
  await page.getByRole("button", { name: "Ask AI", exact: true }).waitFor({ timeout: 60_000 });
  const panel = page.getByRole("complementary", { name: "Course AI Study Assistant" });
  await page.getByRole("button", { name: "Ask AI", exact: true }).click();
  await panel.locator("button.chip-model").click();
  await page.locator(".model-tile").filter({ hasText: modelId }).first().click();
  await panel.getByRole("textbox").waitFor({ timeout: 60_000 });

  const runPaper = async (mode, count) => {
    await panel.getByRole("tab", { name: "Test", exact: true }).click();
    if (mode === "exam") {
      await panel.getByRole("button", { name: "Practice examination" }).click();
      await panel.getByRole("button", { name: "Standard", exact: true }).click();
    }
    await panel.getByRole("spinbutton", { name: "Number of questions" }).fill(String(count));
    await panel.getByRole("button", { name: mode === "exam" ? "Make a new examination" : "Make a new quiz" }).click();
    const made = await waitForText(page, `${count} questions`, 180_000);
    await page.waitForFunction((label) => {
      const button = [...document.querySelectorAll("button")].find(node => node.textContent?.includes(label));
      return !!button && !button.disabled;
    }, mode === "exam" ? "Make a new examination" : "Make a new quiz", { timeout: 180_000 }).catch(() => {});
    const text = await panel.innerText();
    const state = await app.evaluate(() => globalThis.localExamTest);
    const contextual = state.requests.map((request) => {
      try { return JSON.stringify(JSON.parse(request).messages ?? []); } catch { return request; }
    }).find((request) => /\[Page \d+\]/.test(request) && request.length > 1000) ?? "{}";
    if (!made || state.errors.length || contextual === "{}") writeFileSync("C:/Users/pc/AppData/Local/Temp/opencode/local-exam-failure.json", JSON.stringify({ mode, requests: state.requests, response: state.responses.at(-1) }, null, 2));
    assert.ok(made, `${mode} did not generate ${count} questions: ${text.slice(-1200)}`);
    assert.deepEqual(state.errors, [], `${mode} reported provider errors`);
    assert.ok(state.requests.length > 0, `${mode} made no local model request`);
    assert.match(contextual, /\[Page \d+\]/, `${mode} request had no page context`);
    assert.ok(contextual.length > 1000, `${mode} request context was too small`);
    console.log(`ok  ${mode} generated ${count} questions from document context`);
  };

  await runPaper("quiz", 3);
  await runPaper("exam", 2);
  console.log("PASS local real-model exam and quiz generation");
} finally { await app.close(); }
