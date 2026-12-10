import { describe, expect, it, vi, afterEach } from "vitest";
import { detectDeviceLocale, formatTemplate, resolveLocale } from "./locale";
import { en } from "./en";
import { es } from "./es";

describe("i18n locale detection and resolution", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to English when navigator is unavailable", () => {
    vi.stubGlobal("navigator", undefined);
    expect(detectDeviceLocale()).toBe("en");
  });

  it("detects Spanish when device language starts with es", () => {
    vi.stubGlobal("navigator", { language: "es-AR", languages: ["es-AR", "en-US"] });
    expect(detectDeviceLocale()).toBe("es");

    vi.stubGlobal("navigator", { language: "es", languages: ["es"] });
    expect(detectDeviceLocale()).toBe("es");
  });

  it("falls back to English for non-Spanish device languages", () => {
    vi.stubGlobal("navigator", { language: "fr-FR", languages: ["fr-FR"] });
    expect(detectDeviceLocale()).toBe("en");

    vi.stubGlobal("navigator", { language: "pt-BR", languages: ["pt-BR"] });
    expect(detectDeviceLocale()).toBe("en");
  });

  it("respects explicit language preferences over device language", () => {
    vi.stubGlobal("navigator", { language: "es-ES", languages: ["es-ES"] });
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale("es")).toBe("es");
    expect(resolveLocale("auto")).toBe("es");
  });

  it("interpolates template variables cleanly", () => {
    expect(formatTemplate("Hello {name}, {count} files", { name: "Ada", count: 3 })).toBe(
      "Hello Ada, 3 files"
    );
  });

  it("keeps identical key sets between en and es dictionaries", () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
  });
});
