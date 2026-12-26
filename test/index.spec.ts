import { describe, it, expect, vi, afterEach } from "vitest";
// @ts-expect-error -- worker module without types export map
import handler, { isDomainAllowed, isValidName, isValidValue, isValidTtl } from "../src/index";

const ENV = {
	ALLOWED_DOMAINS: "*.example.com,app.example.org",
	AUTH_TOKEN: "client-token",
	CREATE_IF_MISSING: "false",
	CF_API_TOKEN: "cf-api-token",
} as unknown as Env;

function post(body: Record<string, unknown>, token?: string): Request {
	return new Request("https://worker.dev/dns", {
		method: "POST",
		headers: token ? { Authorization: `Bearer ${token}` } : {},
		body: JSON.stringify(body),
	});
}

function cfOk(result: unknown) {
	return Response.json({ success: true, errors: [], result });
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("isDomainAllowed", () => {
	it("matches wildcard subdomains at any depth", () => {
		expect(isDomainAllowed("a.example.com", ENV.ALLOWED_DOMAINS)).toBe(true);
		expect(isDomainAllowed("b.a.example.com", ENV.ALLOWED_DOMAINS)).toBe(true);
	});

	it("does not match the bare domain for wildcard entries", () => {
		expect(isDomainAllowed("example.com", ENV.ALLOWED_DOMAINS)).toBe(false);
	});

	it("matches exact domains only when equal", () => {
		expect(isDomainAllowed("app.example.org", ENV.ALLOWED_DOMAINS)).toBe(true);
		expect(isDomainAllowed("x.app.example.org", ENV.ALLOWED_DOMAINS)).toBe(false);
	});

	it("is case insensitive and rejects lookalikes", () => {
		expect(isDomainAllowed("A.EXAMPLE.COM", ENV.ALLOWED_DOMAINS)).toBe(true);
		expect(isDomainAllowed("notexample.com", ENV.ALLOWED_DOMAINS)).toBe(false);
	});
});

describe("isValidName", () => {
	it.each(["a.example.com", "app-1.example.org"])("%s is valid", (name) => {
		expect(isValidName(name)).toBe(true);
	});

	it.each(["", ".example.com", "example.com.", "-bad.com", "a..b.com"])("'%s' is invalid", (name) => {
		expect(isValidName(name)).toBe(false);
	});
});

describe("isValidValue", () => {
	it("validates A records as IPv4", () => {
		expect(isValidValue("A", "203.0.113.7")).toBe(true);
		expect(isValidValue("A", "999.0.113.7")).toBe(false);
		expect(isValidValue("A", "::1")).toBe(false);
	});

	it("validates AAAA records as IPv6", () => {
		expect(isValidValue("AAAA", "2001:db8::1")).toBe(true);
		expect(isValidValue("AAAA", "not-an-ip")).toBe(false);
	});

	it("accepts any non-empty string for CNAME and TXT", () => {
		expect(isValidValue("CNAME", "example.com")).toBe(true);
		expect(isValidValue("TXT", "v=spf1 -all")).toBe(true);
		expect(isValidValue("TXT", "")).toBe(false);
	});

	it("rejects non-string values", () => {
		expect(isValidValue("A", 42)).toBe(false);
	});
});

describe("isValidTtl", () => {
	it.each([undefined, null, 1, 60, 86400])("%s is valid", (ttl) => {
		expect(isValidTtl(ttl)).toBe(true);
	});

	it.each([59, 86401, 3.5, "300"])("%s is invalid", (ttl) => {
		expect(isValidTtl(ttl)).toBe(false);
	});
});

describe("POST /dns", () => {
	it("returns 404 for unknown paths and 405 for GET", async () => {
		const res = await handler.fetch(new Request("https://worker.dev/other"), ENV, {} as ExecutionContext);
		expect(res.status).toBe(404);

		const getRes = await handler.fetch(new Request("https://worker.dev/dns"), ENV, {} as ExecutionContext);
		expect(getRes.status).toBe(405);
	});

	it("returns 401 without a valid token", async () => {
		const res = await handler.fetch(post({ name: "a.example.com", type: "A", value: "203.0.113.7" }), ENV, {} as ExecutionContext);
		expect(res.status).toBe(401);

		const badRes = await handler.fetch(post({ name: "a.example.com", type: "A", value: "203.0.113.7" }, "wrong"), ENV, {} as ExecutionContext);
		expect(badRes.status).toBe(401);

		const cfTokenAsClient = await handler.fetch(post({ name: "a.example.com", type: "A", value: "203.0.113.7" }, "cf-api-token"), ENV, {} as ExecutionContext);
		expect(cfTokenAsClient.status).toBe(401);
	});

	it("accepts the token from the JSON body field", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/zones?name=")) return cfOk([{ id: "zone1", name: "example.com" }]);
			return cfOk([]);
		}));

		const res = await handler.fetch(
			post({ token: "client-token", name: "a.example.com", type: "A", value: "203.0.113.7" }),
			ENV,
			{} as ExecutionContext,
		);
		expect(res.status).toBe(400); // record not found (CREATE_IF_MISSING=false)
		const body = await res.json();
		expect(body.error).toBe("record not found");
	});

	it("rejects disallowed domains and bad types before calling the API", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		const domainRes = await handler.fetch(post({ name: "a.other.com", type: "A", value: "203.0.113.7" }, "client-token"), ENV, {} as ExecutionContext);
		expect(domainRes.status).toBe(400);

		const typeRes = await handler.fetch(post({ name: "a.example.com", type: "MX", value: "mail" }, "client-token"), ENV, {} as ExecutionContext);
		expect(typeRes.status).toBe(400);

		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("patches an existing record and returns it", async () => {
		const calls: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push(`${init?.method ?? "GET"} ${url}`);
			if (/\/zones\?name=/.test(url)) return cfOk([{ id: "zone1", name: "example.com" }]);
			if (init?.method === "PATCH") {
				return cfOk({ id: "rec1", name: "a.example.com", type: "A", content: JSON.parse(String(init.body)).content, ttl: 300 });
			}
			return cfOk([{ id: "rec1", name: "a.example.com", type: "A", content: "203.0.113.7", ttl: 300 }]);
		}));

		const res = await handler.fetch(
			post({ name: "a.example.com", type: "A", value: "203.0.113.7" }, "client-token"),
			ENV,
			{} as ExecutionContext,
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.ok).toBe(true);
		expect(calls.some((c) => c.startsWith("PATCH"))).toBe(true);
	});

	it("creates a record when CREATE_IF_MISSING is true", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (/\/zones\?name=/.test(url)) return cfOk([{ id: "zone1", name: "example.com" }]);
			if (init?.method === "POST") return cfOk({ id: "rec2", ...JSON.parse(String(init.body)) });
			return cfOk([]);
		}));

		const env = { ...ENV, CREATE_IF_MISSING: "true" } as unknown as Env;
		const res = await handler.fetch(
			post({ name: "a.example.com", type: "A", value: "203.0.113.7", ttl: 600 }, "client-token"),
			env,
			{} as ExecutionContext,
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.ok).toBe(true);
	});

	it("returns 502 when the upstream API fails", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			if (/\/zones\?name=/.test(String(input))) return cfOk([]);
			return Response.json({ success: false, errors: [{ message: "no such zone" }], result: null }, { status: 404 });
		}));

		const res = await handler.fetch(post({ name: "a.example.com", type: "A", value: "203.0.113.7" }, "client-token"), ENV, {} as ExecutionContext);
		expect(res.status).toBe(502);
	});
});
