type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const RESULT_CODES = new Set(["job_not_found", "job_active", "job_not_trashed"]);

function answer(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

async function body(response: Response): Promise<unknown> {
  try { return await response.json(); } catch { return undefined; }
}

/** The code a single route's error answer carries, or the one its 404 or 409 stands for. */
function resultCode(status: number, payload: unknown, action: string): string | undefined {
  const code = typeof payload === "object" && payload !== null && "code" in payload ? String(payload.code) : undefined;
  return code ?? (status === 404 ? "job_not_found" : status === 409 ? (action === "trash" ? "job_active" : "job_not_trashed") : undefined);
}

/**
 * A fetch for tests whose fake api serves the single job routes. `POST /jobs/batch` and
 * `POST /jobs/trash/empty` are answered by sending each job's single route to that fake, as the api
 * answers each id by the rules of its single route (the api's own tests hold that). As the api does,
 * a job whose single route answers anything but success, 404 or 409 is that job's `internal_error`,
 * or one the empty failed to delete, and the others still go: what went before stays done. The
 * empty reads the fake's Trash once, asking its list route for the first `limit` jobs, as the api
 * reads its most recently trashed ids once; its `remaining` is the fake's trash summary, and a failed summary read fails
 * the request.
 * `refuse` may answer a batch or an empty itself, before anything changes, as a proxy or a failing api
 * would. Every other request goes to the fake as it is.
 */
export function withJobBatches(single: Fetch, refuse?: (href: string) => Response | undefined): Fetch {
  async function batch(root: string, request: { action: string; ids: string[] }): Promise<Response> {
    const results: unknown[] = [];
    for (const id of request.ids) {
      const path = `${root}/jobs/${encodeURIComponent(id)}` + (request.action === "delete" ? "?only_if_trashed=true" : `/${request.action}`);
      const response = await single(path, { method: request.action === "delete" ? "DELETE" : "POST" });
      const payload = await body(response);
      if (response.ok) {
        results.push(request.action === "delete" ? { id, status: "ok" } : { id, status: "ok", job: payload });
        continue;
      }
      const code = resultCode(response.status, payload, request.action);
      results.push({ id, status: code !== undefined && RESULT_CODES.has(code) ? code : "internal_error" });
    }
    return answer({ results });
  }

  async function emptyTrash(root: string, limit: number | undefined): Promise<Response> {
    // As the api does: one read of the most recently trashed ids, at most `limit` of them (500
    // without it), then each of them deleted, guarded as `only_if_trashed` is.
    const listing = await single(`${root}/jobs?limit=${limit ?? 500}&trashed=true`, { method: "GET" });
    if (!listing.ok) return answer(await body(listing), listing.status);
    const ids = ((await body(listing)) as { id: string }[]).map(job => job.id);
    const deleted: string[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      const response = await single(`${root}/jobs/${encodeURIComponent(id)}?only_if_trashed=true`, { method: "DELETE" });
      if (response.ok) deleted.push(id);
      else if (response.status !== 404 && response.status !== 409) failed.push(id);
    }
    const summary = await single(`${root}/jobs/trash/summary`, { method: "GET" });
    if (!summary.ok) return answer(await body(summary), summary.status);
    const remaining = ((await body(summary)) as { count: number }).count;
    return answer({ deleted: deleted.length, ids: deleted, failed, remaining });
  }

  return async (input, init) => {
    const href = String(input);
    if ((init?.method ?? "GET") === "POST") {
      const refused = /\/jobs\/(batch|trash\/empty)(\?|$)/.test(href) ? refuse?.(href) : undefined;
      if (refused) return refused;
      const batchMatch = href.match(/^(.*)\/jobs\/batch$/);
      if (batchMatch) return batch(batchMatch[1]!, JSON.parse(String(init?.body)));
      const emptyMatch = href.match(/^(.*)\/jobs\/trash\/empty(?:\?limit=(\d+))?$/);
      if (emptyMatch) return emptyTrash(emptyMatch[1]!, emptyMatch[2] === undefined ? undefined : Number(emptyMatch[2]));
    }
    return single(input, init);
  };
}
