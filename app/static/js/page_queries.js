/* Query page: the three planned questions Q1-Q3 and a read-only SPARQL console.
   查询页：三个计划问题 Q1-Q3，以及只读的 SPARQL 控制台。

   Each form only collects parameters; the server runs the course project's own .rq file
   (GET /api/kg/query/q1|q2|q3) and returns rows, an explanatory note, the graph path and the exact
   SPARQL text. The page draws the path, the result table (each row with a source button) and, for
   Q1/Q3, small time charts. The inputs are checked here first (loaded day, known component or
   code) so the user gets a precise message instead of an empty table.
   每个表单只负责收集参数；服务器运行课程项目自己的 .rq 文件（GET /api/kg/query/q1|q2|q3），
   返回结果行、说明、图路径和实际执行的 SPARQL 文本。页面绘制路径示意、结果表（每行带来源按钮），
   Q1/Q3 还有小型时间图。输入先在这里检查（日期是否已载入、部件或代码是否存在），用户得到的是
   准确的提示，而不是一张空表。 */
(async () => {
    const { api, fmt, esc, sourceButton, table, pathDiagram, T, timeCharts } = window.kg;
    const L = window.kgI18n;
    const tf = (key, vars) => T(key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
    const [meta, components, codes, signals] = await Promise.all([api("meta"), api("components"), api("codes"), api("signals")]);
    const sigByName = Object.fromEntries(signals.map((s) => [s.name, s]));
    const sigByColumn = Object.fromEntries(signals.map((s) => [`${s.name} (${s.unit})`, s]));
    const scadaFile = Object.fromEntries(meta.turbines.map((t) => [String(t.number), t.source_file]));
    const D = meta.defaults;
    let current = null;
    const eventCache = {};
    const dayCache = {};

    const form = (q) => document.querySelector(`form[data-query="${q}"]`);
    const field = (q, name) => form(q).elements[name];

    /* ---------- turbine selects: from the graph / 从图谱填充风机选择器。 */
    document.querySelectorAll(".kg-turbine-select").forEach((sel) => {
        sel.innerHTML = meta.turbines.map((t) => `<option value="${t.number}">${esc(t.name)}</option>`).join("");
    });
    field("q1", "turbine").value = D.q1.turbine;
    field("q1", "day").value = D.q1.day || "";
    field("q1", "component").value = D.q1.component;
    field("q2", "code").value = D.q2.code ?? "";
    field("q3", "turbine").value = D.q3.turbine ?? meta.turbines[0]?.number;
    let q3Event = D.q3.event_id ? { turbine: D.q3.turbine, start: D.q3.event_start, event_id: D.q3.event_id } : null;

    /* ---------- Q1: loaded alarm days of the turbine, searchable components / Q1 提供已加载的风机告警日和可搜索的部件。 */
    async function loadedDays(n) {
        if (!dayCache[n]) dayCache[n] = (await api(`alarm-days/${n}`)).filter((d) => d.loaded);
        return dayCache[n];
    }
    async function fillQ1Days() {
        const n = field("q1", "turbine").value;
        const days = await loadedDays(n);
        document.getElementById("q1Days").innerHTML = days.map((d) =>
            `<option value="${d.day}">${d.stop + d.warning} × (Stop ${d.stop}, Warning ${d.warning})</option>`).join("");
        document.getElementById("q1Hint").textContent = tf("q.daysHint", { n: days.length });
        const dayInput = field("q1", "day");
        if (!days.some((d) => d.day === dayInput.value) && days.length) dayInput.value = days[0].day;
    }
    function fillQ1Components() {
        document.getElementById("q1Components").innerHTML = components.map((c) => {
            const short = c.id.split(":")[1];
            return `<option value="${esc(short)}">${esc(L.label(c.id))} · ${c.signals.map((s) => s.name).join(", ")}</option>`;
        }).join("");
    }
    /* resolveComponent: accepts the id ("gearbox"), the translated label or a signal name and
       returns the component id, or null (then run() shows "component not found").
       resolveComponent：接受部件 ID（"gearbox"）、译名或信号名，返回部件 ID；找不到返回 null
       （run() 随后提示“找不到该部件”）。 */
    function resolveComponent(text) {
        const q = text.trim().toLowerCase();
        const hit = components.find((c) => c.id.split(":")[1] === q)
            || components.find((c) => L.label(c.id).toLowerCase().includes(q) || c.id.includes(q.replace(/\s+/g, "_"))
                || c.signals.some((s) => s.name.toLowerCase().includes(q)));
        return hit ? hit.id.split(":")[1] : null;
    }
    field("q1", "turbine").addEventListener("change", fillQ1Days);

    /* ---------- Q2: codes searchable by number or message / Q2 可按代码数字或说明搜索。 */
    function fillQ2Codes() {
        document.getElementById("q2Codes").innerHTML = codes.map((c) =>
            `<option value="${c.code}">${esc(c.message)} · ${c.total} × (${Object.entries(c.by_turbine).map(([t, k]) => `${t}: ${k}`).join(", ")})</option>`).join("");
    }
    /* resolveCode: a number is used as is; a text is searched in the messages and the first hit
       is used, with a note saying how many codes matched.
       resolveCode：数字直接使用；文字则在消息中搜索并取第一个匹配，同时说明共匹配到几个代码。 */
    function resolveCode(text) {
        const q = text.trim();
        if (/^\d+$/.test(q)) return { code: Number(q) };
        const hits = codes.filter((c) => c.message.toLowerCase().includes(q.toLowerCase()));
        return hits.length ? { code: hits[0].code, note: tf("q.codeResolved", { q, c: hits[0].code, m: hits[0].message, k: hits.length }) } : null;
    }

    /* ---------- Q3: searchable list of the turbine's alarms / Q3 提供可搜索的风机告警列表。 */
    /* The Q3 list shows the alarms of one turbine that start in the scope year; clicking a row
       stores its event_id, so alarms in the same second are told apart.
       Q3 列表显示一台风机在范围年份内开始的告警；点击某行会保存它的 event_id，同一秒的告警因此可以区分。 */
    async function turbineEvents(n) {
        if (!eventCache[n]) eventCache[n] = (await api("events", { turbine: n })).filter((e) => e.starts_in_scope !== false);
        return eventCache[n];
    }
    async function renderQ3Events() {
        const n = field("q3", "turbine").value;
        const q = field("q3", "search").value.trim().toLowerCase();
        const evs = (await turbineEvents(n)).filter((e) => !q || `${e.start} ${e.status} ${e.code} ${e.message}`.toLowerCase().includes(q));
        document.getElementById("q3Selected").innerHTML = q3Event
            ? `${T("q.selectedEvent")}: <b>Kelmarsh ${esc(q3Event.turbine)} · ${esc(q3Event.start)}${q3Event.code ? ` · ${esc(q3Event.code)}` : ""}</b> <code>${esc(q3Event.event_id || "")}</code>` : T("q.pickEvent");
        const el = document.getElementById("q3Events");
        table(el, [
            { labelText: T("tb.start"), render: (e) => esc(e.start) },
            { labelText: T("tb.status"), render: (e) => `<span class="kg-status ${esc(e.status)}">${esc(e.status)}</span>` },
            { labelText: T("tb.code"), render: (e) => esc(e.code) },
            { labelText: T("tb.message"), render: (e) => esc(e.message) }], evs, { limit: 60 });
        el.querySelector(".kg-table-wrap")?.style.setProperty("max-height", "260px");
        el.querySelectorAll("tbody tr").forEach((tr, i) => {
            tr.classList.toggle("is-selected", !!q3Event && evs[i].event_id === q3Event.event_id);
            tr.addEventListener("click", () => {
                q3Event = { turbine: Number(n), start: evs[i].start, event_id: evs[i].event_id, code: evs[i].code };
                renderQ3Events(); run("q3");
            });
        });
    }
    let searchTimer;
    field("q3", "search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderQ3Events, 150); });
    field("q3", "turbine").addEventListener("change", () => { field("q3", "search").value = ""; renderQ3Events(); });

    /* ---------- tabs and running / 标签页和查询执行 */
    function showTab(name, autoRun = true) {
        document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === name));
        document.querySelectorAll("[data-pane]").forEach((p) => { p.hidden = p.dataset.pane !== name; });
        ["pathPanel", "sparqlPanel", "resultPanel"].forEach((id) => { document.getElementById(id).hidden = name === "sparql"; });
        history.replaceState(null, "", `#${name}`);
        if (name === "q3") renderQ3Events();
        if (name === "sparql") return;
        if (autoRun) run(name);
    }

    /* ---------- SPARQL console / SPARQL 控制台 */
    /* Ready-made SELECT examples; each one shows a part of the model (codes, the reified
       MEASURES_ON with its justification, provenance of one fact, an aggregate over observations).
       The server adds the standard prefixes, refuses updates and SERVICE, and caps the rows.
       现成的 SELECT 示例，每个展示模型的一部分（代码、带理由的实体化 MEASURES_ON、单条事实的来源、
       对观测的聚合）。服务器会补上标准前缀、拒绝更新和 SERVICE，并限制返回行数。 */
    const EXAMPLES = [
        { label: "Alarm codes and how often they occur", query:
`SELECT ?code ?message (COUNT(?e) AS ?events)
WHERE {
  ?e a km:Event ; km:hasCode ?c .
  ?c km:code ?code ; skos:prefLabel ?message .
}
GROUP BY ?code ?message
ORDER BY DESC(?events)` },
        { label: "Signals, units and the component they measure", query:
`SELECT ?signal ?unit ?component ?justification
WHERE {
  ?s a km:Signal ; rdfs:label ?signal ; km:unit ?unit .
  OPTIONAL {
    ?s km:measuresOn ?c . ?c rdfs:label ?component .
    ?st rdf:subject ?s ; rdf:object ?c ; km:justification ?justification .
  }
}
ORDER BY ?signal` },
        { label: "Trace one fact to its source row (Status line 842)", query:
`SELECT ?event ?status ?start ?code ?message ?file ?line
WHERE {
  ?e dcterms:identifier "event:Kelmarsh_6:L842" ;
     dcterms:identifier ?event ; km:status ?status ; km:start ?start ;
     km:hasCode [ km:code ?code ; skos:prefLabel ?message ] ;
     prov:wasDerivedFrom [ km:sourceFile ?file ; km:sourceLine ?line ] .
}` },
        { label: "Highest drive train acceleration per turbine", query:
`SELECT ?turbine (MAX(?value) AS ?max_mm_ss)
WHERE {
  ?s dcterms:identifier "signal:drive_train_acceleration" .
  ?o sosa:observedProperty ?s ; sosa:hasSimpleResult ?value ;
     sosa:hasFeatureOfInterest [ rdfs:label ?turbine ] .
}
GROUP BY ?turbine` },
        { label: "Stop events per month and turbine", query:
`SELECT ?turbine ?month (COUNT(?e) AS ?stops)
WHERE {
  ?t km:hasEvent ?e ; rdfs:label ?turbine .
  ?e km:status "Stop" ; km:start ?start ; km:startsInScope true .
  BIND(SUBSTR(STR(?start), 1, 7) AS ?month)
}
GROUP BY ?turbine ?month
ORDER BY ?month ?turbine` },
    ];
    const exampleSel = document.getElementById("sparqlExample");
    const sparqlText = document.getElementById("sparqlText");
    exampleSel.innerHTML = EXAMPLES.map((x, i) => `<option value="${i}">${esc(x.label)}</option>`).join("");
    exampleSel.onchange = () => { sparqlText.value = EXAMPLES[exampleSel.value].query; };
    sparqlText.value = EXAMPLES[0].query;
    document.getElementById("sparqlForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const note = document.getElementById("sparqlNote"), out = document.getElementById("sparqlResult");
        note.textContent = "…"; out.innerHTML = "";
        const t0 = performance.now();
        const r = await fetch("/api/kg/sparql", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query: sparqlText.value }) });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) { note.textContent = `${r.status}: ${typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail)}`; return; }
        const secs = ((performance.now() - t0) / 1000).toFixed(1);
        note.textContent = `${fmt(body.count)} ${T("q.consoleRows")} · ${tf("q.consoleTime", { s: secs })}` +
            (body.truncated ? ` · ${tf("q.consoleTruncated", { n: body.limit })}` : "");
        table(out, body.columns.map((c) => ({ labelText: c, render: (x) => typeof x[c] === "number" ? fmt(x[c]) : esc(x[c] ?? "") })),
            body.rows, { limit: 500 });
    });
    document.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
    document.querySelectorAll("form[data-query]").forEach((f) => f.addEventListener("submit", (e) => { e.preventDefault(); run(f.dataset.query); }));

    /* run(q): validate the form, call the API, then render(). For Q1 a day that is not loaded is
       refused here with "not loaded" (the graph has no SCADA for it by design), which is a
       different answer from "values missing". For Q3 the event_id is always sent.
       run(q)：校验表单、调用 API，然后 render()。Q1 中未载入的日期在这里就被拒绝并提示“未载入”
       （按设计图里没有这一天的 SCADA），这与“数值缺失”是不同的答案。Q3 总是发送 event_id。 */
    async function run(name) {
        const note = document.getElementById("queryNote");
        let params, hint = "";
        if (name === "q1") {
            const n = field("q1", "turbine").value, day = field("q1", "day").value.trim();
            const days = await loadedDays(n);
            if (!days.some((d) => d.day === day)) { note.textContent = tf("q.dayNotLoaded", { d: day }); return; }
            const comp = resolveComponent(field("q1", "component").value);
            if (!comp) { note.textContent = tf("q.compNotFound", { q: field("q1", "component").value }); return; }
            field("q1", "component").value = comp;
            params = { turbine: n, day, component: comp };
        } else if (name === "q2") {
            const r = resolveCode(field("q2", "code").value);
            if (!r) { note.textContent = tf("q.codeNotFound", { q: field("q2", "code").value }); return; }
            field("q2", "code").value = r.code;
            hint = r.note || "";
            document.getElementById("q2Hint").textContent = hint;
            params = { code: r.code };
        } else {
            if (!q3Event) { note.textContent = T("q.pickEvent"); return; }
            params = { event_id: q3Event.event_id, turbine: q3Event.turbine, event_start: q3Event.start,
                before_min: field("q3", "before_min").value, after_min: field("q3", "after_min").value };
        }
        /* clear the previous answer first, so that a slow or failed query never leaves it on screen / 先清除上一份结果，以免查询缓慢或失败时残留旧答案。 */
        current = null;
        note.textContent = "…";
        ["resultTable", "resultExtra", "pathDiagram"].forEach((id) => { document.getElementById(id).innerHTML = ""; });
        document.getElementById("resultCount").textContent = "";
        document.getElementById("sparqlShown").textContent = "";
        document.getElementById("sparqlFiles").textContent = "";
        try {
            current = await api(`query/${name}`, params, { quiet: true });
        } catch (err) {
            note.textContent = `${err.status || ""} ${err.message}`;
            return;
        }
        render();
    }

    /* Q2 result row -> open that alarm in Q3 / 从 Q2 的结果行打开对应的 Q3 告警。 */
    function openInQ3(row) {
        const n = Number(row.turbine.split(" ").pop());
        field("q3", "turbine").value = n;
        field("q3", "search").value = row.start.slice(0, 10);
        q3Event = { turbine: n, start: row.start, event_id: row.event_id, code: row.code };
        showTab("q3");
    }

    /* ---------- rendering of results / 渲染查询结果 */
    const statusPill = (s) => `<span class="kg-status ${esc(s)}">${esc(s)}</span>`;
    const obsId = (turbine, time, signalName) =>
        `obs:${turbine.replace(" ", "_")}:${time.replace(" ", "T")}:${(sigByName[signalName]?.id || "").replace("signal:", "")}`;

    function smallMultiples(el, rows, series, alarm, band = null) {
        timeCharts(el, rows, series.map((s) => ({ ...s, title: L.label(s.label) })), alarm, { height: 170, band });
    }

    /* render(): one branch per query. Each draws the path diagram in the stored edge direction
       (arrows show how the relationships are stored, the "start" mark shows where the query
       begins), then the result. Source buttons cite the exact columns of the fact (the signal's
       SCADA column for Q1, the alarm fields for Q2, all shown signals for Q3).
       render()：每个查询一个分支。先按存储的边方向绘制路径示意（箭头表示关系的存储方向，“起点”标记
       查询从哪里开始），再显示结果。来源按钮引用事实所在的具体列（Q1 为该信号的 SCADA 列，Q2 为告警字段，
       Q3 为显示的全部信号）。 */
    function render() {
        if (!current) return;
        const r = current;
        document.getElementById("queryNote").textContent = r.note;
        document.getElementById("sparqlShown").textContent = r.sparql || "";
        document.getElementById("sparqlFiles").textContent = (r.sparql_files || []).join(", ");
        document.getElementById("resultCount").textContent = `${fmt(r.count)} ${T("common.rows")}`;
        const extra = document.getElementById("resultExtra");
        const tableEl = document.getElementById("resultTable");
        const diagram = document.getElementById("pathDiagram");
        extra.innerHTML = "";

        if (r.query === "q1") {
            const p = r.params;
            const bySignal = {};
            r.rows.forEach((x) => { (bySignal[x.signal] ||= []).push(x); });
            const names = Object.keys(bySignal);
            pathDiagram(diagram, [
                { type: "Turbine", id: `turbine:Kelmarsh_${p.turbine}`, count: "1" },
                { type: "Observation", id: r.rows[0] ? obsId(r.rows[0].turbine, r.rows[0].time, r.rows[0].signal) : "–", count: `${fmt(r.count)} · ${p.day}` },
                { type: "Signal", id: names[0] ? sigByName[names[0]].id : "–", count: `${names.length}` },
                { type: "Component", id: `component:${p.component}`, count: "1" },
            ], [{ from: 0, to: 1, rel: "HAS_OBSERVATION" }, { from: 1, to: 2, rel: "OF_SIGNAL" }, { from: 2, to: 3, rel: "MEASURES_ON" }], 3);
            if (names.length) {
                const summary = names.map((n) => {
                    const v = bySignal[n].map((x) => x.value), lines = bySignal[n].map((x) => x.source_line);
                    return { signal: n, unit: bySignal[n][0].unit, values: v.length, min: Math.min(...v), max: Math.max(...v), lines: `${Math.min(...lines)}–${Math.max(...lines)}` };
                });
                extra.innerHTML = `<h4>${T("q.summary")}</h4><div id="q1sum"></div><h4>${T("q.chart")}</h4><div id="q1charts"></div><h4>${T("q.result")}</h4>`;
                table(document.getElementById("q1sum"), [
                    { label: "q.signal", render: (x) => esc(L.label(x.signal)) }, { key: "unit", label: "q.unit" },
                    { key: "values", label: "q.values", num: true }, { label: "q.min", num: true, render: (x) => fmt(x.min, 2) },
                    { label: "q.max", num: true, render: (x) => fmt(x.max, 2) }, { key: "lines", label: "q.lines" }], summary);
                const times = [...new Set(r.rows.map((x) => x.time))].sort();
                const lookup = {}; r.rows.forEach((x) => { lookup[`${x.signal}|${x.time}`] = x.value; });
                smallMultiples(document.getElementById("q1charts"), times.map((t) => ({ time: t })),
                    names.map((n) => ({ label: n, value: (row) => lookup[`${n}|${row.time}`] ?? null })), null);
            }
            table(tableEl, [
                { key: "time", labelText: "time" }, { labelText: "signal", render: (x) => esc(L.label(x.signal)) },
                { labelText: "value", num: true, render: (x) => fmt(x.value) }, { key: "unit", labelText: "unit" },
                { labelText: T("q.evidence"), render: (x) => sourceButton(x.source_file, x.source_line, sigByName[x.signal]?.scada_column) }], r.rows, { limit: 300 });
        }

        if (r.query === "q2") {
            const turbines = [...new Set(r.rows.map((x) => x.turbine))];
            pathDiagram(diagram, [
                { type: "Turbine", id: turbines.map((t) => `turbine:${t.replace(" ", "_")}`).join(", ") || "–", count: `${turbines.length}` },
                { type: "Event", id: r.rows.length ? `${r.rows[0].event_id} … ${r.rows[r.rows.length - 1].event_id}` : "–", count: `${fmt(r.count)}` },
                { type: "EventCode", id: `code:${r.params.code}`, count: r.rows[0] ? r.rows[0].message : "" },
            ], [{ from: 0, to: 1, rel: "HAS_EVENT" }, { from: 1, to: 2, rel: "HAS_CODE" }], 2);
            extra.innerHTML = r.rows.length ? `<p class="kg-muted kg-small">↓ ${T("q.openQ3")}</p>` : "";
            tableEl.classList.add("kg-clickable");
            table(tableEl, [
                { key: "turbine", labelText: "turbine" }, { labelText: "event_id", render: (x) => `<code>${esc(x.event_id)}</code>` },
                { labelText: "status", render: (x) => statusPill(x.status) }, { key: "start", labelText: "start" },
                { key: "end", labelText: "end" }, { key: "duration", labelText: "duration" },
                { key: "code", labelText: "code" }, { key: "message", labelText: "message" },
                { labelText: T("q.evidence"), render: (x) => sourceButton(x.source_file, x.source_line, "Timestamp start|Timestamp end|Status|Code|Message") }], r.rows);
            tableEl.querySelectorAll("tbody tr").forEach((tr, i) => tr.addEventListener("click", (e) => {
                if (!e.target.closest(".kg-src")) openInQ3(r.rows[i]);
            }));
        } else {
            tableEl.classList.remove("kg-clickable");
        }

        if (r.query === "q3") {
            const m = [null, r.event_id];
            const sigCols = r.columns.filter((c) => c !== "time" && c !== "scada_source_line");
            const t0 = r.rows[0];
            pathDiagram(diagram, [
                { type: "Event", id: m[1] || "–", count: r.event_start || "" },
                { type: "Turbine", id: `turbine:Kelmarsh_${r.params.turbine}`, count: "1" },
                { type: "Observation", id: t0 ? obsId(`Kelmarsh ${r.params.turbine}`, t0.time, sigByColumn[sigCols[0]]?.name) : "–", count: `${r.count} × ${sigCols.length}` },
                { type: "Signal", id: sigCols[0] ? sigByColumn[sigCols[0]]?.id : "–", count: `${sigCols.length}` },
            ], [{ from: 1, to: 0, rel: "HAS_EVENT" }, { from: 1, to: 2, rel: "HAS_OBSERVATION" }, { from: 2, to: 3, rel: "OF_SIGNAL" }], 1);
            if (r.rows.length) {
                const chosen = (window.__q3Signals ||= ["Drive train acceleration (mm/ss)", "Rotor speed (RPM)", "Power (kW)", "Wind speed (m/s)"]);
                extra.innerHTML = `<h4>${T("q.chart")}</h4><div class="kg-filter-row" id="q3chips">${sigCols.map((c) =>
                    `<button class="kg-chip ${chosen.includes(c) ? "is-active" : ""}" data-col="${esc(c)}">${esc(L.label(sigByColumn[c]?.name || c))}</button>`).join("")}</div><div id="q3charts"></div><h4>${T("q.result")}</h4>`;
                document.getElementById("q3chips").onclick = (e) => {
                    const b = e.target.closest("[data-col]"); if (!b) return;
                    const i = chosen.indexOf(b.dataset.col); i >= 0 ? chosen.splice(i, 1) : chosen.push(b.dataset.col); render();
                };
                smallMultiples(document.getElementById("q3charts"), r.rows,
                    chosen.filter((c) => sigCols.includes(c)).map((c) => ({ label: c, value: (row) => row[c] })), r.event_start, r.alarm_interval);
            }
            table(tableEl, [
                { key: "time", labelText: "time" },
                { labelText: T("q.evidence"), render: (x) => sourceButton(scadaFile[String(r.params.turbine)], x.scada_source_line, sigCols.join("|")) },
                ...sigCols.map((c) => ({ labelText: c, num: true, render: (x) => fmt(x[c]) }))], r.rows);
        }
    }

    fillQ1Components();
    fillQ2Codes();
    await fillQ1Days();
    L.onChange(() => { fillQ1Components(); fillQ2Codes(); fillQ1Days(); if (!document.querySelector('[data-pane="q3"]').hidden) renderQ3Events(); render(); });
    const start = (location.hash || "#q1").slice(1);
    showTab(/^(q[123]|sparql)$/.test(start) ? start : "q1");
})();
