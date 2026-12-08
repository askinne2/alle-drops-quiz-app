/**
 * Resolve which consent HTML + version label to show.
 * Order: hidden Shopify page (60 s per-shop cache) -> latest DB snapshot -> built-in text.
 * Never throws. Logs source / page id / hash prefix only, never consent HTML.
 */
import { createHash } from "node:crypto";
import { getAdminClient } from "../shopify/admin-client.server";
import { sanitizeConsentHtml } from "./sanitize";
import { recordConsentVersion, getLatestConsentVersion } from "./store.server";
import { BUILTIN_CONSENT_HTML } from "./builtin";
import { CONSENT_VERSION } from "../consent-version";

export const CONSENT_PAGE_HANDLE = "patient-consent";
const CACHE_TTL_MS = 60_000;

export type ResolvedConsent = { html: string; version: string; source: "shopify" | "snapshot" | "builtin" };

const PAGE_QUERY = `#graphql
  query ConsentPage {
    pages(first: 1, query: "handle:${CONSENT_PAGE_HANDLE}") {
      nodes { id body updatedAt isPublished }
    }
  }`;

const cache = new Map<string, { value: ResolvedConsent; expires: number }>();

export function __resetConsentCacheForTests(): void {
  cache.clear();
}

function hashPrefix(html: string): string {
  return createHash("sha256").update(html, "utf8").digest("hex").slice(0, 8);
}

async function fromShopify(shop: string): Promise<ResolvedConsent | null> {
  let pageId: string | undefined;
  let prefix: string | undefined;
  try {
    const admin = await getAdminClient(shop);
    if (!admin) return null;
    const resp = await admin.graphql(PAGE_QUERY);
    const json = (await resp.json()) as {
      data?: { pages?: { nodes?: Array<{ id: string; body: string; updatedAt: string }> } };
    };
    const node = json.data?.pages?.nodes?.[0];
    if (!node) {
      console.warn("[consent] page not found", { source: "shopify" });
      return null;
    }
    pageId = node.id;
    const html = sanitizeConsentHtml(node.body ?? "");
    if (!html.replace(/\s+/g, "")) {
      console.warn("[consent] page body empty after sanitizing", { source: "shopify", pageId });
      return null;
    }
    prefix = hashPrefix(html);
    const { version } = await recordConsentVersion({ html, pageId: node.id, pageUpdatedAt: node.updatedAt });
    return { html, version, source: "shopify" };
  } catch (err) {
    console.warn("[consent] shopify resolve failed", {
      source: "shopify",
      pageId,
      hashPrefix: prefix,
      error: err instanceof Error ? err.name : "unknown",
    });
    return null;
  }
}

export async function resolveConsent(shop: string): Promise<ResolvedConsent> {
  if (shop) {
    const hit = cache.get(shop);
    if (hit && hit.expires > Date.now()) return hit.value;
    const live = await fromShopify(shop);
    if (live) {
      cache.set(shop, { value: live, expires: Date.now() + CACHE_TTL_MS });
      return live;
    }
  }
  try {
    const snap = await getLatestConsentVersion();
    if (snap) return { html: snap.html, version: snap.version, source: "snapshot" };
  } catch {
    console.warn("[consent] snapshot lookup failed", { source: "snapshot" });
  }
  console.warn("[consent] using built-in consent text", { source: "builtin" });
  return { html: BUILTIN_CONSENT_HTML, version: CONSENT_VERSION, source: "builtin" };
}
