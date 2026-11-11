// @vitest-environment node
/** The console's brand in emails (feature 007, tasks T059 and T062, contracts/brand.md). */
import { describe, expect, it } from "vitest";

import { renderEmail } from "../../../src/server/auth/emails";
import { brandEmailOptions } from "../../../src/server/console/brand";
import { defineBrand } from "../../../src/ui/brand/define-brand";

const content = { to: "ada@example.com", subject: "Hello", intro: "Intro.", outro: "Outro." };

describe("brandEmailOptions", () => {
  it("maps the sender, color, footer, font and an absolute logo", () => {
    const brand = defineBrand({
      name: "Forecast",
      logo: { light: "/brand/logo.svg" },
      fonts: { sans: "Inter" },
      email: { fromName: "Forecast Team", footer: "Forecast by Avrik AI", color: "#1d4ed8" },
    });
    expect(brandEmailOptions(brand, "https://forecast.example.com")).toEqual({
      name: "Forecast Team",
      primaryColor: "#1d4ed8",
      footer: "Forecast by Avrik AI",
      fontFamily: '"Inter", system-ui, sans-serif',
      logoUrl: "https://forecast.example.com/brand/logo.svg",
    });
  });

  it("falls back to the brand's name and leaves unset elements out", () => {
    expect(brandEmailOptions(defineBrand({ name: "Plain" }), "http://localhost:3200")).toEqual({ name: "Plain" });
  });
});

describe("renderEmail with a footer", () => {
  it("shows the footer and font when set", () => {
    const mail = renderEmail(
      { name: "Forecast", footer: "Forecast by Avrik AI", fontFamily: '"Inter", sans-serif' },
      content,
    );
    expect(mail.html).toContain("Forecast by Avrik AI");
    expect(mail.html).toContain("font-family:&quot;Inter&quot;, sans-serif");
    expect(mail.text).toContain("Forecast by Avrik AI");
  });

  it("is unchanged without them", () => {
    const mail = renderEmail({ name: "Forecast" }, content);
    expect(mail.html).not.toContain("font-family");
    expect(mail.text.endsWith("— Forecast")).toBe(true);
  });
});
