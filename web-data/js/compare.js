import { esc, num, parseTime, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { comparisonOf, guardedClaim, hashChain, ledgerOf, lessonSeen, outcomeSplit, recallHeld, recallNo, recallsAround, relayCollision, scanDepth } from "./model.js";
import { collisionSVG, ledgerSVG, scanSVG, versionTrackSVG } from "./viz.js";
import { ICON, ledgerLabel, ledgerLegend, reasonText } from "./board.js";
import { badPatterns, markSql, outcomeMark } from "./drawer.js";

function measure(v) {
  const c = relayCollision(v);
  if (c) return { svg: collisionSVG(c), big: c.dup ? `${num(c.dup)}<small>of ${num(c.sent)} sends duplicated</small>` : `0<small>duplicates of ${num(c.sent)} sends</small>` };
  const s = scanDepth(v);
  if (s) return { svg: scanSVG(s), big: `${num(s.candidate.rows)}<small>rows read for a ${num(s.page)}-row page, ${plural(s.candidate.requests, "request")}</small>` };
  return { svg: "", big: "" };
}

const stamp = (v) => (v ? `<small class="stamp">YugabyteDB · ${utc(v.ran_at, { seconds: true })} · verification #${v.verification_id}</small>` : "");

function versionsOf(ctx) {
  const { chain } = ctx;
  const hashes = hashChain(chain);
  return hashes.map((h, i) => ({ version: chain[0].version - 1 + i, hash: shortHash(h), recall: i ? `${recallNo(chain[i - 1].recall_id)} · ${utcClock(chain[i - 1].recalled_at)}` : "", current: i === hashes.length - 1 }));
}

function readOf(read, L) {
  if (read.memory) return { did: `Read <b>${esc(L)}${read.version == null ? "" : ` v${read.version}`}</b> <code>${shortHash(read.hash)}</code> at rank ${read.memory.rank}`, gap: "" };
  if (read.kb) return { did: `Retrieved <b>${esc(L)}</b> as knowledge chunk <code>${shortHash(read.kb.item_id)}</code> at rank ${read.kb.rank}, rerank ${score3(read.kb.score)}`, gap: " Its lineage has no memory row, so the memory version and rank are not recorded." };
  return { did: `Matched <b>${esc(L)}</b>`, gap: " Its lineage has no memory row or knowledge chunk for the lesson." };
}

function lessonPanel(ctx, failRead, fixRead) {
  const { chain, lesson, recall } = ctx;
  const read = chain.find((r) => r.version === fixRead.version) || null;
  const failedOn = (version) => (version === failRead.version ? " · read by the failed decision" : "");
  const sparedRead = [fixRead.memory ? `rank ${fixRead.memory.rank}, score ${score3(fixRead.memory.score)}` : "no memory row", fixRead.kb ? `knowledge chunk <code>${shortHash(fixRead.kb.item_id)}</code> rerank ${score3(fixRead.kb.score)}` : ""].filter(Boolean).join("; ");
  const steps = chain
    .map((r) => {
      const mine = r === read;
      return `<li class="${mine ? "mine" : ""}"><span class="lv">v${r.version}</span><p><b>${esc(reasonText(r))}.</b> ${esc(r.premise_change.replace(/\s*->\s*/g, " → "))}.<small>${recallNo(r.recall_id)} · ${utc(r.recalled_at)} · hash <code>${shortHash(r.memory_hash_after)}</code>${failedOn(r.version)}${mine ? " · read by the spared agent" : ""}${r.memory_hash_after === lesson.memory_hash ? " · current" : ""}</small></p></li>`;
    })
    .join("");
  const head = read || recall;
  return `<li class="cp lesson">
    <div class="cph red"><span class="step">2 · The lesson, recalled</span><span class="state">Recall ${recallNo(head.recall_id)}</span><span class="who">${utc(head.recalled_at)} · by ${esc(head.recalled_by || "the maintainer")}</span></div>
    <div class="cpb">
      <p class="lead">Meko memory <code>${shortHash(lesson.meko_memory_id)}</code>: one id, corrected in place. Each agent’s read is pinned by the hash it saw.</p>
      ${versionTrackSVG(versionsOf(ctx), { failed: failRead.version, fixed: fixRead.version })}
      <ol class="lsteps">
        <li><span class="lv">v${chain[0].version - 1}</span><p><s>${esc(lesson.premise)}</s><small>hash <code>${shortHash(chain[0].memory_hash_before)}</code>${failedOn(chain[0].version - 1)}</small></p></li>
        ${steps}
      </ol>
      <p class="fine">Spared agent’s read: ${sparedRead}. As recorded: each version’s hash and the recall’s reason and premise change. The ledger stores what agents retrieved, not the lesson’s full text.</p>
    </div>
  </li>`;
}

function outcomeList(ctx, cmp) {
  const split = outcomeSplit(cmp.rows);
  const of = (outcome) => cmp.rows.filter((r) => r.outcome === outcome);
  const rejectedIn = (rows) => rows.filter((r) => r.new_verdict === "reject").length;
  const stayed = (n) => (n ? ` ${num(n)} stayed rejected at submission.` : "");
  const held = of("fail").filter(recallHeld);
  const late = held.filter((r) => r.card.after_recall).length;
  const first = held.length - late;
  const untested = of("not_applicable");
  const submit = untested.filter((r) => r.new_verdict === "hold").length;
  const refused = rejectedIn(untested);
  const kept = untested.length - submit - refused;
  const whole = (n, all, rest) => (n === untested.length ? all : rest);
  const untestedWhy = [
    submit ? whole(submit, "Already held at submission", `${num(submit)} held at submission`) : "",
    refused ? whole(refused, "Rejected at submission", `${num(refused)} rejected at submission`) : "",
    kept ? whole(kept, "Ended approved because the SQL does not depend on the recalled premise", "the rest ended approved because their SQL does not depend on the recalled premise") : "",
  ].filter(Boolean).join("; ");
  const rows = [
    split.fail ? `<li>${outcomeMark("fail")}<b>${num(split.fail)}</b><span>The SQL was rerun and failed.${held.length ? ` Held${late ? `: ${num(first)} first ${first === 1 ? "hold" : "holds"}, ${num(late)} decided after a recall that read the corrected lesson and still wrote the old claim` : ""}.` : ""}${stayed(rejectedIn(of("fail")))}</span></li>` : "",
    split.pass ? `<li>${outcomeMark("pass")}<b>${num(split.pass)}</b><span>The SQL was rerun and passed.${rejectedIn(of("pass")) === split.pass ? "" : " Ended approved."}${stayed(rejectedIn(of("pass")))}</span></li>` : "",
    split.na ? `<li>${outcomeMark("not_applicable")}<b>${num(split.na)}</b><span>Nothing was rerun, so this is not a pass. ${untestedWhy}.</span></li>` : "",
  ];
  return `<ul class="outs">${rows.join("")}</ul>`;
}

export function compareHTML(ctx, ref) {
  const cmp = comparisonOf(ctx, ref);
  if (!cmp) return "";
  const { failing, spared, ticket } = cmp;
  const L = ctx.recall.lesson_key;
  const failRead = lessonSeen(failing.detail, ctx);
  const fixRead = lessonSeen(spared.detail, ctx);
  const fm = measure(failing.verification);
  const sm = measure(spared.verification);
  const guarded = guardedClaim(spared.detail.candidate_sql);
  const elsewhere = spared.card.ticket !== ticket ? ` on ${esc(spared.card.ticket)}` : "";
  const after = recallsAround(ctx.chain, spared.card.decided_at).before;
  const decidedAfter = recallsAround(ctx.chain, failing.card.decided_at).before;
  const slipAfter = failRead.corrected ? decidedAfter : null;
  const heldBy = ctx.chain.find((r) => r.recall_id === failing.receipt?.recall_id) || ctx.recall;
  const groups = ledgerOf(ctx, cmp.rows);
  const names = cmp.tickets.map(esc).join(" and ");
  const failTool = toolName(failing.card.tool);
  const fixTool = toolName(spared.card.tool);
  const source = `${ctx.live ? "live ledger" : "recorded run"} ${utcDay(ctx.recall.recalled_at)} ${parseTime(ctx.recall.recalled_at).getUTCFullYear()}`;
  const which = cmp.exact ? "This hold, start to finish" : cmp.peers > 1 ? `Example hold: the earliest of ${num(cmp.peers)} on ${esc(ticket)}` : "One hold, start to finish";
  const failSaw = readOf(failRead, L);
  const fixSaw = readOf(fixRead, L);
  const fixDid = !fixRead.corrected ? `retrieved ${esc(L)}` : fixRead.version === failRead.version ? `read the same corrected v${fixRead.version}` : `read the corrected v${fixRead.version}`;
  const passes = "and the YugabyteDB rerun that fails the first passes the second.";
  const lede = slipAfter
    ? `${failTool} read the corrected ${esc(L)} v${failRead.version} after recall ${recallNo(slipAfter.recall_id)}, still submitted the old claim on ${esc(ticket)} and was approved. ${recallNo(heldBy.recall_id)} reran it and held it. ${fixTool} ${fixDid}${elsewhere}, ${passes}`
    : decidedAfter
      ? `${failTool} retrieved ${esc(L)} after recall ${recallNo(decidedAfter.recall_id)}, submitted the old claim on ${esc(ticket)} and was approved. ${recallNo(heldBy.recall_id)} reran it and held it. ${fixTool} ${fixDid}${elsewhere}, ${passes}`
      : `${failTool} built ${esc(ticket)} on ${esc(L)}${failRead.version == null ? "" : ` v${failRead.version}`} and was approved. The lesson was recalled. A later ${fixTool} run ${fixDid}${elsewhere}, ${passes}`;
  const failLead = slipAfter
    ? `Read the <b>corrected ${esc(L)} v${failRead.version}</b> <code>${shortHash(failRead.hash)}</code> at rank ${failRead.memory.rank} in Meko after ${recallNo(slipAfter.recall_id)}, was approved anyway, and was held when ${recallNo(heldBy.recall_id)} reran it.`
    : `${failSaw.did} in Meko${decidedAfter ? ` after ${recallNo(decidedAfter.recall_id)}` : ""}, was approved, and was held when ${decidedAfter ? recallNo(heldBy.recall_id) : "the recall"} reran it.${failSaw.gap}`;
  const headline = slipAfter ? "Same corrected lesson, different outcomes." : decidedAfter ? "the same lesson, different outcomes." : "the same lesson, before and after its recall.";
  return `<div class="chead"><button class="close" data-close aria-label="Close comparison"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg></button>
      <p class="ck">${which} · ${source}</p>
      <h2>${esc(ticket)}: <span>${headline}</span></h2>
      <p class="clede">${lede}</p>
      <button class="btn share" data-copy="link" aria-label="Copy link to this comparison">${ICON.link}<span>Copy link</span></button>
    </div>
    <div class="cscroll">
      <ol class="cmp">
        <li class="cp fail">
          <div class="cph hold"><span class="step">1 · ${cmp.exact ? "This failing decision" : "The failing decision"}</span><span class="state">Hold</span><span class="who"><b>${failTool}</b> · ${utc(failing.card.decided_at, { seconds: true })}</span></div>
          <div class="cpb">
            <p class="lead">${failLead}</p>
            <pre>${markSql(failing.detail.candidate_sql, { bad: badPatterns(failing.detail.candidate_sql) })}</pre>
            <div class="meas y">${outcomeMark(failing.receipt?.outcome)}<span class="big">${fm.big}</span><span class="viz">${fm.svg}</span>${stamp(failing.verification)}</div>
            <button class="btn" data-card="${esc(failing.card.decision_id)}">Full receipt${ICON.arrow}</button>
          </div>
        </li>
        ${lessonPanel(ctx, failRead, fixRead)}
        <li class="cp fix">
          <div class="cph ok"><span class="step">3 · The spared agent’s tested fix</span><span class="state">Approved</span><span class="who"><b>${fixTool}</b>${elsewhere} · ${utc(spared.card.decided_at, { seconds: true })}${after ? ` · after ${recallNo(after.recall_id)}` : ""}</span></div>
          <div class="cpb">
            <p class="lead">${fixSaw.did}, and submitted SQL that the same rerun passes.${fixSaw.gap}</p>
            <pre>${markSql(spared.detail.candidate_sql, { baseline: failing.detail.candidate_sql })}</pre>
            <div class="meas g">${outcomeMark(spared.receipt?.outcome)}<span class="big">${sm.big}</span><span class="viz">${sm.svg}</span>${stamp(spared.verification)}</div>
            <div class="fixrow">${guarded ? `<button class="btn go" data-copy="fix">${ICON.check}Copy guarded transaction</button>` : `<button class="btn go" data-copy="fix">${ICON.check}Copy tested candidate SQL</button>`}<button class="btn" data-card="${esc(spared.card.decision_id)}">Full receipt${ICON.arrow}</button></div>
            ${guarded ? `<p class="fine">0 of ${num(relayCollision(spared.verification).sent)} is the lab’s recorded run, verification #${spared.verification.verification_id}: its relays took lease ${esc(relayCollision(spared.verification).lease)} first and rolled back when it was busy. The copy writes that loop out: the lease as its own statement, <code>ROLLBACK</code> on false, and only then the checkpoint read, this claim and the advance.</p>` : ""}
          </div>
        </li>
      </ol>
      <section class="cled">
        <h3>Every ${names} decision in the ${recallNo(ctx.recall.recall_id)} sweep</h3>
        ${ledgerSVG(groups, { fixId: spared.card.decision_id, label: `${ledgerLabel(ctx, groups)} = ${plural(cmp.rows.length, "decision")} on ${names}` })}
        <p class="sum">${ledgerLegend(ctx, groups)} = <b>${num(cmp.rows.length)}</b> decisions.</p>
        ${outcomeList(ctx, cmp)}
      </section>
      <p class="srcs">${ctx.live ? "Read from the live AMP ledger" : "Replayed from the recorded AMP ledger"}: decisions <code>${esc(failing.card.decision_id)}</code> and <code>${esc(spared.card.decision_id)}</code>, their lineage in <code>recall.lineage</code>, receipts in <code>recall.reruns</code> and measurements in <code>recall.verifications</code>.${ctx.live ? "" : " Nothing on this page runs live."}</p>
    </div>`;
}
