import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const RAW = readFileSync(join(process.cwd(), "migrations", "006_create_consent_versions.sql"), "utf-8");
const BODY = RAW.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("migrations/006_create_consent_versions.sql", () => {
  it("creates consent_versions with unique version and sha256", () => {
    expect(BODY).toMatch(/CREATE TABLE IF NOT EXISTS consent_versions/);
    expect(BODY).toMatch(/version\s+TEXT NOT NULL UNIQUE/);
    expect(BODY).toMatch(/sha256\s+TEXT NOT NULL UNIQUE/);
  });

  it("grants only SELECT, INSERT to alledrops_app", () => {
    expect(BODY).toContain("GRANT SELECT, INSERT ON consent_versions TO alledrops_app;");
    expect(BODY.split("GRANT").length - 1).toBe(1);
  });

  it("has no destructive statements anywhere in the file", () => {
    for (const needle of ["UPDATE ", "DELETE", "DROP ", "TRUNCATE"]) {
      expect(RAW.split(needle).length - 1).toBe(0);
    }
  });

  it("documents manual-run instructions and an EXECUTED placeholder", () => {
    expect(RAW).toContain("gcloud sql backups");
    expect(RAW).toContain("EXECUTED");
  });
});
