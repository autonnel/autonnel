import ssrHandler from "@astrojs/cloudflare/entrypoints/server";
import "virtual:autonnel/runtime-plugins";
import { setRuntimeEnv } from "./lib/runtime/env";
import { runWithRequestDb, disposeRequestDb } from "./lib/db";
import { runScheduled } from "./composition/scheduled-tick";

// autonnel-saas dynamic-imports this entry for runScheduled.
export { runScheduled };

let isolateWarm = false;

function withWorkerTiming(response: Response, startedAt: number, cold: boolean): Response {
  const entry = `worker;dur=${(performance.now() - startedAt).toFixed(1)}${cold ? ';desc="cold"' : ''}`;
  try {
    response.headers.append('Server-Timing', entry);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.append('Server-Timing', entry);
    return copy;
  }
}

export default {
  async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext): Promise<Response> {
    const startedAt = performance.now();
    const cold = !isolateWarm;
    isolateWarm = true;
    setRuntimeEnv(env);
    return runWithRequestDb(async () => {
      try {
        return withWorkerTiming(await ssrHandler.fetch(request as never, env as never, ctx), startedAt, cold);
      } finally {
        ctx.waitUntil(disposeRequestDb());
      }
    });
  },
  async scheduled(event: { cron?: string } | undefined, env: Record<string, unknown>): Promise<void> {
    setRuntimeEnv(env);
    await runWithRequestDb(async () => {
      try {
        await runScheduled(env, event?.cron);
      } finally {
        await disposeRequestDb();
      }
    });
  },
};
