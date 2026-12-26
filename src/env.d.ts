// AUTH_TOKEN 与 CF_API_TOKEN 均为 secret（wrangler secret put），不在 wrangler.jsonc vars 中
interface Env {
	AUTH_TOKEN: string;
	CF_API_TOKEN: string;
}
