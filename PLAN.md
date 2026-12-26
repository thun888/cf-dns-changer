# cf-dns-changer 实施计划

## 目标

一个 Cloudflare Worker，对外提供单一 API：接收域名、记录类型和数值，校验后调用 Cloudflare DNS API 修改对应解析记录。认证通过环境变量中的 token 完成；允许操作的域名范围由环境变量定义（支持泛域名与精确域名）。

## 配置（wrangler.jsonc vars / secrets）

| 变量 | 说明 |
|------|------|
| `ALLOWED_DOMAINS` | 允许的域名列表，逗号分隔。每项可以是泛域名（如 `*.example.com`）或精确域名（如 `app.example.com`）。匹配规则见下文 |
| `AUTH_TOKEN` | secret（`wrangler secret put AUTH_TOKEN`），客户端调用本 API 的认证 token，与 Cloudflare 无关 |
| `CF_API_TOKEN` | secret，account-scoped Cloudflare API token（需 DNS Write + Zone Read 权限），仅用于自动探测 zone 和读写记录，只保存在云端 |
| `CREATE_IF_MISSING` | `"true"` / `"false"`。目标记录不存在时是否自动创建；默认 `false`（返回 400） |

## API 设计

### POST /dns

认证：请求头 `Authorization: Bearer <token>`，或 JSON body 中的 `token` 字段。与 `AUTH_TOKEN` 比对（不是 CF API 的 token），不匹配或缺失返回 401。只支持单个 token。

请求体（JSON）：

```json
{
	"name": "app.example.com",
	"type": "A",
	"value": "203.0.113.7",
	"ttl": 300,
	"proxied": false
}
```

- `name`：必填，必须落在 `ALLOWED_DOMAINS` 定义的范围内。
- `type`：必填，白名单 `A | AAAA | CNAME | TXT`。一次请求只改一条记录。
- `value`：必填，按 type 校验格式（A/AAAA 为 IP，CNAME/TXT 为字符串）。
- `ttl` / `proxied`：可选；缺省用 Cloudflare API 默认值（TTL=1 即 auto、proxied=false），指定则透传。

响应：

| 状态码 | 场景 |
|--------|------|
| 200 | 修改成功，返回 `{ ok: true, record }` |
| 400 | 参数缺失 / type 不支持 / value 格式错误 / name 不在允许范围 / 记录不存在且 UPSERT=false |
| 401 | token 无效或缺失 |
| 502 | Cloudflare API 调用失败（透传上游错误摘要） |

## 域名校验规则

- `ALLOWED_DOMAINS` 中的泛域名项 `*.example.com`：匹配其子域，**不含裸域本身**（即 `a.example.com`、`b.a.example.com` 通过；`example.com` 不通过）。
- 精确域名项：仅完全相等才通过。
- 校验前统一小写化；拒绝以 `.` 开头/结尾等畸形输入。

## Cloudflare API 交互流程（zone 自动探测）

1. 从目标域名的最长后缀开始逐级向上，用 account-scoped token 调 `GET /zones?name=<suffix>` 查找所属 zone；命中即停。
2. `GET /zones/{zone}/dns_records?name=...&type=...` 查询现有记录（同名同类型可能多条）。
3. 存在：逐条 `PUT` 更新为新值（保留原 TTL/proxy，除非请求指定）；不存在：按 `CREATE_IF_MISSING` 决定创建或返回 400。

## 实施步骤

1. 初始化 wrangler.jsonc（name、compatibility_date、vars），运行 `npx wrangler types` 生成 Env 类型。
2. 实现认证与路由（POST /dns，其余路径 404/405）。
3. 实现域名范围匹配函数 + type/value/ttl/proxied 校验，纯函数便于测试。
4. 实现 zone 探测与 DNS records 查询/创建/更新逻辑。
5. vitest-pool-workers 编写单测：域名匹配、请求校验、错误分支；Cloudflare API 调用用 fetch mock。
6. `wrangler deploy`，用 curl 验证真实环境。
