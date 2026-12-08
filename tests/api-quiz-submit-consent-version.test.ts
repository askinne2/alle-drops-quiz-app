/** POST /api/quiz/submit rejects consent_version labels the server never issued. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockInsertSubmission, mockConsentVersionExists } = vi.hoisted(() => ({
  mockInsertSubmission: vi.fn(),
  mockConsentVersionExists: vi.fn(),
}));

vi.mock("../app/shopify.server", () => ({ unauthenticated: { admin: vi.fn() } }));
vi.mock("../app/lib/submissions", () => ({ insertSubmission: mockInsertSubmission }));
vi.mock("../app/lib/submission-files", () => ({ insertSubmissionFiles: vi.fn() }));
vi.mock("../app/lib/consent/store.server", () => ({
  consentVersionExists: mockConsentVersionExists,
}));

import { action } from "../app/routes/api.quiz.submit";
import { CONSENT_VERSION } from "../app/lib/consent-version";

function payload(overrides: Record<string, unknown> = {}) {
  return {
    state: "tennessee",
    name: "Test Patient",
    dob: "1990-01-15",
    email: "consent-test@example.com",
    phone: "6155551234",
    symptom_profile_id: `AOD_TEST_${Date.now()}`,
    quiz_score: 9,
    score_bracket: "9+",
    quiz_date: "2026-08-10T00:00:00.000Z",
    answers: { taking_meds: "no" },
    completion_time: 120,
    ...overrides,
  };
}

function call(body: unknown): Promise<Response> {
  const req = new Request("https://x.test/api/quiz/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return action({ request: req, params: {}, context: {} } as unknown as Parameters<typeof action>[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockInsertSubmission.mockResolvedValue({ id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", created_at: "2026-08-10T00:00:00.000Z" });
});

describe("submit consent_version check", () => {
  it("issued page label proceeds to insert", async () => {
    mockConsentVersionExists.mockResolvedValue(true);
    const res = await call(payload({ consent_version: "page-2026-12-08-abcdef01" }));
    expect(res.status).toBe(200);
    expect(mockConsentVersionExists).toHaveBeenCalledWith("page-2026-12-08-abcdef01");
    expect(mockInsertSubmission).toHaveBeenCalledOnce();
  });

  it("older still-stored label (resumed session) proceeds", async () => {
    mockConsentVersionExists.mockResolvedValue(true);
    const res = await call(payload({ consent_version: "page-2026-11-01-00112233" }));
    expect(res.status).toBe(200);
    expect(mockInsertSubmission).toHaveBeenCalledOnce();
  });

  it("legacy CONSENT_VERSION proceeds without a DB lookup", async () => {
    const res = await call(payload({ consent_version: CONSENT_VERSION }));
    expect(res.status).toBe(200);
    expect(mockConsentVersionExists).not.toHaveBeenCalled();
    expect(mockInsertSubmission).toHaveBeenCalledOnce();
  });

  it("unknown label -> 400, no insert, log has no PHI and at most 24 label chars", async () => {
    mockConsentVersionExists.mockResolvedValue(false);
    const spies = [vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "log")].map((s) =>
      s.mockImplementation(() => {})
    );
    const label = "FORGED-" + "x".repeat(60);
    const res = await call(payload({ consent_version: label }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown consent version" });
    expect(mockInsertSubmission).not.toHaveBeenCalled();
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).toContain(JSON.stringify(JSON.stringify(label.slice(0, 24))));
    expect(logged).not.toContain(label.slice(0, 25));
    expect(logged).not.toContain("consent-test@example.com");
    expect(logged).not.toContain("Test Patient");
    spies.forEach((s) => s.mockRestore());
  });

  it("missing consent_version keeps current behavior (insert, no lookup)", async () => {
    const res = await call(payload());
    expect(res.status).toBe(200);
    expect(mockConsentVersionExists).not.toHaveBeenCalled();
    expect(mockInsertSubmission).toHaveBeenCalledOnce();
  });

  it("non-string consent_version is treated as missing", async () => {
    const res = await call(payload({ consent_version: 123 }));
    expect(mockConsentVersionExists).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(mockInsertSubmission).toHaveBeenCalledOnce();
    expect(mockInsertSubmission.mock.calls[0][0]).toHaveProperty("consent_version", undefined);
  });

  it("rejected label is logged JSON-quoted so control characters cannot forge log lines", async () => {
    mockConsentVersionExists.mockResolvedValue(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call(payload({ consent_version: "page\nFAKE LOG LINE" }));
    expect(res.status).toBe(400);
    const args = warn.mock.calls.flat();
    expect(args).toContain(JSON.stringify("page\nFAKE LOG LINE"));
    expect(args.some((a) => typeof a === "string" && a.includes("\n"))).toBe(false);
    warn.mockRestore();
  });

  it("lookup throwing -> 500 Could not save assessment, no insert, code-only log", async () => {
    mockConsentVersionExists.mockRejectedValue(Object.assign(new Error("secret detail"), { code: "ECONNREFUSED" }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call(payload({ consent_version: "page-2026-12-08-abcdef01" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Could not save assessment" });
    expect(mockInsertSubmission).not.toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain("secret detail");
    err.mockRestore();
  });
});
