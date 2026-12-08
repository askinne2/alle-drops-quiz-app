/**
 * Client-side reader for the consent the quiz embed injects into `window.AlleDropsQuizConfig`.
 * The HTML is sanitized server-side by `sanitizeConsentHtml` before it reaches the config.
 * Falls back to the built-in text + legacy `CONSENT_VERSION` when the config has no usable
 * consent (admin preview in app.quiz.tsx, old cached bundles/embeds).
 */
import { BUILTIN_CONSENT_HTML } from "./builtin";
import { CONSENT_VERSION } from "../consent-version";

export type ClientConsent = { html: string; version: string };

export function getClientConsent(): ClientConsent {
  const fallback: ClientConsent = { html: BUILTIN_CONSENT_HTML, version: CONSENT_VERSION };
  if (typeof window === "undefined") return fallback;
  const c = (window as unknown as { AlleDropsQuizConfig?: { consent?: unknown } }).AlleDropsQuizConfig
    ?.consent as { html?: unknown; version?: unknown } | undefined;
  if (
    !c ||
    typeof c.html !== "string" ||
    typeof c.version !== "string" ||
    c.html.trim() === "" ||
    c.version.trim() === ""
  ) {
    return fallback;
  }
  return { html: c.html, version: c.version };
}
