import json
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

from .lessons import CATALOG, SQL_INPUT, UsageTest
from .models import (Board, Card, DecisionDetail, LessonOut, LessonRead, LineageRow, PrecisionRow, RecallOut, RerunReceipt,
                     Results, SelfLearningCheck, Snapshot, SweepSummary, Verification)
from .selflearning import summarize_status


class ExportedLesson(LessonOut):
    usage: UsageTest
    verifier: str | None


class ExportedResults(Results):
    sql_input: str
    lessons: list[ExportedLesson]


def export_rules(snap: dict) -> dict:
    snap["results"]["sql_input"] = SQL_INPUT
    for lesson in snap["results"]["lessons"]:
        spec = CATALOG[lesson["lesson_key"]]
        lesson.update(usage=asdict(spec.usage), verifier=spec.verifier)
    return snap


def _iso(v) -> str | None:
    if v is None:
        return None
    return v.isoformat() if hasattr(v, "isoformat") else str(v)


def _ratio(a: int, b: int) -> float | None:
    return round(a / b, 4) if b else None


def _verification(r: dict) -> Verification:
    return Verification(verification_id=r["verification_id"], recall_id=r["recall_id"], decision_id=r["decision_id"],
                        verifier=r["verifier"], scenario=r["scenario"], engine=r["engine"], engine_version=r["engine_version"],
                        params=r["params"], metrics=r["metrics"], outcome=r["outcome"], ran_at=_iso(r["ran_at"]))


def _receipts(store) -> dict[str, list[RerunReceipt]]:
    out: dict[str, list[RerunReceipt]] = {}
    for r in store.rows("""SELECT r.*, rc.lesson_key FROM reruns r JOIN recalls rc USING (recall_id)
                           ORDER BY r.decision_id, r.recall_id"""):
        ev = r["evidence"] or {}
        usage = ev.get("usage") or {}
        out.setdefault(r["decision_id"], []).append(RerunReceipt(
            recall_id=r["recall_id"], lesson_key=r["lesson_key"], relied=r["used_lesson"],
            usage_reason=usage.get("reason") or ("relied on the recalled premise" if r["used_lesson"] else "did not rely on it"),
            outcome=ev.get("outcome", "not_applicable"), summary=ev.get("summary") or "usage test only (Day-3 record)",
            old_verdict=r["old_verdict"], new_verdict=r["new_verdict"], read_corrected=r["read_corrected"],
            verification_id=r["verification_id"], rerun_at=_iso(r["rerun_at"])))
    return out


def _lessons_read(store, corrected: dict[str, set]) -> dict[str, list[LessonRead]]:
    out: dict[str, list[LessonRead]] = {}
    for r in store.rows("""SELECT decision_id, lesson_key, min(rank) AS best_rank,
                                  (array_agg(memory_hash ORDER BY rank) FILTER (WHERE lesson_from = 'metadata'))[1] AS memory_hash,
                                  bool_or(lesson_from = 'metadata') AS md, bool_or(item_kind = 'kb_chunk') AS kb,
                                  bool_or(item_kind = 'memory' AND lesson_from = 'text') AS txt
                           FROM lineage WHERE lesson_key IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 3"""):
        via = "metadata" if r["md"] else "kb" if r["kb"] else "text" if r["txt"] else "conversation"
        out.setdefault(r["decision_id"], []).append(LessonRead(
            lesson_key=r["lesson_key"], best_rank=r["best_rank"], memory_hash=r["memory_hash"],
            read_corrected=r["memory_hash"] in corrected.get(r["lesson_key"], set()), via=via))
    return out


def build(store, mode: str = "recorded", datapack_id: str | None = None) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    recalls_rows = store.rows("SELECT * FROM recalls ORDER BY recall_id")
    corrected: dict[str, set] = {}
    first_recall: dict[str, object] = {}
    for rc in recalls_rows:
        corrected.setdefault(rc["lesson_key"], set()).add(rc["corrected_memory_hash"])
        first_recall.setdefault(rc["lesson_key"], rc["recalled_at"])
    receipts = _receipts(store)
    reads = _lessons_read(store, corrected)

    cards, details = [], {}
    decisions = store.rows("SELECT * FROM decisions ORDER BY decided_at NULLS FIRST, decision_id")
    lineage_rows = {}
    for r in store.rows("SELECT * FROM lineage ORDER BY decision_id, search_seq, item_kind, rank"):
        lineage_rows.setdefault(r["decision_id"], []).append(r)
    ver_rows = {}
    for r in store.rows("SELECT * FROM verifications WHERE decision_id IS NOT NULL ORDER BY verification_id"):
        ver_rows.setdefault(r["decision_id"], []).append(_verification(r))
    for d in decisions:
        rec = receipts.get(d["decision_id"], [])
        latest_by_lesson = {}
        for x in rec:
            latest_by_lesson[x.lesson_key] = x
        flipping = [x for x in latest_by_lesson.values() if x.new_verdict == "hold" and x.old_verdict == "approve"]
        headline_src = flipping[-1] if flipping else (rec[-1] if rec else None)
        after = any(d["decided_at"] is not None and d["decided_at"] > first_recall[k]
                    for k in latest_by_lesson if k in first_recall)
        card = Card(decision_id=d["decision_id"], ticket=d["ticket"], tool=d["tool"], agent_id=d["agent_id"], model=d["model"],
                    decided_at=_iso(d["decided_at"]), source=d["source"], original_verdict=d["original_verdict"],
                    verdict=d["verdict"], flipped_by_recall_id=flipping[-1].recall_id if flipping else None,
                    after_recall=after, lessons_read=reads.get(d["decision_id"], []),
                    headline=headline_src.summary if headline_src else None,
                    retrieved_ids_reported=list(d["retrieved_ids_reported"] or []), pr_url=d["pr_url"])
        cards.append(card)
        details[d["decision_id"]] = DecisionDetail(
            mode=mode, card=card, candidate_sql=d["candidate_sql"], answer_excerpt=d["answer_excerpt"],
            search_count=d["search_count"], meko_conversation_id=d["meko_conversation_id"],
            runner_session_id=d["runner_session_id"],
            lineage=[LineageRow(search_seq=r["search_seq"], query=r["query"], match_quality=r["match_quality"],
                                item_kind=r["item_kind"], item_id=r["item_id"], lesson_key=r["lesson_key"],
                                lesson_from=r["lesson_from"], rank=r["rank"], score=r["score"], memory_hash=r["memory_hash"],
                                used=r["used"]) for r in lineage_rows.get(d["decision_id"], [])],
            reruns=rec, verifications=ver_rows.get(d["decision_id"], []))
    counts = {v: sum(1 for c in cards if c.verdict == v) for v in ("approve", "hold", "reject")}
    counts["flipped"] = sum(1 for c in cards if c.flipped_by_recall_id is not None)
    counts["flipped_after_recall"] = sum(1 for c in cards if c.flipped_by_recall_id is not None and c.after_recall)

    recalls, precision = [], []
    for rc in recalls_rows:
        rr = store.rows("SELECT r.*, v.outcome AS v_outcome FROM reruns r LEFT JOIN verifications v USING (verification_id) "
                        "WHERE r.recall_id = %s", (rc["recall_id"],))
        outcome = [(x["evidence"] or {}).get("outcome", x["v_outcome"]) for x in rr]
        sweep = SweepSummary(verified_on_database=any(x["verification_id"] is not None for x in rr), retrieved=len(rr), relied=sum(1 for x in rr if x["used_lesson"]),
                             verifier_fail=sum(1 for o in outcome if o == "fail"),
                             held=sum(1 for x in rr if x["new_verdict"] == "hold" and x["old_verdict"] == "approve"),
                             kept=sum(1 for x in rr if x["new_verdict"] == x["old_verdict"]),
                             not_applicable=sum(1 for o in outcome if o == "not_applicable"))
        recalls.append(RecallOut(
            recall_id=rc["recall_id"], lesson_key=rc["lesson_key"], version=rc["version"], reason=rc["reason"],
            premise_change=rc["premise_change"], recalled_at=_iso(rc["recalled_at"]), recalled_by=rc["recalled_by"],
            memory_hash_before=rc["memory_hash_before"], memory_hash_after=rc["corrected_memory_hash"],
            kb_document_id=str(rc["kb_document_id"]) if rc["kb_document_id"] else None, kb_chunks=rc["kb_chunks"],
            superseded_kb_document_id=str(rc["superseded_kb_document_id"]) if rc["superseded_kb_document_id"] else None,
            trace_message_id=rc["trace_message_id"], steps=rc["steps"] or [], sweep=sweep))
        verified = [x for x in rr if x["verification_id"] is not None]
        if verified:
            fails = {x["decision_id"] for x in verified if (x["evidence"] or {}).get("outcome") == "fail"}
            flagged = {x["decision_id"] for x in verified if x["used_lesson"]}
            precision.append(PrecisionRow(
                lesson_key=rc["lesson_key"], recall_id=rc["recall_id"], decisions_retrieved=len(verified),
                flagged_by_retrieval=len(verified), flagged_by_usage_test=len(flagged), verifier_fail=len(fails),
                true_flags=len(flagged & fails), retrieval_precision=_ratio(len(fails), len(verified)),
                usage_precision=_ratio(len(flagged & fails), len(flagged)), usage_recall=_ratio(len(flagged & fails), len(fails))))

    lessons = [LessonOut(
        lesson_key=l["lesson_key"], title=l["title"], team=l["team"], version=l["version"], status=l["status"],
        provenance=l["provenance"], premise=l["premise"], author_agent=l["author_agent"], approved_by=l["approved_by"],
        meko_memory_id=str(l["meko_memory_id"]), memory_hash=l["memory_hash"],
        kb_document_id=str(l["kb_document_id"]) if l["kb_document_id"] else None, kb_chunks=l["kb_chunks"],
        artifact_sha256=l["artifact_sha256"], trace_conversation_id=l["trace_conversation_id"],
        decisions_retrieving=store.rows("SELECT count(DISTINCT decision_id) AS n FROM lineage WHERE lesson_key = %s",
                                        (l["lesson_key"],))[0]["n"]) for l in store.lessons()]
    sl = [SelfLearningCheck(check_id=r["check_id"], recall_id=r["recall_id"], phase=r["phase"], tool=r["tool"], log_id=r["log_id"],
                            query=r["query"], band_before=r["band_before"], band_after=r["band_after"],
                            score_before=r["score_before"], score_after=r["score_after"], outcome=r["outcome"],
                            checked_at=_iso(r["checked_at"]),
                            summary=summarize_status(r["raw"]) if r["tool"] == "selflearning_status" else
                            {"top_results": [{k: t.get(k) for k in ("kind", "id", "score", "title")}
                                             for t in (r["raw"].get("top_results") or [])[:3]]})
          for r in store.rows("SELECT * FROM selflearning_checks ORDER BY check_id")]
    evidence = [_verification(r) for r in store.rows("SELECT * FROM verifications WHERE decision_id IS NULL ORDER BY verification_id")]
    usage = {r["budget"]: int(r["searches_used"]) for r in store.rows("SELECT * FROM search_budget")}
    calls = store.rows("SELECT tool, count(*) AS n FROM meko_calls GROUP BY tool ORDER BY tool")
    ledger = {t: store.rows(f"SELECT count(*) AS n FROM {t}")[0]["n"] for t in
              ("lessons", "approvals", "decisions", "lineage", "recalls", "reruns", "verifications", "selflearning_checks", "meko_calls")}
    results = Results(mode=mode, as_of=now, precision=precision, recalls=recalls, lessons=lessons, selflearning=sl,
                      lesson_evidence=evidence, meko_usage={"context_searches_by_budget": usage,
                                                            "engine_calls_by_tool": {c["tool"]: c["n"] for c in calls}},
                      ledger_counts=ledger)
    yb = next((v.engine_version for v in evidence if v.engine == "yugabytedb"), None)
    snap = Snapshot(schema_version=1, exported_at=now,
                    source={"ledger": "Meko AMP Postgres (schema recall)", "datapack_id": datapack_id,
                            "verifier_engine": yb, "note": "Recorded from the AMP ledger; every number is a stored row."},
                    board=Board(mode=mode, as_of=now, cards=cards, counts=counts), results=results, decisions=details)
    return export_rules(snap.model_dump(mode="json"))


def write(snap: dict, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(snap, indent=1, sort_keys=False) + "\n")


def load(path: Path) -> dict:
    snap = json.loads(path.read_text())
    Snapshot.model_validate(snap)
    return export_rules(snap)
