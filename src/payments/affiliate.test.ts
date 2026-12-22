import { describe, expect, it } from "vitest";
import {
  AFFILIATE_TTL_MS,
  captureAffiliateCode,
  currentAffiliateCode,
  normalizeAffiliateCode,
  saveAffiliateCode,
  type AffiliateStore,
} from "./affiliate";

function memoryStore(initial: Record<string, string> = {}): AffiliateStore & { values: Record<string, string> } {
  const values = { ...initial };
  return {
    values,
    getItem: key => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
    removeItem: key => { delete values[key]; },
  };
}

describe("affiliate referral capture", () => {
  it("normalizes valid studyGuide affiliate codes and rejects others", () => {
    expect(normalizeAffiliateCode(" scal-abcdefgh ")).toBe("SCAL-ABCDEFGH");
    expect(normalizeAffiliateCode("SCAL-ABCDEFGH")).toBe("SCAL-ABCDEFGH");
    expect(normalizeAffiliateCode("SCAL-123")).toBeNull();
    expect(normalizeAffiliateCode("not-a-code")).toBeNull();
    expect(normalizeAffiliateCode(null)).toBeNull();
  });

  it("captures ref from the launch URL for thirty days", () => {
    const store = memoryStore();
    expect(captureAffiliateCode("?ref=scal-abcdefgh&p=jarvis", store, 1_000)).toBe("SCAL-ABCDEFGH");
    expect(currentAffiliateCode(store, 1_000 + AFFILIATE_TTL_MS - 1)).toBe("SCAL-ABCDEFGH");
    expect(currentAffiliateCode(store, 1_000 + AFFILIATE_TTL_MS)).toBeNull();
  });

  it("keeps an existing valid referral when a later URL has no valid code", () => {
    const store = memoryStore();
    captureAffiliateCode("?ref=SCAL-ABCDEFGH", store, 1_000);
    expect(captureAffiliateCode("?ref=bad", store, 2_000)).toBe("SCAL-ABCDEFGH");
    expect(currentAffiliateCode(store, 2_000)).toBe("SCAL-ABCDEFGH");
  });

  it("saves an entered code and clears an empty or invalid one", () => {
    const store = memoryStore();
    expect(saveAffiliateCode(store, " scal-abcdefgh ", 1_000)).toBe("SCAL-ABCDEFGH");
    expect(currentAffiliateCode(store, 1_000)).toBe("SCAL-ABCDEFGH");
    expect(saveAffiliateCode(store, "", 1_000)).toBeNull();
    expect(currentAffiliateCode(store, 1_000)).toBeNull();
  });
});
