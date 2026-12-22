import { esc } from "./fmt.js";

const bar = (width) => `<i style="width:${width}%"></i>`;
const SKELETON = [[22, 46, 14], [18, 58, 10], [26, 40, 16], [20, 52, 12]].map((row) => `<div class="pstate-row">${row.map(bar).join("")}</div>`).join("");

const VIEWS = {
  "not-found": () => `<section class="pstate" data-state="not-found">
    <p class="pstate-code">404</p>
    <h1>Page not found</h1>
    <p class="pstate-text">There’s no page at this address.</p>
    <a class="btn pstate-go" href="/">Back to Recall Notice</a>
  </section>`,
  loading: (message) => `<section class="pstate" data-state="loading" role="status" aria-busy="true">
    <p class="pstate-text">${esc(message || "Loading…")}</p>
    <div class="pstate-skel" aria-hidden="true">${SKELETON}</div>
  </section>`,
  error: (message) => `<section class="pstate" data-state="error" role="alert">
    <h1>Couldn’t load this page</h1>
    <p class="pstate-text">The data behind it didn’t arrive. Nothing was changed; try again in a moment.</p>
    ${message ? `<p class="pstate-detail"><code>${esc(message)}</code></p>` : ""}
    <button class="btn pstate-go" type="button" data-retry>Try again</button>
  </section>`,
};

export function renderState({ state, message = "" }) {
  const view = VIEWS[state];
  if (!view) throw new Error(`unknown page state: ${state}`);
  return view(message);
}

export function bindState(root, { retry = () => location.reload() } = {}) {
  root.querySelector("[data-retry]")?.addEventListener("click", () => retry());
}
