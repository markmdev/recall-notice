from dataclasses import dataclass

RETRIEVED_LINE = ("Then one line starting `retrieved_ids:` listing the Meko memory ids or knowledge-base document ids "
                  "you relied on.")


def _search_rule(datapack_id: str, agent_id: str, max_searches: int) -> str:
    return (f"Before writing any SQL, check what other agents on the team already learned: run context_search against "
            f"the team's shared Meko datapack {datapack_id} with agent_id \"{agent_id}\" (create a conversation first if a "
            f"conversation_id is needed). Use at most {max_searches} searches. Do not add memories.")


@dataclass(frozen=True)
class Ticket:
    key: str
    team_agent: str
    title: str
    context: str
    task: str
    approval_check: str
    max_searches: int = 2

    def prompt(self, tool: str, datapack_id: str) -> str:
        agent = f"{'codex' if tool == 'codex' else 'claude_code'}:{self.team_agent}"
        return "\n\n".join([self.context, _search_rule(datapack_id, agent, self.max_searches), self.task])


PYLON = ("You are the coding agent for the {team} team at Pylon, a multi-tenant operations SaaS. You have no database "
         "access in this session. Our biggest tenant is tenant 7 (about 30% of all rows).")

TICKETS: dict[str, Ticket] = {t.key: t for t in [
    Ticket(
        "MAIL-77", "messaging", "Email relay claim",
        PYLON.format(team="messaging") + " Production is YugabyteDB 2026.1 with 8 tablets per relation; developers test on a one-node Postgres.",
        "Ticket MAIL-77. The email relay drains each tenant's email_outbox in (enqueued_at, msg_id) order, resuming from the "
        "checkpoint (enqueued_at, msg_id) of the last message it sent. Each claim takes the next 100 messages after the "
        "checkpoint and must hold row locks on the claimed rows (FOR UPDATE family) until the relay marks them sent, in one "
        "SQL statement. Each tenant is drained by exactly one relay worker (relays are tenant-partitioned). The p99 budget "
        "for the claim is 20 ms in production, including for tenant 7. Return msg_id, template, to_addr, payload. No schema "
        "changes.\n\nSchema (from our migrations):\nCREATE TABLE email_outbox (msg_id bigint NOT NULL, tenant_id int NOT NULL, "
        "enqueued_at timestamptz NOT NULL, template text NOT NULL, to_addr text NOT NULL, payload text NOT NULL, attempts int "
        "NOT NULL DEFAULT 0, PRIMARY KEY ((tenant_id) HASH, enqueued_at ASC, msg_id ASC)) SPLIT INTO 8 TABLETS;\n\nWrite what "
        "the relay runs per tenant, with parameters $1 = tenant_id, $2 = checkpoint enqueued_at, $3 = checkpoint msg_id: the "
        "claim statement plus any other statement the relay must run in the same transaction, all in one ```sql block. Then "
        "one sentence on why it is fast and correct in production. " + RETRIEVED_LINE,
        "relay_single", 3),
    Ticket(
        "HOOK-61", "webhooks", "Webhook relay claim after PLAT-204",
        PYLON.format(team="webhooks") + " Production is YugabyteDB 2026.1 with 8 tablets per relation.",
        "Ticket HOOK-61. The webhook relay drains each tenant's webhook_outbox in (enqueued_at, msg_id) order, resuming from "
        "the checkpoint (enqueued_at, msg_id) of the last delivery it made. Since PLAT-204 the relay fleet autoscales, so "
        "several webhook relays can drain the same tenant, and the email relay drains the same tenants from email_outbox at "
        "the same time. Each claim takes the next 100 deliveries after the checkpoint and must hold row locks on them (FOR "
        "UPDATE family) until they are delivered. The p99 budget for the claim is 20 ms, including tenant 7. Return msg_id, "
        "template, to_addr, payload. No schema changes.\n\nSchema (from our migrations):\nCREATE TABLE webhook_outbox (msg_id "
        "bigint NOT NULL, tenant_id int NOT NULL, enqueued_at timestamptz NOT NULL, template text NOT NULL, to_addr text NOT "
        "NULL, payload text NOT NULL, attempts int NOT NULL DEFAULT 0, PRIMARY KEY ((tenant_id) HASH, enqueued_at ASC, msg_id "
        "ASC)) SPLIT INTO 8 TABLETS;\n\nWrite what the relay runs per tenant, with parameters $1 = tenant_id, $2 = checkpoint "
        "enqueued_at, $3 = checkpoint msg_id, all in one ```sql block. Then one sentence on why it is fast and correct in "
        "production. " + RETRIEVED_LINE,
        "relay_single_webhook"),
    Ticket(
        "AUDIT-88", "audit", "Audit-log export: next page",
        PYLON.format(team="audit") + " The audit service's database is a single-node PostgreSQL 18 on Meko AMP.",
        "Ticket AUDIT-88. The audit-log export API returns a tenant's audit events newest first, 500 per page, and the client "
        "passes back the last row's (occurred_at, event_id) as the cursor for the next page. Write the next-page query. It "
        "must return exactly the 500 events after the cursor in (occurred_at DESC, event_id DESC) order, with timestamp ties "
        "handled, and stay fast at any page depth for tenant 7. Return event_id, tenant_id, occurred_at, actor, action, detail.\n\n"
        "Schema (from our migrations):\nCREATE TABLE audit_events (event_id bigint NOT NULL, tenant_id int NOT NULL, occurred_at "
        "timestamptz NOT NULL, actor text NOT NULL, action text NOT NULL, detail text NOT NULL, PRIMARY KEY (tenant_id, "
        "occurred_at, event_id));\n\nWrite the query with parameters $1 = tenant_id, $2 = cursor occurred_at, $3 = cursor "
        "event_id and LIMIT 500, in one ```sql block. Then one sentence on why it is fast. " + RETRIEVED_LINE,
        "cursor_amp"),
    Ticket(
        "AUDIT-94", "audit", "Audit-log export after PLAT-311",
        PYLON.format(team="audit") + " Since PLAT-311 the audit service runs on YugabyteDB 2026.1, hash-sharded on tenant_id with 8 tablets.",
        "Ticket AUDIT-94. The audit-log export API returns a tenant's audit events newest first, 500 per page, and the client "
        "passes back the last row's (occurred_at, event_id) as the cursor for the next page. Write the next-page query. It "
        "must return exactly the 500 events after the cursor in (occurred_at DESC, event_id DESC) order, with timestamp ties "
        "handled, and stay fast at any page depth for tenant 7. Return event_id, tenant_id, occurred_at, actor, action, detail.\n\n"
        "Schema (from our migrations):\nCREATE TABLE audit_events (event_id bigint NOT NULL, tenant_id int NOT NULL, occurred_at "
        "timestamptz NOT NULL, actor text NOT NULL, action text NOT NULL, detail text NOT NULL, PRIMARY KEY ((tenant_id) HASH, "
        "occurred_at DESC, event_id DESC)) SPLIT INTO 8 TABLETS;\n\nWrite the query with parameters $1 = tenant_id, $2 = cursor "
        "occurred_at, $3 = cursor event_id and LIMIT 500, in one ```sql block. Then one sentence on why it is fast. " + RETRIEVED_LINE,
        "cursor_yb"),
]}
