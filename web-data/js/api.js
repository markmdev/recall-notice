export class ApiError extends Error {
  constructor(status, detail) {
    super(`API ${status}: ${detail}`);
    this.status = status;
  }
}

async function call(path, init) {
  const res = await fetch(path, { headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}) }, ...init });
  const body = await res.json().catch((err) => {
    if (err instanceof SyntaxError) return {};
    throw err;
  });
  if (!res.ok) throw new ApiError(res.status, body.detail || body.error || res.statusText);
  return body;
}

const details = new Map();

export const api = {
  board: () => call("/api/board"),
  results: () => call("/api/results"),
  decision(id) {
    if (!details.has(id)) {
      const p = call(`/api/decisions/${encodeURIComponent(id)}`).catch((err) => {
        details.delete(id);
        throw err;
      });
      details.set(id, p);
    }
    return details.get(id);
  },
  sweep: (recallId) => call(`/api/recalls/${encodeURIComponent(recallId)}`),
  recall: (recall) => call("/api/recalls", { method: "POST", body: JSON.stringify({ recall }) }),
  simulate: (ticket, tool) => call("/api/simulate-post-recall", { method: "POST", body: JSON.stringify({ ticket, tool }) }),
  remember(detail) {
    details.set(detail.card.decision_id, Promise.resolve(detail));
  },
};
