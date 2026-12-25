// One-time move of the pre-Margin desktop profile. The old product name, origin, storage prefix
// and database names live here because existing installations still use them; nothing else in
// the app refers to the legacy identity.
const fs = require("node:fs");
const path = require("node:path");

const LEGACY_DIR_NAME = "studyGuide";
const LEGACY_HOST = "studyguide";
const LEGACY_ORIGIN = `app://${LEGACY_HOST}`;
const LEGACY_PREFIX = "studyguide";
const MARKER = ".margin-migrated";
const COPY_MARKER = ".margin-legacy-copied";
const MIGRATION_DIR = __dirname;

const SKIP_TOP_LEVEL = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
  "Extension State",
  "Shared Dictionary",
  "Dictionaries",
  "LOCK",
  "lockfile",
  "LOG",
  "LOG.old",
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "DevToolsActivePort",
]);

function profileFiles() {
  return new Map([
    ["/__margin-migrate.html", path.join(MIGRATION_DIR, "migrate.html")],
    ["/__margin-migrate.js", path.join(MIGRATION_DIR, "migrate.js")],
  ]);
}

function legacyFiles() {
  return new Map([
    ["/__margin-migrate-legacy.html", path.join(MIGRATION_DIR, "legacy.html")],
    ["/__margin-migrate-legacy.js", path.join(MIGRATION_DIR, "legacy.js")],
  ]);
}

function copyProfile(source, destination) {
  if (path.resolve(source) === path.resolve(destination)) {
    throw new Error("The old and new data folders are the same.");
  }
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter(file) {
      const relative = path.relative(source, file);
      if (!relative) return true;
      const top = relative.split(path.sep)[0];
      return !SKIP_TOP_LEVEL.has(top);
    },
  });
}

/**
 * Copies the legacy profile into the new userData folder once, then leaves the old folder
 * untouched. The renderer finishes moving IndexedDB and localStorage across origins.
 */
function prepare(app) {
  const userData = app.getPath("userData");
  const override = process.env.MARGIN_TEST_LEGACY_USER_DATA;
  const legacyDir = override || (app.isPackaged ? path.join(app.getPath("appData"), LEGACY_DIR_NAME) : "");
  if (!legacyDir || !fs.existsSync(legacyDir)) return { needed: false };
  if (path.resolve(legacyDir) === path.resolve(userData)) return { needed: false };
  if (fs.existsSync(path.join(userData, MARKER))) return { needed: false };
  const copied = path.join(userData, COPY_MARKER);
  if (!fs.existsSync(copied)) {
    copyProfile(legacyDir, userData);
    fs.writeFileSync(copied, `${new Date().toISOString()}\n`);
  }
  return { needed: true, legacyDir, userData };
}

function complete(userData) {
  fs.writeFileSync(path.join(userData, MARKER), `${new Date().toISOString()}\n`);
}

module.exports = {
  LEGACY_HOST,
  LEGACY_ORIGIN,
  LEGACY_PREFIX,
  MARKER,
  COPY_MARKER,
  SKIP_TOP_LEVEL,
  copyProfile,
  prepare,
  complete,
  profileFiles,
  legacyFiles,
};
