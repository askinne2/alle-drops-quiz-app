// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { ConsentStep } from "../app/components/quiz/ConsentStep";
import { getClientConsent } from "../app/lib/consent/client-config";
import { CONSENT_VERSION } from "../app/lib/consent-version";
import { buildSubmitPayload } from "../app/lib/quiz/payload";

type W = { AlleDropsQuizConfig?: unknown };
afterEach(() => {
  cleanup();
  delete (window as unknown as W).AlleDropsQuizConfig;
});

const step = () =>
  React.createElement(ConsentStep, { checked: false, onCheckedChange: () => {} });

describe("ConsentStep renders config consent", () => {
  it("renders injected html", () => {
    (window as unknown as W).AlleDropsQuizConfig = {
      consent: { html: "<h3>X</h3><p>Y</p>", version: "page-2026-12-08-abcdef01" },
    };
    const { container } = render(step());
    expect(container.textContent).toContain("X");
    expect(container.textContent).toContain("Y");
    expect(container.textContent).not.toContain("Laboratory Testing Authorization");
  });

  it("falls back to built-in when config absent", () => {
    const { container, getByText } = render(step());
    expect(container.textContent).toContain("Laboratory Testing Authorization");
    getByText("I have read and understand the information above.");
    getByText("Informed consent");
  });

  it("falls back when consent is malformed", () => {
    (window as unknown as W).AlleDropsQuizConfig = { consent: { html: 5 } };
    expect(getClientConsent().version).toBe(CONSENT_VERSION);
  });
});

describe("submit payload consent_version", () => {
  const input = {
    patientState: "tennessee",
    patientInfo: { name: "A", dob: "1990-01-01", email: "a@b.co", phone: "6155551234" },
    symptomProfileId: "p1",
    answers: {},
    score: 1,
    scoreBracket: "0-2",
    startTime: Date.now(),
  } as never;

  it("uses the injected version", () => {
    (window as unknown as W).AlleDropsQuizConfig = {
      consent: { html: "<p>x</p>", version: "page-2026-12-08-abcdef01" },
    };
    expect(buildSubmitPayload(input).consent_version).toBe("page-2026-12-08-abcdef01");
  });

  it("uses CONSENT_VERSION without config", () => {
    expect(buildSubmitPayload(input).consent_version).toBe(CONSENT_VERSION);
  });
});
