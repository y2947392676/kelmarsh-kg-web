/* Method page (/method): scope, graph size, per-turbine counts, the three planned questions, and the
   node / relationship counts. Data: GET /api/kg/overview and /api/kg/meta; the numbers come from
   build_summary.json and check_report.md of the course project, so they match the report.
   方法页（/method）：数据范围、图谱规模、各风机计数、三个计划问题，以及节点/关系数量。数据来自
   GET /api/kg/overview 和 /api/kg/meta；数字取自课程项目的 build_summary.json 和 check_report.md，与报告一致。 */
(async () => {
    const { api, fmt, esc, T } = window.kg;
    const L = window.kgI18n;
    const [o, meta] = await Promise.all([api("overview"), api("meta")]);
    const c = o.checks;
    document.getElementById("scopeLine").textContent =
        `${meta.turbines.map((t) => t.name).join(", ")} · ${meta.years.join(", ")} · ` +
        `${o.nodes_by_type.Signal} signals · ${o.nodes_by_type.EventCode} codes · Stop/Warning`;

    function render() {
        const kpi = (label, value, sub, good) =>
            `<div class="kg-kpi ${good ? "is-good" : ""}"><span>${T(label)}</span><strong>${value}</strong><em>${T(sub) || ""}</em></div>`;
        document.getElementById("kpis").innerHTML = [
            kpi("ov.nodes", fmt(o.nodes), ""),
            kpi("ov.edges", fmt(o.edges), ""),
            kpi("ov.events", fmt(o.nodes_by_type.Event), "ov.eventsSub"),
            kpi("ov.observations", fmt(o.nodes_by_type.Observation), "ov.obsSub"),
            kpi("ov.problems", fmt(c.node_problems + c.edge_problems), "ov.problemsSub", c.node_problems + c.edge_problems === 0),
            kpi("ov.manual", `${c.manual_correct}/${c.sample_size}`, "ov.manualSub", c.manual_correct === c.sample_size),
        ].join("");

        document.getElementById("turbineCards").innerHTML = o.turbines.map((t) => `
            <article class="kg-panel kg-turbine-card">
                <header><h3>${esc(t.name)}</h3><span class="kg-muted kg-small">${T("ov.model")}: ${esc(t.model)} · <code>${esc(t.id)}</code></span></header>
                <div class="kg-facts">
                    <div><span>${T("ov.events")}</span><b>${fmt(t.events)}</b></div>
                    <div><span>${T("ov.stop")}</span><b>${fmt(t.stop)}</b></div>
                    <div><span>${T("ov.warning")}</span><b>${fmt(t.warning)}</b></div>
                    <div><span>${T("ov.alarmDays")}</span><b>${fmt(t.alarm_days)}</b></div>
                </div>
                <a class="kg-link" href="/turbine/${t.number}">${T("ov.view")}</a>
            </article>`).join("");

        document.getElementById("builtAt").textContent = o.built_at_utc;

        /* counts span five orders of magnitude, so a sorted table states them directly instead of bar lengths / 计数跨越五个数量级，直接用排序表格呈现数值。 */
        const counts = (el, data) => {
            const entries = Object.entries(data).sort((a, b) => b[1] - a[1]);
            const total = entries.reduce((n, [, v]) => n + v, 0);
            el.innerHTML = `<table class="kg-table kg-count-table"><thead><tr><th>${T("ov.type")}</th><th class="num">${T("ov.count")}</th>
                <th class="num">${T("ov.share")}</th></tr></thead><tbody>${entries.map(([k, v]) => `<tr><td>${esc(L.label(k))}
                ${!L.label(k).includes(k) ? ` <code class="kg-muted">${esc(k)}</code>` : ""}</td><td class="num">${fmt(v)}</td>
                <td class="num kg-muted">${v / total >= 0.001 ? (100 * v / total).toFixed(1) + "%" : "<0.1%"}</td></tr>`).join("")}</tbody>
                <tfoot><tr><td>${T("ov.total")}</td><td class="num">${fmt(total)}</td><td></td></tr></tfoot></table>`;
        };
        counts(document.getElementById("nodeTable"), o.nodes_by_type);
        counts(document.getElementById("edgeTable"), o.edges_by_type);
    }
    render();
    L.onChange(render);
})();
