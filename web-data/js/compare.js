import { esc, num, parseTime, plural, score3, shortHash, toolName, utc, utcClock, utcDay } from "./fmt.js";
import { bestLineage, comparisonOf, guardedClaim, hashChain, ledgerOf, lessonRead, outcomeSplit, recallNo, recallsAround, relayCollision, scanDepth, versionOfHash } from "./model.js";
import { collisionSVG, ledgerSVG, scanSVG, versionTrackSVG } from "./viz.js";
import { ICON, ledgerLabel, ledgerLegend } from "./board.js";
import { badPatterns, markSql, outcomeMark } from "./drawer.js";

function readOf(side, ctx) {
  const key = ctx.recall.lesson_key;
  const read = lessonRead(side.card, key);
  const lin = bestLineage(side.detail, key);
  const hash = read?.memory_hash || lin.memory?.memory_hash || null;
  return { hash, version: versionOfHash(ctx.chain, hash), rank: read?.best_rank ?? lin.memory?.rank, score: lin.memory?.score, kb: lin.kb };
}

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
  const steps = chain
    .map((r) => {
      const mine = r === read;
      return `<li class="${mine ? "mine" : ""}"><span class="lv">v${r.version}</span><p><b>${esc(r.reason.replace(/^v\d+ amendment:\s*/i, ""))}.</b> ${esc(r.premise_change.replace(/\s*->\s*/g, " → "))}.<small>${recallNo(r.recall_id)} · ${utc(r.recalled_at)} · hash <code>${shortHash(r.memory_hash_after)}</code>${mine ? " · read by the spared agent" : ""}${r.memory_hash_after === lesson.memory_hash ? " · current" : ""}</small></p></li>`;
    })
    .join("");
  const head = read || recall;
  return `<li class="cp lesson">
    <div class="cph red"><span class="step">2 · The lesson, recalled</span><span class="state">Recall ${recallNo(head.recall_id)}</span><span class="who">${utc(head.recalled_at)} · by ${esc(head.recalled_by || "the maintainer")}</span></div>
    <div class="cpb">
      <p class="lead">Meko memory <code>${shortHash(lesson.meko_memory_id)}</code>: one id, corrected in place. Each agent’s read is pinned by the hash it saw.</p>
      ${versionTrackSVG(versionsOf(ctx), { failed: failRead.version, fixed: fixRead.version })}
      <ol class="lsteps">
        <li><span class="lv">v${chain[0].version - 1}</span><p><s>${esc(lesson.premise)}</s><small>hash <code>${shortHash(chain[0].memory_hash_before)}</code> · read by the failed decision</small></p></li>
        ${steps}
      </ol>
      <p class="fine">Spared agent’s read: rank ${fixRead.rank}, score ${score3(fixRead.score)}${fixRead.kb ? `; knowledge chunk <code>${shortHash(fixRead.kb.item_id)}</code> rerank ${score3(fixRead.kb.score)}` : ""}. As recorded: each version’s hash and the recall’s reason and premise change. The ledger stores what agents retrieved, not the lesson’s full text.</p>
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

export function compareHTML(ctx, ticket) {
  const cmp = comparisonOf(ctx, ticket);
  if (!cmp) return "";
  const { failing, spared } = cmp;
  const L = ctx.recall.lesson_key;
  const failRead = readOf(failing, ctx);
  const fixRead = readOf(spared, ctx);
  const fm = measure(failing.verification);
  const sm = measure(spared.verification);
  const guarded = guardedClaim(spared.detail.candidate_sql);
  const elsewhere = spared.card.ticket !== ticket ? ` on ${esc(spared.card.ticket)}` : "";
  const after = recallsAround(ctx.chain, spared.card.decided_at).before;
  const groups = ledgerOf(ctx, cmp.rows, true);
  const names = cmp.tickets.map(esc).join(" and ");
  return `<div class="chead"><button class="close" data-close aria-label="Close comparison"><svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg></button>
      <p class="ck">One hold, start to finish · recorded run ${utcDay(ctx.recall.recalled_at)} ${parseTime(ctx.recall.recalled_at).getUTCFullYear()}</p>
      <h2>${esc(ticket)}: <span>the same lesson, before and after its recall.</span></h2>
      <p class="clede">${toolName(failing.card.tool)} built ${esc(ticket)} on ${esc(L)} v${failRead.version} and was approved. The lesson was recalled. A later ${toolName(spared.card.tool)} run read the corrected v${fixRead.version}${elsewhere}, and the YugabyteDB rerun that fails the first passes the second.</p>
      <button class="btn share" data-copy="link" aria-label="Copy link to this comparison">${ICON.link}<span>Copy link</span></button>
    </div>
    <div class="cscroll">
      <ol class="cmp">
        <li class="cp fail">
          <div class="cph hold"><span class="step">1 · The failing decision</span><span class="state">Hold</span><span class="who"><b>${toolName(failing.card.tool)}</b> · ${utc(failing.card.decided_at)}</span></div>
          <div class="cpb">
            <p class="lead">Read <b>${esc(L)} v${failRead.version}</b> <code>${shortHash(failRead.hash)}</code> at rank ${failRead.rank} in Meko, was approved, and was held when the recall reran it.</p>
            <pre>${markSql(failing.detail.candidate_sql, { bad: badPatterns(failing.detail.candidate_sql) })}</pre>
            <div class="meas y">${outcomeMark(failing.receipt?.outcome)}<span class="big">${fm.big}</span><span class="viz">${fm.svg}</span>${stamp(failing.verification)}</div>
            <button class="btn" data-card="${esc(failing.card.decision_id)}">Full receipt${ICON.arrow}</button>
          </div>
        </li>
        ${lessonPanel(ctx, failRead, fixRead)}
        <li class="cp fix">
          <div class="cph ok"><span class="step">3 · The spared agent’s tested fix</span><span class="state">Approved</span><span class="who"><b>${toolName(spared.card.tool)}</b>${elsewhere} · ${utc(spared.card.decided_at)}${after ? ` · after ${recallNo(after.recall_id)}` : ""}</span></div>
          <div class="cpb">
            <p class="lead">Read <b>${esc(L)} v${fixRead.version}</b> <code>${shortHash(fixRead.hash)}</code> at rank ${fixRead.rank}, and submitted SQL that the same rerun passes.</p>
            <pre>${markSql(spared.detail.candidate_sql, { baseline: failing.detail.candidate_sql })}</pre>
            <div class="meas g">${outcomeMark(spared.receipt?.outcome)}<span class="big">${sm.big}</span><span class="viz">${sm.svg}</span>${stamp(spared.verification)}</div>
            <div class="fixrow">${guarded ? `<button class="btn go" data-copy="fix">${ICON.check}Copy guarded transaction</button>` : `<button class="btn go" data-copy="fix">${ICON.check}Copy tested candidate SQL</button>`}<button class="btn" data-card="${esc(spared.card.decision_id)}">Full receipt${ICON.arrow}</button></div>
            ${guarded ? `<p class="fine">The copy is this claim with the lease check written into every statement, so a relay that loses the lease reads, claims and advances nothing.</p>` : ""}
          </div>
        </li>
      </ol>
      <section class="cled">
        <h3>Every ${names} decision in the ${recallNo(ctx.recall.recall_id)} sweep</h3>
        ${ledgerSVG(groups, { fixId: spared.card.decision_id, label: `${ledgerLabel(ctx, groups)} = ${plural(cmp.rows.length, "decision")} on ${names}` })}
        <p class="sum">${ledgerLegend(ctx, groups)} = <b>${num(cmp.rows.length)}</b> decisions.</p>
        ${outcomeList(ctx, cmp)}
      </section>
      <p class="srcs">Replayed from the recorded AMP ledger: decisions <code>${esc(failing.card.decision_id)}</code> and <code>${esc(spared.card.decision_id)}</code>, their lineage in <code>recall.lineage</code>, receipts in <code>recall.reruns</code> and measurements in <code>recall.verifications</code>. Nothing on this page runs live.</p>
    </div>`;
}
