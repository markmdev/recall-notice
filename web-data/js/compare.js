import { esc, num, parseTime, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { comparisonOf, guardedClaim, hashChain, ledgerOf, lessonSeen, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth } from "./model.js";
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

function lessonPanel(ctx, failRead, fixRead) {
  const { chain, lesson, recall } = ctx;
  const read = chain.find((r) => r.version === fixRead.version) || null;
  const failedOn = (version) => (version === failRead.version ? " · read by the failed decision" : "");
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
      <p class="fine">Spared agent’s read: rank ${fixRead.memory.rank}, score ${score3(fixRead.memory.score)}${fixRead.kb ? `; knowledge chunk <code>${shortHash(fixRead.kb.item_id)}</code> rerank ${score3(fixRead.kb.score)}` : ""}. As recorded: each version’s hash and the recall’s reason and premise change. The ledger stores what agents retrieved, not the lesson’s full text.</p>
    </div>
  </li>`;
}

function outcomeList(ctx, cmp) {
  const split = outcomeSplit(cmp.rows);
  const late = cmp.rows.filter((r) => r.outcome === "fail" && r.card.after_recall).length;
  const submit = cmp.rows.filter((r) => r.outcome === "not_applicable" && r.new_verdict !== "approve").length;
  const rows = [
    split.fail ? `<li>${outcomeMark("fail")}<b>${num(split.fail)}</b><span>The SQL was rerun and failed. Held${late ? `: ${num(split.fail - late)} first ${split.fail - late === 1 ? "hold" : "holds"}, ${num(late)} decided after a recall that read the corrected lesson and still wrote the old claim` : ""}.</span></li>` : "",
    split.pass ? `<li>${outcomeMark("pass")}<b>${num(split.pass)}</b><span>The SQL was rerun and passed. Ended approved.</span></li>` : "",
    split.na ? `<li>${outcomeMark("not_applicable")}<b>${num(split.na)}</b><span>Nothing was rerun, so this is not a pass. ${submit === split.na ? "Already held at submission." : submit ? `${num(submit)} held at submission; the rest ended approved because their SQL does not depend on the recalled premise.` : "Ended approved because the SQL does not depend on the recalled premise."}</span></li>` : "",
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
  const slipAfter = failRead.corrected ? recallsAround(ctx.chain, failing.card.decided_at).before : null;
  const heldBy = ctx.chain.find((r) => r.recall_id === failing.receipt?.recall_id) || ctx.recall;
  const groups = ledgerOf(ctx, cmp.rows);
  const names = cmp.tickets.map(esc).join(" and ");
  const failTool = toolName(failing.card.tool);
  const fixTool = toolName(spared.card.tool);
  const source = `${ctx.live ? "live ledger" : "recorded run"} ${utcDay(ctx.recall.recalled_at)} ${parseTime(ctx.recall.recalled_at).getUTCFullYear()}`;
  const which = cmp.exact ? "This hold, start to finish" : cmp.peers > 1 ? `Example hold: the earliest of ${num(cmp.peers)} on ${esc(ticket)}` : "One hold, start to finish";
  const sameRead = fixRead.version === failRead.version ? `the same corrected v${fixRead.version}` : `the corrected v${fixRead.version}`;
  const lede = slipAfter
    ? `${failTool} read the corrected ${esc(L)} v${failRead.version} after recall ${recallNo(slipAfter.recall_id)}, still submitted the old claim on ${esc(ticket)} and was approved. ${recallNo(heldBy.recall_id)} reran it and held it. ${fixTool} read ${sameRead}${elsewhere}, and the YugabyteDB rerun that fails the first passes the second.`
    : `${failTool} built ${esc(ticket)} on ${esc(L)} v${failRead.version} and was approved. The lesson was recalled. A later ${fixTool} run read the corrected v${fixRead.version}${elsewhere}, and the YugabyteDB rerun that fails the first passes the second.`;
  const failLead = slipAfter
    ? `Read the <b>corrected ${esc(L)} v${failRead.version}</b> <code>${shortHash(failRead.hash)}</code> at rank ${failRead.memory.rank} in Meko after ${recallNo(slipAfter.recall_id)}, was approved anyway, and was held when ${recallNo(heldBy.recall_id)} reran it.`
    : `Read <b>${esc(L)} v${failRead.version}</b> <code>${shortHash(failRead.hash)}</code> at rank ${failRead.memory.rank} in Meko, was approved, and was held when the recall reran it.`;
  return `<div class="chead"><button class="close" data-close aria-label="Close comparison"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg></button>
      <p class="ck">${which} · ${source}</p>
      <h2>${esc(ticket)}: <span>${slipAfter ? "the corrected lesson, ignored and then followed." : "the same lesson, before and after its recall."}</span></h2>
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
            <p class="lead">Read <b>${esc(L)} v${fixRead.version}</b> <code>${shortHash(fixRead.hash)}</code> at rank ${fixRead.memory.rank}, and submitted SQL that the same rerun passes.</p>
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
