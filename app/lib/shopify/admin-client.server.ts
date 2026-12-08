/**
 * Shared Shopify Admin API client construction.
 * Tries the app's offline session via unauthenticated.admin(shop), then falls back to a direct
 * SHOPIFY_ADMIN_ACCESS_TOKEN (single-shop deployments). Returns null when neither is available.
 * Logs never include PHI.
 */
import { unauthenticated } from "../../shopify.server";

export type AdminClient = {
  graphql: (
    query: string,
    opts?: { variables?: Record<string, unknown> },
  ) => Promise<{ json: () => Promise<unknown> }>;
};

const API_VERSION = "2024-10";

export async function getAdminClient(shop: string): Promise<AdminClient | null> {
  try {
    const result = await unauthenticated.admin(shop);
    return result.admin as unknown as AdminClient;
  } catch (authErr) {
    console.warn("[shopify-admin] unauthenticated.admin failed, trying direct token:", (authErr as Error).message);
    // Fall back to direct Admin API access token (works for single-shop deployments).
    const directToken = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    const directShop = process.env.SHOPIFY_SHOP_DOMAIN || shop;
    if (directToken && directShop) {
      return {
        graphql: async (query, opts) => {
          const resp = await fetch(`https://${directShop}/admin/api/${API_VERSION}/graphql.json`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Shopify-Access-Token": directToken,
            },
            body: JSON.stringify({ query, variables: opts?.variables ?? {} }),
          });
          return { json: () => resp.json() };
        },
      };
    }
    return null;
  }
}
