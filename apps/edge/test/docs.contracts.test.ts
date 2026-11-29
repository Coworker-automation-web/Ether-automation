import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_ROUTES, ERROR_STATUS, PERMISSIONS, ROLES, SSE_EVENT, WS_CLOSE, ROOM_HEADERS, YJS, ROLE_KEY_DEFAULT_EXPIRY_HOURS, MAX_UPLOAD_BYTES } from "@ether/shared";
import { describe, expect, it } from "vitest";

const doc = readFileSync(join(import.meta.dirname, "../../../docs/CONTRACTS.md"), "utf8");
const has = (needle: string | number) => doc.includes(String(needle));

describe("docs/CONTRACTS.md stays in sync with @ether/shared", () => {
  it("mentions every action", () => {
    for (const a of Object.keys(PERMISSIONS)) expect(has(`\`${a}\``), `action ${a}`).toBe(true);
  });
  it("mentions every route path", () => {
    for (const r of API_ROUTES) expect(has(r.path), `${r.method} ${r.path}`).toBe(true);
  });
  it("mentions every error code with its status", () => {
    for (const [code, status] of Object.entries(ERROR_STATUS)) {
      const row = doc.split("\n").find((l) => l.includes(`\`${code}\``) && l.startsWith("|"));
      expect(row, `error code ${code}`).toBeDefined();
      expect(row!.startsWith(`| ${status} |`), `${code} should be listed under ${status}`).toBe(true);
    }
  });
  it("mentions roles, SSE events, close codes, room headers and Yjs names", () => {
    for (const x of [...ROLES, ...Object.values(SSE_EVENT), ...Object.values(WS_CLOSE), ...Object.values(ROOM_HEADERS), ...Object.values(YJS)]) {
      expect(has(x), String(x)).toBe(true);
    }
    expect(has(ROLE_KEY_DEFAULT_EXPIRY_HOURS)).toBe(true);
    expect(has("1 500 000") && MAX_UPLOAD_BYTES === 1_500_000).toBe(true);
  });
});
