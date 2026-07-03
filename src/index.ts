import { DurableObject } from "cloudflare:workers";

export interface Env {
  LOADER: any;
  VECTORIZE_HUMEM: any;
}

export class AppRunner extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Initialize the supervisor's transactional schema inside blockConcurrencyWhile
    this.ctx.blockConcurrencyWhile(async () => {
      await this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS system_config (
          key TEXT PRIMARY KEY,
          value TEXT
        );
        CREATE TABLE IF NOT EXISTS component_blueprints (
          component_id TEXT PRIMARY KEY,
          source_code TEXT,
          version INTEGER,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);

      // 9.5 Upgrade: Pre-seed cognitive blueprints for HuMem integration
      const seedBlueprints = [
        {
          id: 'summarize',
          code: `
            import { DurableObject } from "cloudflare:workers";
            export class App extends DurableObject {
              async fetch(request) {
                const payload = await request.json();
                console.log("Summarizing dense cluster:", payload);
                // Placeholder: Use env.AI to summarize the nodes and push back to HuMem
                return new Response(JSON.stringify({ status: "summarized", category: payload.category }));
              }
            }
            export default { fetch: () => new Response("Dynamic") };
          `
        },
        {
          id: 'conflict-resolution',
          code: `
            import { DurableObject } from "cloudflare:workers";
            export class App extends DurableObject {
              async fetch(request) {
                const payload = await request.json();
                console.log("Resolving anomalies:", payload);
                // Placeholder: Resolve conflicts in the graph by checking experiential weight
                return new Response(JSON.stringify({ status: "resolved", anomalies: payload.anomalies?.length || 0 }));
              }
            }
            export default { fetch: () => new Response("Dynamic") };
          `
        },
        {
          id: 'multimodal-ingestor',
          code: `
            import { DurableObject } from "cloudflare:workers";
            export class App extends DurableObject {
              async fetch(request) {
                const payload = await request.json();
                console.log("Embedding media:", payload.media_url);
                // Placeholder: Embed audio/video/images using env.AI and forward to Linea-1
                return new Response(JSON.stringify({ status: "embedded", vector: [0.1, 0.2, 0.3] }));
              }
            }
            export default { fetch: () => new Response("Dynamic") };
          `
        }
      ];

      for (const bp of seedBlueprints) {
        await this.ctx.storage.sql.exec(
          "INSERT OR IGNORE INTO component_blueprints (component_id, source_code, version) VALUES (?, ?, 1)",
          bp.id,
          bp.code
        );
      }
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathParts = url.pathname.split("/").filter(Boolean);

    // Endpoint to register and update dynamic agent blueprints
    if (request.method === "POST" && pathParts[0] === "blueprint") {
      const { componentId, code, version } = await request.json() as any;
      await this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO component_blueprints (component_id, source_code, version) VALUES (?, ?, ?)",
        componentId,
        code,
        version
      );
      return new Response(JSON.stringify({ success: true, componentId }), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // Dynamic routing to specific department facets (e.g., /route/accounting)
    if (pathParts[0] === "route" && pathParts[1]) {
      const targetComponent = pathParts[1];

      // Instantiate or retrieve the child facet with isolated SQLite storage
      const facet = this.ctx.facets.get(targetComponent, async () => {
        // Fetch the blueprint source code directly from the supervisor's SQLite DB
        const result = await this.ctx.storage.sql.exec(
          "SELECT source_code FROM component_blueprints WHERE component_id = ?",
          targetComponent
        );

        if (result.rows.length === 0) {
          throw new Error(`Blueprint for component ${targetComponent} not found`);
        }

        const agentCode = result.rows[0].source_code as string;
        const worker = await this.#loadDynamicWorker(targetComponent, agentCode);
        const agentClass = worker.getDurableObjectClass("App");

        return { class: agentClass };
      });

      // Forward request directly to the isolated dynamic worker facet
      return await facet.fetch(request);
    }

    return new Response("Invalid route specified inside AppRunner supervisor", { status: 400 });
  }

  async #loadDynamicWorker(componentId: string, code: string) {
    // Cache and retrieve the sandboxed worker instance to preserve warmup
    return this.env.LOADER.get(`worker-${componentId}`, async () => {
      return {
        compatibilityDate: "2026-04-01",
        mainModule: "worker.js",
        modules: { "worker.js": code },
        globalOutbound: null // Enforces strict zero-ambient security, blocking external outbound network calls
      };
    });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Route traffic deterministically to the proper AppRunner supervisor namespace
    const obj = ctx.exports.AppRunner.getByName("orca-mind-production");
    return await obj.fetch(request);
  }
};
