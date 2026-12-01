import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, buildUrl, CSRF_HEADER, readCookie, request } from "./client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("readCookie", () => {
  it("reads a named cookie and decodes it", () => {
    expect(readCookie("sa_csrf", "a=1; sa_csrf=abc%3D%3D; b=2")).toBe("abc==");
    expect(readCookie("missing", "a=1")).toBeNull();
  });
});

describe("buildUrl", () => {
  it("drops empty query params", () => {
    expect(buildUrl("/students", { search: "", page: 2, courseId: undefined, includeOpen: false })).toBe("/api/v1/students?page=2&includeOpen=false");
  });
});

describe("request", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    document.cookie = "sa_csrf=token-123; path=/";
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    document.cookie = "sa_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
  });

  it("sends the CSRF header on mutating requests", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));
    await request("/sessions", { method: "POST", body: { courseId: "x" } });
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init.headers as Record<string, string>)[CSRF_HEADER]).toBe("token-123");
    expect(init.credentials).toBe("same-origin");
    expect(init.body).toBe(JSON.stringify({ courseId: "x" }));
  });

  it("does not send the CSRF header on GET", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, []));
    await request("/courses");
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init.headers as Record<string, string>)[CSRF_HEADER]).toBeUndefined();
  });

  it("does not set Content-Type for FormData bodies", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const fd = new FormData();
    fd.append("sequence", "1");
    await request("/sessions/1/frames", { method: "POST", body: fd });
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect(init.body).toBe(fd);
  });

  it("parses the error envelope into ApiError", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { code: "VERSION_CONFLICT", message: "Stale version", requestId: "r1", fieldErrors: { expectedVersion: "stale" } }));
    const err = await request("/reviews/1/resolve", { method: "POST", body: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const api = err as ApiError;
    expect(api.status).toBe(409);
    expect(api.code).toBe("VERSION_CONFLICT");
    expect(api.message).toBe("Stale version");
    expect(api.requestId).toBe("r1");
    expect(api.fieldErrors).toEqual({ expectedVersion: "stale" });
  });

  it("maps network failures to a NETWORK_ERROR ApiError", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = (await request("/engine/status").catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe("NETWORK_ERROR");
    expect(err.isNetwork).toBe(true);
  });

  it("dispatches sa:unauthenticated on 401", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { code: "UNAUTHENTICATED", message: "Sign in", requestId: "r" }));
    const listener = vi.fn();
    window.addEventListener("sa:unauthenticated", listener);
    await request("/auth/me").catch(() => undefined);
    window.removeEventListener("sa:unauthenticated", listener);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns undefined for 204", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(request("/auth/logout", { method: "POST" })).resolves.toBeUndefined();
  });
});
