/* Data checks page: shows the quality evidence of Task 1 without recomputing it.
   Data: GET /api/kg/checks -> results (parsed from kelmarsh_kg/output/checks/check_report.md),
   sample (the 50 rows of fact_verification_sample.csv) and shacl (from shacl_report.md).
   Sections: integrity counts (expected 0), rebuild / re-import (identical, counts unchanged), SHACL
   (0 violations over 3,001,601 triples plus 6 SPARQL checks), and the 50 sampled facts with the
   automatic match, the author's verdict and a source button that highlights the cited columns.
   A missing SHACL report (validate_shacl.py not run) is shown as a note, not as an error.
   数据检查页：展示 Task 1 的质量证据，不重新计算。
   数据：GET /api/kg/checks -> results（解析自 kelmarsh_kg/output/checks/check_report.md）、sample
   （fact_verification_sample.csv 的 50 行）和 shacl（来自 shacl_report.md）。
   内容：完整性计数（期望为 0）、重建/重复导入（结果相同、计数不变）、SHACL（3,001,601 个三元组 0 处违规，
   另有 6 项 SPARQL 检查），以及 50 条抽样事实及其自动匹配结果、作者判定和高亮引用列的来源按钮。
   没有 SHACL 报告（未运行 validate_shacl.py）时显示提示，而不是报错。 */
(async () => {
    const { api, fmt, esc, sourceButton, table, T } = window.kg;
    const L = window.kgI18n;
    const { results: r, sample, shacl } = await api("checks");
    const pill = (ok, text) => `<span class="kg-status ${ok ? "ok" : "wrong"}">${esc(text)}</span>`;

    /* the column names the sample sheet cites, e.g. "column 1 (Date and time) | column 213 (Rotor speed (RPM))" / 样本表引用的列名，例如时间列和转子转速列。 */
    const citedNames = (where) => (where || "").split(" | ").map((p) => p.trim().replace(/^column \d+ \(/, "").replace(/\)$/, ""));

    function render() {
        const row = (label, value, ok) => `<tr><td>${T(label)}</td><td class="num">${value}</td><td>${pill(ok, ok ? T("ck.ok") : "!")}</td></tr>`;
        document.getElementById("integrity").innerHTML = `<table class="kg-table"><tbody>
            ${row("ck.nodeProblems", fmt(r.node_problems), r.node_problems === 0)}
            ${row("ck.edgeProblems", fmt(r.edge_problems), r.edge_problems === 0)}
            ${row("ck.rejected", fmt(r.rejected_edges), r.rejected_edges === 0)}
            ${row("ck.cardinality", r.cardinality_ok ? "0" : "≠0", r.cardinality_ok)}
            ${row("ck.conflicts", fmt(r.conflicts), r.conflicts === 0)}
            ${row("ck.dups", fmt(r.duplicate_rows_skipped), true)}
            ${row("ck.reinserts", fmt(r.identical_reinserts), true)}</tbody></table>`;
        const rb = r.rebuild || {};
        const same = rb.rebuild_identical_nodes && rb.rebuild_identical_edges && rb.rebuild_nodes_with_different_properties === 0 && rb.rebuild_edges_with_different_properties === 0;
        const n = rb.nodes_after_reimport || [], e = rb.edges_after_reimport || [];
        document.getElementById("rebuild").innerHTML = `<table class="kg-table"><tbody>
            <tr><td>${T("ck.rebuildSame")}</td><td>${pill(same, same ? T("ck.ok") : "!")}</td></tr>
            <tr><td>${T("ck.reimport")}</td><td class="num">${fmt(n[0])} → ${fmt(n[1])}<br>${fmt(e[0])} → ${fmt(e[1])}</td></tr></tbody></table>`;

        const sh = document.getElementById("shacl");
        if (!shacl || shacl.violations === undefined || shacl.violations === null) {
            sh.innerHTML = `<p class="kg-muted">${T("ck.shaclMissing")}</p>`;
        } else {
            sh.innerHTML = `<div class="kg-kpis" style="grid-template-columns: repeat(2, minmax(0, 1fr));">
                <div class="kg-kpi"><span>${T("ck.shaclTriples")}</span><strong>${fmt(shacl.triples)}</strong></div>
                <div class="kg-kpi ${shacl.violations === 0 ? "is-good" : ""}"><span>${T("ck.shaclViolations")}</span><strong>${fmt(shacl.violations)}</strong></div></div>
                <div id="shaclExtra"></div>`;
            table(document.getElementById("shaclExtra"), [
                { labelText: T("ck.check"), render: (x) => esc(x.check) },
                { labelText: T("ck.problems"), num: true, render: (x) => fmt(x.problems) },
                { labelText: "", render: (x) => pill(x.problems === 0, x.problems === 0 ? T("ck.ok") : "!") }], shacl.extra_checks);
        }

        document.getElementById("sampleKpis").innerHTML = `
            <div class="kg-kpi"><span>${T("ck.sample")}</span><strong>${r.sample_size}</strong></div>
            <div class="kg-kpi is-good"><span>${T("ck.auto")}</span><strong>${r.auto_match}/${r.sample_size}</strong></div>
            <div class="kg-kpi is-good"><span>${T("ck.manualCol")}</span><strong>${r.manual_correct}/${r.sample_size}</strong></div>`;

        table(document.getElementById("sampleTable"), [
            { labelText: "#", render: (x) => sample.indexOf(x) + 1 },
            { labelText: T("ck.relationship"), render: (x) => `<code>${esc(x.relationship)}</code>` },
            { labelText: T("ck.claim"), render: (x) => esc(x.graph_claim) },
            { labelText: T("ck.where"), render: (x) => `<span class="kg-small kg-muted">${esc(x.source_columns)}</span>` },
            { labelText: T("ck.auto"), render: (x) => pill(String(x.auto_match).toLowerCase() === "true", String(x.auto_match)) },
            { labelText: T("ck.manualCol"), render: (x) => `<span class="kg-status ${esc((x.human_verdict || "").toLowerCase())}">${esc(x.human_verdict || "–")}</span>` },
            { labelText: T("ck.note"), render: (x) => esc(x.human_note) },
            { labelText: T("q.evidence"), render: (x) => sourceButton(x.source_file, x.source_line, citedNames(x.source_columns).join("|")) }], sample, { limit: 60 });
    }
    render();
    L.onChange(render);
})();
