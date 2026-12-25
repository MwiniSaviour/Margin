// Word documents (.doc, .docx) are converted to PDF before Margin opens them. The best converter on the computer
// wins: Microsoft Word (Windows), then LibreOffice (any platform), then Margin's own, which lays the text, tables,
// and images out in a hidden window and prints them (.docx everywhere; .doc on macOS, through textutil).
const { app, BrowserWindow, session, utilityProcess } = require("electron");
const { execFile } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { systemPowerShell } = require("./windows-powershell.cjs");
const { MAX_DOCUMENT_BYTES, MAX_HTML_BYTES, tooLarge, readRegular, stageWord, pdfName, cachedPdf, rememberPdf } = require("./document-files.cjs");

const OFFICE_FILE = /\.(docx?|pptx?)$/i;
const WORD_FILE = OFFICE_FILE;
const PRESENTATION_FILE = /\.pptx?$/i;
const CONVERT_TIMEOUT_MS = 120_000;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: CONVERT_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options },
      (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr: String(stderr) })) : resolve(String(stdout))));
  });
}

// Word is driven through COM. Macros are switched off, a password-protected file fails instead of asking for its
// password in a window nobody can see, and a Word the user already has open is left open, settings and all.
// (Quit takes no arguments here: Windows PowerShell can't pass its by-reference ones, and nothing is unsaved.)
const WORD_SCRIPT = `
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$own = -not $word.Visible
$security = $word.AutomationSecurity
$alerts = $word.DisplayAlerts
$linksOpen = $word.Options.UpdateLinksAtOpen
$linksPrint = $word.Options.UpdateLinksAtPrint
try {
  $word.AutomationSecurity = 3
  $word.DisplayAlerts = 0
  $word.Options.UpdateLinksAtOpen = $false
  $word.Options.UpdateLinksAtPrint = $false
  $missing = [Type]::Missing
  # Keep Word's format, encoding and text-direction defaults. Open invisibly and suppress the encoding dialog.
  $doc = $word.Documents.Open($env:MARGIN_SOURCE, $false, $true, $false, 'margin-no-password', 'margin-no-password',
    $false, 'margin-no-password', 'margin-no-password', $missing, $missing, $false, $false, $missing, $true)
  try { $doc.ExportAsFixedFormat($env:MARGIN_TARGET, 17, $false, 0, 0, 1, 1, 0, $true, $true, 1, $true, $true, $false) }
  finally { $doc.Close(0) }
} finally {
  try { $word.Options.UpdateLinksAtOpen = $linksOpen } catch {}
  try { $word.Options.UpdateLinksAtPrint = $linksPrint } catch {}
  try { $word.AutomationSecurity = $security } catch {}
  try { $word.DisplayAlerts = $alerts } catch {}
  try { if ($own -and $word.Documents.Count -eq 0) { $word.Quit() } } catch {}
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
}`;

async function withWord(source, target) {
  // The paths travel in the environment, so no file name can break out of the script.
  await run(systemPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", WORD_SCRIPT],
    { cwd: path.dirname(source), env: { ...process.env, MARGIN_SOURCE: source, MARGIN_TARGET: target } });
}

// PowerPoint exports slides to PDF at full fidelity and reports speaker notes for the assistant. Macros stay off and
// the presentation is opened read-only; an instance the user already has open is left open, settings and all.
const POWERPOINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ppt = New-Object -ComObject PowerPoint.Application
$own = -not $ppt.Visible
$security = $ppt.AutomationSecurity
try {
  $ppt.AutomationSecurity = 3
  $pres = $ppt.Presentations.Open($env:MARGIN_SOURCE, $true, $false, $false)
  try {
    $notes = @()
    for ($i = 1; $i -le $pres.Slides.Count; $i++) {
      $text = ''
      $slide = $pres.Slides.Item($i)
      if ($slide.HasNotesPage) {
        foreach ($shape in $slide.NotesSlide.Shapes) {
          if ($shape.HasTextFrame -and $shape.TextFrame.HasText) { $text += $shape.TextFrame.TextRange.Text + "\`n" }
        }
      }
      $notes += @{ page = $i; text = $text.Trim() }
    }
    $pres.SaveAs($env:MARGIN_TARGET, 32)
    @{ notes = @($notes) } | ConvertTo-Json -Compress -Depth 5
  } finally { $pres.Close() }
} finally {
  try { $ppt.AutomationSecurity = $security } catch {}
  try { if ($own -and $ppt.Presentations.Count -eq 0) { $ppt.Quit() } } catch {}
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($ppt)
}`;

async function withPowerPoint(source, target) {
  const output = await run(systemPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", POWERPOINT_SCRIPT],
    { cwd: path.dirname(source), env: { ...process.env, MARGIN_SOURCE: source, MARGIN_TARGET: target } });
  try {
    const parsed = JSON.parse(output.trim());
    return Array.isArray(parsed.notes) ? parsed.notes : [];
  } catch { return []; }
}

function libreOffice() {
  const candidates = process.platform === "win32"
    ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean).map((dir) => path.join(dir, "LibreOffice", "program", "soffice.exe"))
    : process.platform === "darwin"
      ? ["/Applications/LibreOffice.app/Contents/MacOS/soffice", path.join(os.homedir(), "Applications/LibreOffice.app/Contents/MacOS/soffice")]
      : ["/usr/bin/soffice", "/usr/bin/libreoffice", "/usr/local/bin/soffice", "/usr/lib/libreoffice/program/soffice", "/opt/libreoffice/program/soffice", "/snap/bin/libreoffice"];
  return candidates.find((file) => fs.existsSync(file));
}

// Settings for that profile: no macros, and no linked content fetched while converting (a document can link an image
// on the sender's server, which would then learn when and where it was opened).
const LIBREOFFICE_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
`;

async function withLibreOffice(soffice, source, dir) {
  // A profile of its own lets the conversion run while LibreOffice is open (which would otherwise take the job and
  // return straight away) and keeps the user's settings out of it.
  const profile = path.join(dir, "libreoffice-profile");
  fs.mkdirSync(path.join(profile, "user"), { recursive: true });
  fs.writeFileSync(path.join(profile, "user", "registrymodifications.xcu"), LIBREOFFICE_SETTINGS);
  await run(soffice, ["--headless", "--norestore", "--nolockcheck", `-env:UserInstallation=${pathToFileURL(profile).href}`, "--convert-to", "pdf", "--outdir", dir, source]);
  return path.join(dir, path.basename(source).replace(/\.[^.]+$/, ".pdf"));
}

// The built-in converter reads a .docx in a utility process (docx-worker.cjs) and stops it if it takes too long or
// grows past this: a few hundred kilobytes of .docx can unpack into more than Margin's memory.
const WORKER_MEMORY_LIMIT = 768 * 1024 ** 2;

function runWorker(script, serviceName, data) {
  return new Promise((resolve, reject) => {
    const worker = utilityProcess.fork(path.join(__dirname, script), [], { serviceName });
    const stop = (error, result) => {
      clearTimeout(timer);
      clearInterval(watch);
      worker.removeAllListeners("exit");
      worker.removeAllListeners("message");
      worker.kill();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => stop(new Error("timed out")), CONVERT_TIMEOUT_MS);
    const watch = setInterval(() => {
      const memory = app.getAppMetrics().find((metric) => metric.pid === worker.pid)?.memory.workingSetSize ?? 0; // KB
      if (memory * 1024 > WORKER_MEMORY_LIMIT) stop(Object.assign(new Error("ran out of memory"), { userMessage: "It's too large to convert." }));
    }, 250);
    worker.once("message", (result) => stop(result.error ? Object.assign(new Error(result.error), { userMessage: result.userMessage }) : null, result));
    worker.once("exit", (code) => stop(new Error(`stopped (exit code ${code})`)));
    worker.postMessage(data);
  });
}

// Most of the Americas print on Letter paper; everyone else on A4.
const LETTER_COUNTRIES = new Set(["US", "CA", "MX", "CL", "CO", "VE", "PH", "GT", "PR", "CR", "PA", "DO", "SV", "NI", "HN"]);

/** Prints the HTML file `htmlFile` (and only files from its folder: textutil's images) to a PDF. */
async function printHtml(htmlFile) {
  // Compared as real paths: the URL Chromium asks for can spell the folder differently (a short name like
  // C:\Users\RUNNER~1 written out in full, other letter case, percent-encoding).
  const folder = fs.realpathSync.native(path.dirname(htmlFile));
  const inFolder = (url) => {
    try {
      const relative = path.relative(folder, fs.realpathSync.native(fileURLToPath(url)));
      return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
    } catch { return false; }
  };
  const ses = session.fromPartition(`margin-convert-${crypto.randomUUID()}`); // in-memory only
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  // A document can point at web images or other files on disk; nothing outside its own folder is loaded.
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url.startsWith("data:") || (details.url.startsWith("file:") && inFolder(details.url))) }));
  const win = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  const timer = setTimeout(() => win.destroy(), CONVERT_TIMEOUT_MS);
  try {
    await win.loadFile(htmlFile);
    const data = await win.webContents.printToPDF({
      pageSize: LETTER_COUNTRIES.has(app.getLocaleCountryCode()) ? "Letter" : "A4",
      preferCSSPageSize: true, printBackground: true, generateDocumentOutline: true, generateTaggedPDF: true,
    });
    if (data.length > MAX_DOCUMENT_BYTES) throw tooLarge();
    return data;
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
    void ses.clearStorageData().catch(() => {});
  }
}

async function builtIn(source, dir, title) {
  const htmlDir = path.join(dir, "html");
  await fs.promises.mkdir(htmlDir);
  const htmlFile = path.join(htmlDir, "document.html");
  if (/\.docx$/i.test(source)) {
    await runWorker("docx-worker.cjs", "Margin Word converter", { source, output: htmlFile, title });
  } else if (process.platform === "darwin") {
    await run("/usr/bin/textutil", ["-format", "doc", "-convert", "html", "-output", htmlFile, source]);
    const text = (await readRegular(htmlFile, MAX_HTML_BYTES)).toString("utf8");
    const html = text.replace(/<head[^>]*>/i, (head) => `${head}<style>@page { margin: 1in; }</style>`);
    if (Buffer.byteLength(html) > MAX_HTML_BYTES) throw tooLarge(MAX_HTML_BYTES);
    await fs.promises.writeFile(htmlFile, html);
  } else {
    throw Object.assign(new Error("no converter"), { userMessage: "Converting .doc files needs Microsoft Word or LibreOffice. Install either one, or save the document as .docx." });
  }
  return printHtml(htmlFile);
}

// All converters receive the same private, size-bounded snapshot of the selected file.
async function convertStaged(source, dir, title, log) {
  const only = !app.isPackaged ? process.env.MARGIN_TEST_CONVERTER : undefined;
  const failures = [];
  const started = Date.now();
  const fail = (converter, error) => {
    if (error.userMessage) throw error;
    failures.push(`${converter}: ${error.stderr || error.message}`);
    log(`${converter} failed after ${Date.now() - started} ms: ${error.stderr || error.message}`);
  };
  const presentation = PRESENTATION_FILE.test(source);
  if (process.platform === "win32" && (!only || only === "word" || only === "powerpoint")) {
    const target = path.join(dir, presentation ? "presentation.pdf" : "word.pdf");
    try {
      const notes = presentation ? await withPowerPoint(source, target) : (await withWord(source, target), []);
      return { data: await readRegular(target), notes };
    } catch (error) { fail(presentation ? "PowerPoint" : "Word", error); }
  }
  const soffice = (!only || only === "libreoffice") && libreOffice();
  if (soffice) {
    try { return { data: await readRegular(await withLibreOffice(soffice, source, dir)), notes: [] }; }
    catch (error) { fail("LibreOffice", error); }
  }
  if (!presentation && (!only || only === "builtin")) {
    try { return { data: await builtIn(source, dir, title), notes: [] }; }
    catch (error) { fail("Margin", error); }
  }
  if (presentation) throw Object.assign(new Error(failures.join("\n") || "no presentation converter"),
    { userMessage: "Converting presentations needs PowerPoint or LibreOffice. Install either one, or save the file as a PDF." });
  throw Object.assign(new Error(failures.join("\n")), { userMessage: "The document may be damaged or protected with a password." });
}

async function convertDocument(file, log) {
  const profile = app.getPath("userData");
  const dir = await fs.promises.mkdtemp(path.join(profile, "word-tmp-"));
  try {
    if (process.platform === "darwin") await run("/bin/chmod", ["-N", dir]);
    const source = path.join(dir, "source" + path.extname(file).toLowerCase());
    const staged = await stageWord(file, source);
    const cached = await cachedPdf(profile, staged);
    if (cached) return cached;
    const original = path.basename(file);
    const { data, notes } = await convertStaged(source, dir, path.parse(original).name, log);
    if (staged.location) {
      try {
        const ready = path.join(dir, "publish.pdf");
        await fs.promises.writeFile(ready, data, { flag: "wx", mode: 0o600 });
        const { index } = await runWorker("word-publish.cjs", "Margin Word export", { location: staged.location, ready });
        if (index) {
          const name = pdfName(staged.location.name, index);
          await rememberPdf(profile, staged, index, data).catch((error) => log(error.message));
          return { name, data, notes, note: `Saved ${name} next to ${original}.` };
        }
      } catch (error) { log(error.message); }
    }
    return { name: pdfName(original), data, notes };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch((error) => log(error.message));
  }
}

// Native Office and Chromium can both be expensive. A second open waits for the first export and its receipt.
let queue = Promise.resolve();
function openWord(file, log = () => {}) {
  const result = queue.then(() => convertDocument(file, log));
  queue = result.then(() => {}, () => {});
  return result;
}

module.exports = { WORD_FILE, OFFICE_FILE, PRESENTATION_FILE, openWord, openDocument: openWord };
