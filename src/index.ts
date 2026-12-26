const API_BASE = "https://api.cloudflare.com/client/v4";
const RECORD_TYPES = new Set(["A", "AAAA", "CNAME", "TXT"]);

export function isDomainAllowed(name: string, allowedDomainsRaw: string): boolean {
	const nameLower = name.toLowerCase();
	return allowedDomainsRaw
		.split(",")
		.map((entry) => entry.trim().toLowerCase())
		.filter(Boolean)
		.some((entry) => {
			if (entry.startsWith("*.")) {
				const suffix = entry.slice(1); // ".example.com"
				return nameLower.endsWith(suffix) && nameLower.length > suffix.length;
			}
			return nameLower === entry;
		});
}

export function isValidName(name: string): boolean {
	if (name.length < 1 || name.length > 253) return false;
	if (name.startsWith(".") || name.endsWith(".")) return false;
	return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(name);
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function isIPv4(value: string): boolean {
	const m = value.match(IPV4_RE);
	return !!m && m.slice(1).every((part) => Number(part) <= 255);
}

const IPV6_RE = /^[0-9a-f:.]+$/i;
function isIPv6(value: string): boolean {
	if (!IPV6_RE.test(value)) return false;
	const groups = value.split("::");
	if (groups.length > 2) return false;
	return true;
}

export function isValidValue(type: string, value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0) return false;
	switch (type) {
		case "A":
			return isIPv4(value);
		case "AAAA":
			return isIPv6(value);
		default:
			return true;
	}
}

export function isValidTtl(ttl: unknown): boolean {
	if (ttl === undefined || ttl === null) return true;
	if (typeof ttl !== "number" || !Number.isInteger(ttl)) return false;
	return ttl === 1 || (ttl >= 60 && ttl <= 86400);
}

interface CfResponse<T> {
	success: boolean;
	errors: { message: string }[];
	result: T;
}

async function cfFetch<T>(env: Env, path: string, init?: RequestInit): Promise<CfResponse<T>> {
	const res = await fetch(`${API_BASE}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${env.CF_API_TOKEN}`,
			"Content-Type": "application/json",
			...(init?.headers ?? {}),
		},
	});
	const body = (await res.json()) as CfResponse<T>;
	if (!body.success) {
		throw new Error(body.errors.map((e) => e.message).join("; ") || `HTTP ${res.status}`);
	}
	return body;
}

interface Zone {
	id: string;
	name: string;
}

async function findZone(env: Env, name: string): Promise<Zone | null> {
	const labels = name.split(".");
	for (let i = 0; i < labels.length - 1; i++) {
		const candidate = labels.slice(i).join(".");
		const res = await cfFetch<Zone[]>(env, `/zones?name=${candidate}&status=active&per_page=1`);
		if (res.result.length > 0) return res.result[0];
	}
	return null;
}

interface DnsRecord {
	id: string;
	name: string;
	type: string;
	content: string;
	ttl: number;
	proxied?: boolean;
	data?: Record<string, unknown>;
}

export default {
	async fetch(request, env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/dns") return json({ ok: false, error: "not found" }, 404);
		if (request.method !== "POST") return json({ ok: false, error: "method not allowed" }, 405);

		let body: Record<string, unknown>;
		try {
			body = (await request.json()) as Record<string, unknown>;
		} catch {
			return json({ ok: false, error: "invalid JSON body" }, 400);
		}

		const authHeader = request.headers.get("Authorization") ?? "";
		const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
		const token = typeof body.token === "string" && body.token.length > 0 ? body.token : bearerToken;
		if (!token || token !== env.CF_API_TOKEN) {
			return json({ ok: false, error: "unauthorized" }, 401);
		}

		const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
		const type = typeof body.type === "string" ? body.type.toUpperCase() : "";
		if (!name || !isValidName(name)) return json({ ok: false, error: "invalid name" }, 400);
		if (!RECORD_TYPES.has(type)) return json({ ok: false, error: `unsupported type ${type}` }, 400);
		if (!isDomainAllowed(name, env.ALLOWED_DOMAINS)) {
			return json({ ok: false, error: "domain not allowed" }, 400);
		}
		if (!isValidValue(type, body.value)) return json({ ok: false, error: "invalid value" }, 400);

		const ttl = body.ttl;
		if (!isValidTtl(ttl)) return json({ ok: false, error: "invalid ttl" }, 400);
		const proxied = body.proxied;
		if (proxied !== undefined && typeof proxied !== "boolean") {
			return json({ ok: false, error: "invalid proxied" }, 400);
		}

		try {
			const zone = await findZone(env, name);
			if (!zone) return json({ ok: false, error: `no zone found for ${name}` }, 502);

			const listRes = await cfFetch<DnsRecord[]>(
				env,
				`/zones/${zone.id}/dns_records?name=${name}&type=${type}`,
			);
			const existing = listRes.result;

			if (existing.length > 0) {
				const patch: Record<string, unknown> = { content: body.value };
				if (ttl !== undefined && ttl !== null) patch.ttl = ttl;
				if (proxied !== undefined) patch.proxied = proxied;
				for (const record of existing) {
					await cfFetch<DnsRecord>(env, `/zones/${zone.id}/dns_records/${record.id}`, {
						method: "PATCH",
						body: JSON.stringify(patch),
					});
				}
			} else if ((env.CREATE_IF_MISSING as string) === "true") {
				await cfFetch<DnsRecord>(env, `/zones/${zone.id}/dns_records`, {
					method: "POST",
					body: JSON.stringify({
						name,
						type,
						content: body.value,
						...(ttl !== undefined && ttl !== null ? { ttl } : {}),
						...(proxied !== undefined ? { proxied } : {}),
					}),
				});
			} else {
				return json({ ok: false, error: "record not found" }, 400);
			}

			const finalRes = await cfFetch<DnsRecord[]>(env, `/zones/${zone.id}/dns_records?name=${name}&type=${type}`);
			return json({ ok: true, record: finalRes.result[0] ?? null });
		} catch (err) {
			return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502);
		}
	},
} satisfies ExportedHandler<Env>;

function json(data: unknown, status = 200): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}
