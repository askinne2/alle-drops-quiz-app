/** getAdminClient is shared by submit and consent; its warning must not claim to be [submit]. */
import { describe, it, expect, vi } from "vitest";

vi.mock("../app/shopify.server", () => ({
  unauthenticated: { admin: vi.fn().mockRejectedValue(new Error("no session")) },
}));

import { getAdminClient } from "../app/lib/shopify/admin-client.server";

describe("getAdminClient log prefix", () => {
  it("warns under [shopify-admin] when the offline session is missing", async () => {
    vi.stubEnv("SHOPIFY_ADMIN_ACCESS_TOKEN", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await getAdminClient("x.myshopify.com");
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[shopify-admin\] /);
    warn.mockRestore();
    vi.unstubAllEnvs();
  });
});
