import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockGetAdminClient, mockRecord, mockLatest } = vi.hoisted(() => ({
  mockGetAdminClient: vi.fn(),
  mockRecord: vi.fn(),
  mockLatest: vi.fn(),
}));

vi.mock("../app/lib/shopify/admin-client.server", () => ({ getAdminClient: mockGetAdminClient }));
vi.mock("../app/lib/consent/store.server", () => ({
  recordConsentVersion: mockRecord,
  getLatestConsentVersion: mockLatest,
}));

import { resolveConsent, CONSENT_PAGE_HANDLE, __resetConsentCacheForTests } from "../app/lib/consent/resolve.server";
import { BUILTIN_CONSENT_HTML } from "../app/lib/consent/builtin";
import { CONSENT_VERSION } from "../app/lib/consent-version";

const SHOP = "aod.myshopify.com";
const page = (body: string) => ({
  id: "gid://shopify/Page/1",
  body,
  updatedAt: "2026-12-01T10:00:00Z",
  isPublished: false,
});
function adminReturning(nodes: unknown[]) {
  const graphql = vi.fn().mockResolvedValue({ json: async () => ({ data: { pages: { nodes } } }) });
  mockGetAdminClient.mockResolvedValue({ graphql });
  return graphql;
}

describe("resolveConsent", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.clearAllMocks();
    __resetConsentCacheForTests();
    mockRecord.mockResolvedValue({ id: "row1", version: "page-2026-12-01-abcd1234" });
    mockLatest.mockResolvedValue(null);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  it("uses the hidden Shopify page, sanitized", async () => {
    adminReturning([page("<h3>Hi</h3><script>x()</script><p>Body</p>")]);
    const r = await resolveConsent(SHOP);
    expect(r.source).toBe("shopify");
    expect(r.version).toBe("page-2026-12-01-abcd1234");
    expect(r.html).not.toContain("script");
    expect(r.html).toContain("Body");
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ pageId: "gid://shopify/Page/1", pageUpdatedAt: "2026-12-01T10:00:00Z" }));
  });

  it("queries by handle and does not filter on published", async () => {
    const g = adminReturning([page("<p>x</p>")]);
    await resolveConsent(SHOP);
    const q = g.mock.calls[0][0] as string;
    expect(CONSENT_PAGE_HANDLE).toBe("patient-consent");
    expect(q).toContain("handle:patient-consent");
    expect(q).not.toMatch(/published_status|isPublished:\s*true/);
    expect(q).toContain("updatedAt");
    expect(q).toContain("isPublished");
  });

  it("caches for 60s then refetches", async () => {
    vi.useFakeTimers();
    const g = adminReturning([page("<p>x</p>")]);
    await resolveConsent(SHOP);
    await resolveConsent(SHOP);
    expect(g).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await resolveConsent(SHOP);
    expect(g).toHaveBeenCalledTimes(2);
  });

  it("falls back to snapshot when admin throws, and does not cache the failure", async () => {
    mockGetAdminClient.mockRejectedValue(new Error("boom"));
    mockLatest.mockResolvedValue({ html: "<p>snap</p>", version: "page-old" });
    const r = await resolveConsent(SHOP);
    expect(r).toEqual({ html: "<p>snap</p>", version: "page-old", source: "snapshot" });
    await resolveConsent(SHOP);
    expect(mockGetAdminClient).toHaveBeenCalledTimes(2);
  });

  it("falls back to snapshot when page missing, then builtin when no snapshot", async () => {
    adminReturning([]);
    mockLatest.mockResolvedValueOnce({ html: "<p>snap</p>", version: "v" });
    expect((await resolveConsent(SHOP)).source).toBe("snapshot");
    __resetConsentCacheForTests();
    expect(await resolveConsent(SHOP)).toEqual({ html: BUILTIN_CONSENT_HTML, version: CONSENT_VERSION, source: "builtin" });
  });

  it("treats a body that sanitizes to empty as missing", async () => {
    adminReturning([page("<script>x()</script>   ")]);
    const r = await resolveConsent(SHOP);
    expect(r.source).toBe("builtin");
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it("falls through when recordConsentVersion throws", async () => {
    adminReturning([page("<p>x</p>")]);
    mockRecord.mockRejectedValue(new Error("db down"));
    mockLatest.mockResolvedValue({ html: "<p>snap</p>", version: "v" });
    expect((await resolveConsent(SHOP)).source).toBe("snapshot");
  });

  it("falls to builtin if the snapshot lookup also throws", async () => {
    adminReturning([]);
    mockLatest.mockRejectedValue(new Error("db down"));
    expect((await resolveConsent(SHOP)).source).toBe("builtin");
  });

  it("skips Shopify when shop is empty", async () => {
    const r = await resolveConsent("");
    expect(mockGetAdminClient).not.toHaveBeenCalled();
    expect(r.source).toBe("builtin");
  });

  it("warnings never contain html", async () => {
    adminReturning([page("<p>SECRET-CONSENT-TEXT</p>")]);
    mockRecord.mockRejectedValue(new Error("db down"));
    await resolveConsent(SHOP);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET-CONSENT-TEXT");
  });
});
