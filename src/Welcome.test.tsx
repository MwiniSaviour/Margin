// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendQuizAttempt,
  emptyDocumentStudy,
  recordStudyActivity,
  updateDocumentStudy,
  updateStudyWorkspace,
} from "./study";
import { removeRecent, saveRecent } from "./recent";
import { Welcome } from "./Welcome";

const insightsState = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));

vi.mock("./study", async importOriginal => {
  const actual = await importOriginal<typeof import("./study")>();
  return {
    ...actual,
    studyInsights: () => (insightsState.value as never) ?? actual.studyInsights([], new Set()),
  };
});

beforeAll(() => {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
  Object.assign(window, {
    marginDesktop: {
      getAppInfo: async () => ({ version: "" }),
      onUpdateStatus: () => () => {},
      chooseFolder: async () => null,
    },
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  insightsState.value = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.unstubAllEnvs();
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

type WelcomeProps = Parameters<typeof Welcome>[0];

const mount = async (overrides: Partial<WelcomeProps> = {}) => {
  await act(async () => {
    root.render(createElement(Welcome, {
      active: true,
      onOpenUrl: vi.fn(),
      onOpenRecent: vi.fn(),
      onOpenCourseDocument: vi.fn(),
      onImportToCourse: vi.fn(),
      onImportUrlToCourse: vi.fn(),
      onOpenCourseLink: vi.fn(),
      onPickFolder: vi.fn(async () => null),
      onImportFolder: vi.fn(async () => ({ imported: 0, skipped: 0 })),
      onUpdateCourse: vi.fn(),
      onOpenSettings: vi.fn(),
      onQuickAdd: vi.fn(),
      onSample: vi.fn(),
      loading: false,
      ...overrides,
    }));
  });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
};

describe("library home page", () => {
  it("shows a subscription action after settings without a sidebar", async () => {
    await mount();
    expect(container.querySelector(".welcome-sidebar")).toBeNull();
    const settings = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Settings");
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    expect(settings).toBeTruthy();
    expect(subscription).toBeTruthy();
    expect(subscription!.className).toContain("link");
    expect(subscription!.querySelector("svg")).toBeTruthy();
    expect(subscription!.getAttribute("aria-label")).toBe("Subscription");
    expect(settings!.compareDocumentPosition(subscription!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens the gold and silver subscription cards", async () => {
    await mount();
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    expect(container.querySelector(".pay-card-option.silver")).toBeTruthy();
    expect(container.querySelector(".pay-card-option.gold")).toBeTruthy();
    expect(container.textContent).toContain("₵30");
    expect(container.textContent).toContain("₵50");
    expect(container.querySelectorAll(".pay-now")).toHaveLength(2);
    expect(container.querySelectorAll(".pay-card-waves svg")).toHaveLength(2);
    expect(container.textContent).not.toMatch(/\d{2} · \d{2}/);
    expect(container.textContent).toMatch(/\d{4}-\d{2}-\d{2} – \d{4}-\d{2}-\d{2}/);
    expect(container.textContent).not.toContain("Your course library");
  });

  it("places the reference field directly below email as a gold strip", async () => {
    await mount();
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    const fields = [...container.querySelectorAll(".pay-field")];
    expect(fields[0].textContent).toContain("Email");
    expect(fields[1].textContent).toContain("Reference");
    expect(fields[0].className).toContain("gold-field");
    expect(fields[1].className).toContain("gold-field");
    expect(fields[0].querySelector("input")?.getAttribute("type")).toBe("email");
  });

  it("returns to the welcome page from the subscription breadcrumb", async () => {
    await mount();
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    const back = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Back to library"));
    expect(back).toBeTruthy();
    await act(async () => { (back as HTMLButtonElement).click(); });
    expect(container.textContent).toContain("Your study overview");
  });

  it("warns when offline and disables checkout", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    await mount();
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    const email = container.querySelector('input[type="email"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(email, "learner@example.com");
    await act(async () => { email.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(container.textContent).toContain("You're offline");
    expect([...container.querySelectorAll(".pay-now")].every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  });

  it("shows a trial reminder from day five", async () => {
    vi.stubEnv("VITE_PAYMENTS_ENABLED", "1");
    vi.stubEnv("VITE_PAYMENTS_LICENSE_PUBLIC_KEY", JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }));
    localStorage.setItem("margin:entitlement", JSON.stringify({
      trialStartedAt: Date.now() - 5 * 86_400_000, licenseToken: "", licenseHighWaterMs: 0,
      email: "", reference: "", lastOnlineCheckAt: 0,
    }));
    await mount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(container.textContent).toContain("Your trial ends after 2 days");
    localStorage.clear();
  });

  it("shows an expired subscription with a renewal instruction", async () => {
    vi.stubEnv("VITE_PAYMENTS_ENABLED", "1");
    vi.stubEnv("VITE_PAYMENTS_LICENSE_PUBLIC_KEY", JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }));
    const now = Date.now();
    localStorage.setItem("margin:entitlement", JSON.stringify({
      trialStartedAt: now - 60 * 86_400_000, licenseToken: "", licenseHighWaterMs: now - 5 * 86_400_000,
      email: "learner@example.com", reference: "SG-PAID-1", lastOnlineCheckAt: now - 5 * 86_400_000,
    }));
    await mount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    expect(container.textContent).toContain("SUBSCRIPTION STATUS");
    expect(container.textContent).toContain("Expired");
    expect(container.textContent).toContain("Pay to restore access");
    localStorage.clear();
  });

  it("shows the live payment status when payments are configured", async () => {
    vi.stubEnv("VITE_PAYMENTS_ENABLED", "1");
    vi.stubEnv("VITE_PAYMENTS_LICENSE_PUBLIC_KEY", JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }));
    await mount();
    const subscription = [...container.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Subscription");
    await act(async () => { (subscription as HTMLButtonElement).click(); });
    expect(container.textContent).not.toContain("Payments are not available yet");
    expect(container.textContent).toContain("SUBSCRIPTION STATUS");
    expect(container.textContent).toContain("Trialing");
    localStorage.clear();
  });

  it("keeps the library minimal when no study data exists", async () => {
    await mount();
    expect(container.textContent).toContain("Margin / Library");
    expect(container.textContent).not.toContain("Learning at a glance");
    expect(container.textContent).not.toContain("Keep readings, quizzes, and review progress together.");
    expect(container.querySelectorAll(".library-kpi-empty")).toHaveLength(4);
    expect(container.textContent).not.toContain("Collecting data");
    expect(container.textContent).not.toContain("Start a session to track study time");
    expect(container.textContent).not.toContain("Complete a quiz to build this measure");
    expect(container.textContent).not.toContain("A short session starts your streak");
    expect(container.textContent).not.toContain("No study time yet");
    expect(container.textContent).not.toContain("Build your baseline");
  });

  it("renders the metric details when study data exists", async () => {
    insightsState.value = {
      minutesThisWeek: 92,
      minutesLastWeek: 14,
      daysThisWeek: 7,
      currentStreak: 9,
      readingWpm: 210,
      readingWpmPrevious: 190,
      readingWpmSessions: 4,
      quizAccuracy: 67,
      quizAttempts: 4,
      examAccuracy: null,
      examAttempts: 2,
      testAccuracy: 72,
      testAttempts: 6,
      examByType: {},
      criterionAverages: {},
      imageScoringCount: 0,
      reviewsThisWeek: 0,
      dailyMinutes: ["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"].map(label => ({ label, minutes: 13 })),
    };
    await mount();
    expect(container.textContent).toContain("210wpm");
    expect(container.textContent).toContain("vs previous 30 days");
    expect(container.textContent).toContain("1h 32m");
    expect(container.textContent).toContain("vs previous 7 days");
    expect(container.textContent).toContain("72%");
    expect(container.textContent).toContain("Across 6 tests (4 quizzes, 2 exams)");
    expect(container.textContent).toContain("9-day current streak");
    expect(container.querySelectorAll(".library-kpi-empty")).toHaveLength(0);
  });

  it("opens a create course popup with import actions", async () => {
    await mount();
    const button = [...container.querySelectorAll("button")].find(node => node.textContent?.trim() === "Create course");
    await act(async () => { (button as HTMLButtonElement).click(); });
    const dialog = container.querySelector('[role="dialog"][aria-label="Create course"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain("Course name");
    expect(dialog?.textContent).toContain("Files");
    expect(dialog?.textContent).toContain("Folder");
    expect(dialog?.textContent).toContain("From URL");
  });

  it("explains that a course name is needed before importing files", async () => {
    await mount();
    const create = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Create course");
    await act(async () => { (create as HTMLButtonElement).click(); });
    const files = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Files");
    await act(async () => { (files as HTMLButtonElement).click(); });

    expect(container.textContent).toContain("Enter a course name first");
  });

  it("imports files picked while creating a course", async () => {
    const onImportToCourse = vi.fn();
    const imported = new Promise<void>(resolve => { onImportToCourse.mockImplementation(() => resolve()); });
    await mount({ onImportToCourse });
    const create = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Create course");
    await act(async () => { (create as HTMLButtonElement).click(); });
    const name = container.querySelector("#new-course-name") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(name, "Biology");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const filesButton = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Files") as HTMLButtonElement;
    const fileInput = container.querySelector('.create-course-form input[type="file"]') as HTMLInputElement;
    const picked = [new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" })];
    const click = vi.spyOn(fileInput, "click").mockImplementation(() => {
      Object.defineProperty(fileInput, "files", { value: picked, configurable: true });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      filesButton.click();
      await imported;
    });
    expect(click).toHaveBeenCalledTimes(1);
    expect(onImportToCourse).toHaveBeenCalledTimes(1);
    expect(onImportToCourse).toHaveBeenCalledWith(expect.any(String), picked);
    click.mockRestore();
    const createdId = onImportToCourse.mock.calls[0][0] as string;
    await act(async () => {
      await updateStudyWorkspace(current => ({ ...current, courses: current.courses.filter(course => course.id !== createdId) }));
    });
  });

  it("opens the My Course page with the course grid", async () => {
    await mount();
    const button = [...container.querySelectorAll("button")].find(node => node.textContent?.trim() === "My Course");
    expect(button).toBeTruthy();
    await act(async () => { (button as HTMLButtonElement).click(); });
    expect(container.textContent).toContain("Your course library");
    expect(container.querySelector(".library-empty")).toBeTruthy();
  });

  it("shows earned achievements and a specific next step on the learning health card", async () => {
    const docId = `health-os-${crypto.randomUUID()}`;
    const now = Date.now();
    try {
      await updateStudyWorkspace(() => ({
        id: "workspace",
        courses: [{
          id: "health-course",
          name: "Computer Science",
          documents: [{ id: docId, name: "Operating Systems.pdf" }],
          links: [],
        }],
      }));
      const study = appendQuizAttempt(emptyDocumentStudy(docId), {
        id: "health-attempt",
        mode: "quiz",
        examType: "basic",
        questions: [],
        answers: [],
        durationMs: 1000,
        correct: 97,
        total: 100,
        completedAt: now - 1000,
      });
      await updateDocumentStudy(docId, () => study);
      await recordStudyActivity({ kind: "reading", docId, at: now - 500, durationMs: 10 * 60_000 });
      await mount();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

      const card = container.querySelector(".library-learning-health");
      expect(card?.querySelector(".health-ring-value")?.textContent).toBe("1");
      expect(card?.querySelector(".health-legend-name")?.textContent).toBe("Platinum");
      expect(card?.querySelector(".health-advice-text")?.textContent)
        .toBe("You're scoring 97% in Operating Systems. A 15-min read keeps it sharp.");
    } finally {
      await updateStudyWorkspace(() => ({ id: "workspace", courses: [] }));
      await updateDocumentStudy(docId, () => emptyDocumentStudy(docId));
    }
  });

  it("keeps the open-material-to-review action for due cards", async () => {
    const docId = `health-due-${crypto.randomUUID()}`;
    const now = Date.now();
    const onOpenRecent = vi.fn();
    try {
      await updateStudyWorkspace(() => ({
        id: "workspace",
        courses: [{
          id: "health-due-course",
          name: "Computer Science",
          documents: [{ id: docId, name: "Operating Systems.pdf" }],
          links: [],
        }],
      }));
      await updateDocumentStudy(docId, () => ({
        ...emptyDocumentStudy(docId),
        flashcards: [{
          id: "health-card",
          front: "What is paging?",
          back: "Memory management.",
          page: 1,
          intervalDays: 1,
          dueAt: now - 1000,
          reviews: 1,
          lastReviewedAt: now - 2 * 86_400_000,
        }],
      }));
      await saveRecent({
        id: docId,
        name: "Operating Systems.pdf",
        size: 1024,
        pages: 10,
        openedAt: now - 500,
        lastPage: 1,
        thumb: "",
        data: new Blob(["%PDF-1.4"]),
      });
      await mount({ onOpenRecent });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

      const card = container.querySelector(".library-learning-health");
      expect(card?.classList.contains("needs-review")).toBe(true);
      expect(card?.querySelector(".health-advice-text")?.textContent)
        .toBe("Clear 1 due review before your next reading session.");
      const action = card?.querySelector(".health-action") as HTMLButtonElement;
      expect(action.textContent).toContain("Open material to review");
      await act(async () => { action.click(); });
      expect(onOpenRecent).toHaveBeenCalledTimes(1);
      expect(onOpenRecent.mock.calls[0][0]).toMatchObject({ id: docId, name: "Operating Systems.pdf" });
    } finally {
      await removeRecent(docId);
      await updateStudyWorkspace(() => ({ id: "workspace", courses: [] }));
      await updateDocumentStudy(docId, () => emptyDocumentStudy(docId));
    }
  });

  it("drops files on the whole course card into that course and lets the event reach the page", async () => {
    await updateStudyWorkspace(() => ({
      id: "workspace",
      courses: [{ id: "course-drop", name: "Digital Logic", documents: [], links: [] }],
    }));
    const onImportToCourse = vi.fn();
    await mount({ onImportToCourse });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const myCourse = [...container.querySelectorAll("button")].find(node => node.textContent?.trim() === "My Course") as HTMLButtonElement;
    await act(async () => { myCourse.click(); });
    const card = container.querySelector(".library-course-card") as HTMLElement;
    const files = [new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" })];
    const dataTransfer = { types: ["Files"], files, items: [] };
    const enter = new Event("dragenter", { bubbles: true, cancelable: true });
    Object.defineProperty(enter, "dataTransfer", { value: dataTransfer });
    await act(async () => { card.dispatchEvent(enter); });
    expect(card.classList.contains("dragging")).toBe(true);

    let bubbled = false;
    const onWindowDrop = () => { bubbled = true; };
    window.addEventListener("drop", onWindowDrop);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
    await act(async () => {
      card.dispatchEvent(drop);
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    window.removeEventListener("drop", onWindowDrop);

    expect(onImportToCourse).toHaveBeenCalledWith("course-drop", files);
    expect(card.classList.contains("dragging")).toBe(false);
    expect(bubbled).toBe(true);
    await updateStudyWorkspace(() => ({ id: "workspace", courses: [] }));
  });

  it("expands only the intended course card from its controls, body, or empty grid space", async () => {
    await updateStudyWorkspace(() => ({
      id: "workspace",
      courses: [
        { id: "course-ui-a", name: "Organic Chemistry", documents: [], links: [] },
        { id: "course-ui-b", name: "World History", documents: [], links: [] },
      ],
    }));
    try {
      await mount();
      const myCourse = [...container.querySelectorAll("button")].find(node => node.textContent?.trim() === "My Course") as HTMLButtonElement;
      await act(async () => { myCourse.click(); });
      const cards = [...container.querySelectorAll<HTMLElement>(".library-course-card")];
      expect(cards).toHaveLength(2);
      expect(cards[0].classList.contains("expanded")).toBe(true);

      await act(async () => { (cards[1].querySelector(".library-card-toggle") as HTMLButtonElement).click(); });
      expect(cards[0].classList.contains("expanded")).toBe(false);
      expect(cards[1].classList.contains("expanded")).toBe(true);
      expect(cards[0].querySelector(".library-course-title")?.getAttribute("aria-expanded")).toBe("false");
      expect(cards[1].querySelector(".library-course-title")?.getAttribute("aria-expanded")).toBe("true");

      await act(async () => { (cards[1].querySelector(".library-import-button") as HTMLButtonElement).click(); });
      expect(cards[1].querySelector(".library-import-options")).toBeTruthy();
      expect(cards[0].querySelector(".library-import-options")).toBeNull();
      expect(cards[0].classList.contains("expanded")).toBe(false);
      expect(cards[1].classList.contains("expanded")).toBe(true);

      await act(async () => { (cards[0].querySelector(".library-progress") as HTMLElement).click(); });
      expect(cards[0].classList.contains("expanded")).toBe(true);
      expect(cards[1].classList.contains("expanded")).toBe(false);

      await act(async () => { (cards[0].querySelector(".library-course-metrics") as HTMLElement).click(); });
      expect(cards[0].classList.contains("expanded")).toBe(false);
      expect(cards[1].classList.contains("expanded")).toBe(false);

      await act(async () => { (cards[1].querySelector(".library-progress") as HTMLElement).click(); });
      expect(cards[1].classList.contains("expanded")).toBe(true);
      const grid = container.querySelector(".library-course-grid") as HTMLElement;
      await act(async () => { grid.click(); });
      expect(cards.some(card => card.classList.contains("expanded"))).toBe(false);
    } finally {
      await updateStudyWorkspace(() => ({ id: "workspace", courses: [] }));
    }
  });

  it("keeps course cards top-aligned so expanding one does not stretch its neighbor", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const rule = /\.library-course-grid\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toMatch(/display:\s*grid/);
    expect(rule).toMatch(/align-items:\s*start/);
  });

  it("shows Continue reading above Recent activity with the resume hint", async () => {
    const recentId = `ui-recent-${crypto.randomUUID()}`;
    try {
      await saveRecent({
        id: recentId,
        name: "Cell Biology.pdf",
        size: 2048,
        pages: 12,
        openedAt: Date.now(),
        lastPage: 3,
        thumb: "",
        data: new Blob(["%PDF-1.4"]),
      });
      await mount();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const recentSection = container.querySelector(".library-recent");
      const activitySection = container.querySelector(".library-activity");
      expect(recentSection).toBeTruthy();
      expect(activitySection).toBeTruthy();
      expect(recentSection?.textContent).toContain("Continue reading");
      expect(recentSection?.textContent).toContain("From where you left off");
      expect(container.textContent).not.toContain("Recently opened");
      expect(container.textContent).not.toContain("Add an existing file to a course");
      expect(recentSection!.compareDocumentPosition(activitySection!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      await removeRecent(recentId);
    }
  });
});
