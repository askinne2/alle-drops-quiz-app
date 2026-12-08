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

import {
  resolveConsent,
  CONSENT_PAGE_HANDLE,
  __resetConsentCacheForTests,
  __consentCacheSizeForTests,
} from "../app/lib/consent/resolve.server";
import { BUILTIN_CONSENT_HTML } from "../app/lib/consent/builtin";
import { CONSENT_VERSION } from "../app/lib/consent-version";

const SHOP = "aod.myshopify.com";
const page = (body: string) => ({
  id: "gid://shopify/Page/1",
  handle: "patient-consent",
  body,
  updatedAt: "2026-12-01T10:00:00Z",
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
    vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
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
    expect(q).toMatch(/nodes\s*\{[^}]*\bhandle\b/);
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

  it("falls back to snapshot when admin throws, caches the fallback for 30s only", async () => {
    vi.useFakeTimers();
    mockGetAdminClient.mockRejectedValue(new Error("boom"));
    mockLatest.mockResolvedValue({ html: "<p>snap</p>", version: "page-old" });
    const r = await resolveConsent(SHOP);
    expect(r).toEqual({ html: "<p>snap</p>", version: "page-old", source: "snapshot" });
    vi.advanceTimersByTime(20_000);
    await resolveConsent(SHOP);
    expect(mockGetAdminClient).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(11_000);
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

  it("skips Shopify when shop is empty and SHOPIFY_SHOP_DOMAIN is unset", async () => {
    vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "");
    const r = await resolveConsent("");
    expect(mockGetAdminClient).not.toHaveBeenCalled();
    expect(r.source).toBe("builtin");
  });

  describe("shop selection (C1)", () => {
    it("uses SHOPIFY_SHOP_DOMAIN when the caller sends no shop", async () => {
      vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "aod-prod.myshopify.com");
      adminReturning([page("<p>x</p>")]);
      const r = await resolveConsent("");
      expect(r.source).toBe("shopify");
      expect(mockGetAdminClient).toHaveBeenCalledWith("aod-prod.myshopify.com");
    });

    it("ignores a garbage or different caller shop when SHOPIFY_SHOP_DOMAIN is set", async () => {
      vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "aod-prod.myshopify.com");
      adminReturning([page("<p>x</p>")]);
      await resolveConsent("evil.example.com/../x");
      await resolveConsent("other.myshopify.com");
      expect(mockGetAdminClient).toHaveBeenCalledTimes(1);
      expect(mockGetAdminClient).toHaveBeenCalledWith("aod-prod.myshopify.com");
    });

    it("env unset: accepts a valid myshopify caller shop", async () => {
      vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "");
      adminReturning([page("<p>x</p>")]);
      expect((await resolveConsent(SHOP)).source).toBe("shopify");
      expect(mockGetAdminClient).toHaveBeenCalledWith(SHOP);
    });

    it.each(["evil.example.com", "AOD.myshopify.com", "x.myshopify.com.evil.io", "-x.myshopify.com", "a b.myshopify.com"])(
      "env unset: invalid caller shop %s makes no Shopify call",
      async (bad) => {
        vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "");
        const r = await resolveConsent(bad);
        expect(mockGetAdminClient).not.toHaveBeenCalled();
        expect(r.source).toBe("builtin");
      },
    );
  });

  describe("timeouts, fallback cache, in-flight sharing (I1, I2)", () => {
    it("a hung admin call resolves to the snapshot within 2500ms", async () => {
      vi.useFakeTimers();
      const graphql = vi.fn().mockReturnValue(new Promise(() => {}));
      mockGetAdminClient.mockResolvedValue({ graphql });
      mockLatest.mockResolvedValue({ html: "<p>snap</p>", version: "v-snap" });
      let settled: unknown;
      const p = resolveConsent(SHOP).then((r) => (settled = r));
      await vi.advanceTimersByTimeAsync(2_400);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(100);
      await p;
      expect(settled).toEqual({ html: "<p>snap</p>", version: "v-snap", source: "snapshot" });
    });

    it("a hung getAdminClient resolves to builtin within the timeout", async () => {
      vi.useFakeTimers();
      mockGetAdminClient.mockReturnValue(new Promise(() => {}));
      const p = resolveConsent(SHOP);
      await vi.advanceTimersByTimeAsync(2_500);
      expect((await p).source).toBe("builtin");
    });

    it("after a timeout, a second call within 30s makes no admin call", async () => {
      vi.useFakeTimers();
      const graphql = vi.fn().mockReturnValue(new Promise(() => {}));
      mockGetAdminClient.mockResolvedValue({ graphql });
      const p = resolveConsent(SHOP);
      await vi.advanceTimersByTimeAsync(2_500);
      await p;
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await resolveConsent(SHOP)).source).toBe("builtin");
      expect(graphql).toHaveBeenCalledTimes(1);
    });

    it("concurrent misses share one admin call", async () => {
      const g = adminReturning([page("<p>x</p>")]);
      const results = await Promise.all([resolveConsent(SHOP), resolveConsent(SHOP), resolveConsent(SHOP)]);
      expect(g).toHaveBeenCalledTimes(1);
      expect(mockGetAdminClient).toHaveBeenCalledTimes(1);
      expect(results.every((r) => r.source === "shopify")).toBe(true);
    });

    it("caps the cache at 50 entries (env unset, many valid shops)", async () => {
      vi.stubEnv("SHOPIFY_SHOP_DOMAIN", "");
      adminReturning([page("<p>x</p>")]);
      for (let i = 0; i < 60; i++) await resolveConsent(`shop${i}.myshopify.com`);
      expect(__consentCacheSizeForTests()).toBeLessThanOrEqual(50);
    });
  });

  describe("page validation (I3, M1, M2)", () => {
    it.each(["<p></p>", "<p>&nbsp;</p><h3></h3>", "<p>&#160; </p><br>", "<p>\u00a0</p>"])(
      "treats visually empty body %s as missing",
      async (body) => {
        adminReturning([page(body)]);
        const r = await resolveConsent(SHOP);
        expect(r.source).toBe("builtin");
        expect(mockRecord).not.toHaveBeenCalled();
      },
    );

    it("ignores a search hit whose handle is not exactly the consent handle", async () => {
      adminReturning([{ ...page("<p>wrong page</p>"), handle: "patient-consent-old" }]);
      const r = await resolveConsent(SHOP);
      expect(r.source).toBe("builtin");
      expect(mockRecord).not.toHaveBeenCalled();
    });

    it("picks the exact-handle node among several search hits", async () => {
      adminReturning([
        { ...page("<p>wrong</p>"), handle: "patient-consent-old" },
        { ...page("<p>right</p>"), id: "gid://shopify/Page/2" },
      ]);
      const r = await resolveConsent(SHOP);
      expect(r.html).toContain("right");
    });

    it("logs GraphQL errors (count only) distinctly from page-not-found", async () => {
      const graphql = vi.fn().mockResolvedValue({
        json: async () => ({ errors: [{ message: "Access denied for pages field. SECRET-MSG" }] }),
      });
      mockGetAdminClient.mockResolvedValue({ graphql });
      expect((await resolveConsent(SHOP)).source).toBe("builtin");
      const calls = warn.mock.calls.map((c) => String(c[0]));
      expect(calls).toContain("[consent] shopify graphql errors");
      expect(calls).not.toContain("[consent] page not found");
      expect(warn).toHaveBeenCalledWith("[consent] shopify graphql errors", { source: "shopify", errorCount: 1 });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET-MSG");
    });
  });

  it("warnings never contain html", async () => {
    adminReturning([page("<p>SECRET-CONSENT-TEXT</p>")]);
    mockRecord.mockRejectedValue(new Error("db down"));
    await resolveConsent(SHOP);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("SECRET-CONSENT-TEXT");
  });
});
