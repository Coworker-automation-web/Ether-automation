import { describe, expect, it } from "vitest";
import { MAX_URL_LENGTH, safeHttpUrl } from "../safe-url";

describe("safeHttpUrl", () => {
  it("accepts absolute http and https URLs and returns the parser's serialisation", () => {
    expect(safeHttpUrl("https://example.com")).toBe("https://example.com/");
    expect(safeHttpUrl("http://example.com/a b".replace(" ", "%20"))).toBe("http://example.com/a%20b");
    expect(safeHttpUrl("  HTTPS://Example.COM/Path?q=1&r=2#frag  ")).toBe("https://example.com/Path?q=1&r=2#frag");
    expect(safeHttpUrl("https://example.com:8443/x")).toBe("https://example.com:8443/x");
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "ftp://example.com/",
    "mailto:a@example.com",
    "tel:+123456",
    "blob:https://example.com/uuid",
  ])("refuses %j", (raw) => {
    expect(safeHttpUrl(raw)).toBeNull();
  });

  it("refuses anything that is not an absolute http(s) URL", () => {
    for (const raw of ["", "   ", "example.com", "//example.com", "/path", "#frag", "?q=1", "https:", "https://", "http:/example.com"]) {
      expect(safeHttpUrl(raw), raw).toBeNull();
    }
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
  });

  it("refuses URLs the parser would silently repair", () => {
    expect(safeHttpUrl("https:\\\\evil.example")).toBeNull();
    expect(safeHttpUrl("https://exa mple.com")).toBeNull();
    expect(safeHttpUrl("https://example.com/\u0000")).toBeNull();
    expect(safeHttpUrl("https://example.com/\u0085")).toBeNull();
  });

  it("refuses embedded credentials, which make a link read as one site and open another", () => {
    expect(safeHttpUrl("https://trusted.example@evil.example/")).toBeNull();
    expect(safeHttpUrl("https://user:pass@example.com/")).toBeNull();
  });

  it("caps the length", () => {
    const long = "https://example.com/" + "a".repeat(MAX_URL_LENGTH);
    expect(safeHttpUrl(long)).toBeNull();
    expect(safeHttpUrl("https://example.com/" + "a".repeat(100))).not.toBeNull();
  });
});
