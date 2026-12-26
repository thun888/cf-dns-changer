# Cloudflare Workers

STOP. Your knowledge of Cloudflare Workers APIs and limits may be outdated. Always retrieve current documentation before any Workers, KV, R2, D1, Durable Objects, Queues, Vectorize, AI, or Agents SDK task.

按照以下要求完成目标：

1. 在完成阶段性功能后参照历史Commit和语义化提交格式提交Commit。不允许使用破折号，简短
2. 注释要克制。默认不写注释，不为显而易见的代码写注释，不复述代码，不解释常识，不总结架构，不描述调用关系，不写“为了提高可维护性”之类的套话。只有代码本身无法表达、但维护者确实必须知道的业务约定或实现原因才写注释。优先让代码自己说明问题。只描述当前行为，不需要描述过去的改动。
3. 简单功能不需要编写测试，如果需要帮助，请停止任务交由用户复核
4. 不要因为权限问题修改已有可以使用的代码或添加冗余代码
5. 需要运行计算密集型程序时，尽量多线程，用满计算资源

## Docs

- https://developers.cloudflare.com/workers/
- MCP: `https://docs.mcp.cloudflare.com/mcp`

For all limits and quotas, retrieve from the product's `/platform/limits/` page. eg. `/workers/platform/limits`

## Commands

| Command | Purpose |
|---------|---------|
| `npx wrangler dev` | Local development |
| `npx wrangler deploy` | Deploy to Cloudflare |
| `npx wrangler types` | Generate TypeScript types |

Run `wrangler types` after changing bindings in wrangler.jsonc.

## Node.js Compatibility

https://developers.cloudflare.com/workers/runtime-apis/nodejs/

## Errors

- **Error 1102** (CPU/Memory exceeded): Retrieve limits from `/workers/platform/limits/`
- **All errors**: https://developers.cloudflare.com/workers/observability/errors/

## Product Docs

Retrieve API references and limits from:
`/kv/` · `/r2/` · `/d1/` · `/durable-objects/` · `/queues/` · `/vectorize/` · `/workers-ai/` · `/agents/`

## Best Practices (conditional)

If the application uses Durable Objects or Workflows, refer to the relevant best practices:

- Durable Objects: https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/
- Workflows: https://developers.cloudflare.com/workflows/build/rules-of-workflows/
