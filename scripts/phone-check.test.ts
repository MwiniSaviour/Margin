import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("phone verification command", () => {
  it("runs the phone AI suite and the Kotlin compiler", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const command = pkg.scripts["phone:check"] as string | undefined;
    expect(command).toBeDefined();
    expect(command).toContain("vitest run src/mobileAi.test.ts");
    expect(command).toContain("compileDebugKotlin");
  });
});
