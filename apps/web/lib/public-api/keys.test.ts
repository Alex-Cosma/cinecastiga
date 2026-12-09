import { describe, expect, it } from "vitest";
import { apiKeyHash, apiKeyPrefix, bearerKey, newApiKey } from "./keys";
import { API_KEY_PATTERN, apiKeyInput, apiKeyState } from "./shared";

describe("an API key", () => {
  it("is cc_ and forty letters and digits, different every time", () => {
    const keys = new Set(Array.from({ length: 200 }, () => newApiKey()));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(key).toMatch(API_KEY_PATTERN);
  });

  it("throws away the bytes that would favour some characters", () => {
    // 248–255 are over the largest multiple of 62: only the zeros are used, each giving „A”.
    const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i % 2 ? 255 : 0));
    expect(newApiKey(bytes)).toBe(`cc_${"A".repeat(40)}`);
  });

  it("is stored as its SHA-256 and shown by its first eleven characters", () => {
    const key = `cc_${"a".repeat(40)}`;
    expect(apiKeyHash(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(apiKeyHash(key)).not.toContain("aaaa");
    expect(apiKeyPrefix(key)).toBe("cc_aaaaaaaa");
  });

  it("is read only from the Authorization header, in a key's shape", () => {
    const key = newApiKey(), request = (headers: Record<string, string>, url = "https://x.test/api/v1/status") => new Request(url, { headers });
    expect(bearerKey(request({ authorization: `Bearer ${key}` }))).toBe(key);
    expect(bearerKey(request({ authorization: `bearer   ${key}` }))).toBe(key);
    expect(bearerKey(request({}))).toBeNull();
    expect(bearerKey(request({ authorization: key }))).toBeNull();
    expect(bearerKey(request({ authorization: "Bearer cc_short" }))).toBeNull();
    expect(bearerKey(request({ authorization: "Basic abc" }))).toBeNull();
    // never from the address, where it would reach logs
    expect(bearerKey(request({}, `https://x.test/api/v1/status?key=${key}`))).toBeNull();
  });
});

describe("the administrator's form for a key", () => {
  const ok = { name: "  Watchdog   Oltenia ", contact: "", perMinute: 60, perDay: 5000, expiresAt: "" };
  it("tidies the name and keeps empty fields empty", () => {
    expect(apiKeyInput(ok)).toEqual({ name: "Watchdog Oltenia", contact: null, perMinute: 60, perDay: 5000, expiresAt: null });
    expect(apiKeyInput({ ...ok, contact: "dev@exemplu.test", expiresAt: "2027-06-30" })).toMatchObject({ contact: "dev@exemplu.test", expiresAt: "2027-06-30" });
  });
  it("refuses what the table would refuse, with a reason", () => {
    for (const wrong of [{ ...ok, name: "x" }, { ...ok, perMinute: 0 }, { ...ok, perMinute: 601 }, { ...ok, perDay: 200_001 }, { ...ok, perMinute: 1.5 },
      { ...ok, perMinute: 100, perDay: 50 }, { ...ok, expiresAt: "30.06.2027" }, { ...ok, expiresAt: "2027-13-45" }, { ...ok, contact: "ab" }, null, []])
      expect(apiKeyInput(wrong)).toHaveProperty("error");
  });
  it("names a key's state", () => {
    const now = new Date("2026-12-09T10:00:00Z");
    expect(apiKeyState({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(apiKeyState({ revokedAt: null, expiresAt: "2026-12-09T09:00:00Z" }, now)).toBe("expired");
    expect(apiKeyState({ revokedAt: "2026-12-01T00:00:00Z", expiresAt: null }, now)).toBe("revoked");
  });
});
