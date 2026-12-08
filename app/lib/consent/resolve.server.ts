/**
 * Resolve which consent HTML + version label to show.
 * Order: hidden Shopify page (60 s cache) -> latest DB snapshot -> built-in text.
 * Shop: SHOPIFY_SHOP_DOMAIN when set (prod); the caller's `?shop=` is used only when the env var is
 * unset (dev) and it is a well-formed *.myshopify.com domain. The Shopify read is raced against a
 * 2.5 s timeout so a slow Admin API never blocks /quiz-embed; a fallback result is cached for 30 s.
 * Never throws. Logs source / page id / hash prefix / counts only, never consent HTML.
 */
import { createHash } from "node:crypto";
import { getAdminClient } from "../shopify/admin-client.server";
import { sanitizeConsentHtml } from "./sanitize";
import { recordConsentVersion, getLatestConsentVersion } from "./store.server";
import { BUILTIN_CONSENT_HTML } from "./builtin";
import { CONSENT_VERSION } from "../consent-version";

export const CONSENT_PAGE_HANDLE = "patient-consent";
const CACHE_TTL_MS = 60_000;
const FALLBACK_TTL_MS = 30_000;
export const SHOPIFY_TIMEOUT_MS = 2_500;
const MAX_CACHE_ENTRIES = 50;
const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export type ResolvedConsent = { html: string; version: string; source: "shopify" | "snapshot" | "builtin" };

// `handle:` search is not exact-match, so fetch a few hits and pick the exact handle below.
// No published filter: the consent page is meant to stay hidden (unpublished).
const PAGE_QUERY = `#graphql
  query ConsentPage {
    pages(first: 5, query: "handle:${CONSENT_PAGE_HANDLE}") {
      nodes { id handle body updatedAt }
    }
  }`;

type PageNode = { id: string; handle?: string; body: string; updatedAt: string };

const cache = new Map<string, { value: ResolvedConsent; expires: number }>();
const inflight = new Map<string, Promise<ResolvedConsent>>();

export function __resetConsentCacheForTests(): void {
  cache.clear();
  inflight.clear();
}

export function __consentCacheSizeForTests(): number {
  return cache.size;
}

function setCache(shop: string, value: ResolvedConsent, ttlMs: number): void {
  const now = Date.now();
  cache.delete(shop);
  for (const [key, entry] of cache) {
    if (entry.expires <= now) cache.delete(key);
  }
  while (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(shop, { value, expires: now + ttlMs });
}

function effectiveShop(callerShop: string): string {
  const envShop = process.env.SHOPIFY_SHOP_DOMAIN?.trim();
  if (envShop) return envShop;
  return SHOP_DOMAIN_RE.test(callerShop) ? callerShop : "";
}

function hasVisibleText(html: string): boolean {
  const text = html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;|&#x0*a0;/gi, "")
    .replace(/\s+/g, "");
  return text.length > 0;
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
      data?: { pages?: { nodes?: PageNode[] } };
      errors?: unknown[];
    };
    if (Array.isArray(json.errors) && json.errors.length > 0) {
      // e.g. read_online_store_pages not yet approved, or a 401. Count only, never message text.
      console.warn("[consent] shopify graphql errors", { source: "shopify", errorCount: json.errors.length });
      return null;
    }
    const node = json.data?.pages?.nodes?.find((n) => n?.handle === CONSENT_PAGE_HANDLE);
    if (!node) {
      console.warn("[consent] page not found", { source: "shopify" });
      return null;
    }
    pageId = node.id;
    const html = sanitizeConsentHtml(node.body ?? "");
    if (!hasVisibleText(html)) {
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

function withTimeout(p: Promise<ResolvedConsent | null>, ms: number): Promise<ResolvedConsent | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.warn("[consent] shopify read timed out", { source: "shopify", timeoutMs: ms });
      resolve(null);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function fallback(): Promise<ResolvedConsent> {
  try {
    const snap = await getLatestConsentVersion();
    if (snap) return { html: snap.html, version: snap.version, source: "snapshot" };
  } catch {
    console.warn("[consent] snapshot lookup failed", { source: "snapshot" });
  }
  console.warn("[consent] using built-in consent text", { source: "builtin" });
  return { html: BUILTIN_CONSENT_HTML, version: CONSENT_VERSION, source: "builtin" };
}

async function resolveForShop(shop: string): Promise<ResolvedConsent> {
  const live = await withTimeout(fromShopify(shop), SHOPIFY_TIMEOUT_MS);
  if (live) {
    setCache(shop, live, CACHE_TTL_MS);
    return live;
  }
  const fb = await fallback();
  setCache(shop, fb, FALLBACK_TTL_MS);
  return fb;
}

/**
 * `callerShop` is the iframe's `?shop=` value. It is ignored when SHOPIFY_SHOP_DOMAIN is set.
 */
export async function resolveConsent(callerShop: string): Promise<ResolvedConsent> {
  const shop = effectiveShop(callerShop);
  if (!shop) return fallback();
  const hit = cache.get(shop);
  if (hit && hit.expires > Date.now()) return hit.value;
  const pending = inflight.get(shop);
  if (pending) return pending;
  const p = resolveForShop(shop).finally(() => inflight.delete(shop));
  inflight.set(shop, p);
  return p;
}
