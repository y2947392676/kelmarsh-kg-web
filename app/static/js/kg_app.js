/* Shared helpers for the Kelmarsh KG pages: API access, tables, source buttons,
   evidence drawer, query path diagram and chart defaults.
   Kelmarsh 页面共用工具，包括 API、表格、来源按钮、证据抽屉、查询路径和图表默认值。

   Loaded by base.html on every page, before the page's own script; it exposes window.kg.
   Data path: page script -> kg.api("events", {...}) -> GET /api/kg/events -> SPARQL on the server
   -> JSON -> kg.table / kg.timeCharts. Every row keeps source_file + source_line, and
   kg.sourceButton turns them into a button that opens the cited CSV line in the drawer.
   由 base.html 在每个页面加载，先于页面自己的脚本执行，对外提供 window.kg。
   数据路径：页面脚本 -> kg.api("events", {...}) -> GET /api/kg/events -> 服务器上的 SPARQL
   -> JSON -> kg.table / kg.timeCharts。每一行都保留 source_file + source_line，kg.sourceButton
   把它们变成按钮，点击后在抽屉中打开所引用的 CSV 行。 */
(() => {
    /* esc: every value from the data is HTML-escaped before it goes into innerHTML (alarm messages
       and CSV cells are text, never markup). fmt: numbers with thousands separators; null/""
       show as "–" so a missing value is visible and never printed as 0.
       esc：来自数据的值写入 innerHTML 之前都做 HTML 转义（告警消息和 CSV 单元格都是文本，不是标记）。
       fmt：数字加千位分隔符；null 或空串显示为 “–”，缺失值清楚可见，绝不显示成 0。 */
    const T = (k) => window.kgI18n.t(k);
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const fmt = (n, digits) => {
        if (n === null || n === undefined || n === "") return "–";
        if (typeof n !== "number") return esc(n);
        if (digits !== undefined) return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
        return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 4 });
    };

    /* ---------------------------------------------------------- API / API 请求 */
    const loading = () => document.getElementById("kgLoading");
    /* The server loads the RDF store in the background (~20 s after start). Until /api/kg/status
       says loaded, the "loading" banner is shown and requests wait here instead of failing.
       服务器在后台载入 RDF 存储（启动后约 20 秒）。在 /api/kg/status 报告就绪之前，显示“加载中”
       提示，请求在这里等待而不是失败。 */
    /* showVersion(status): footer line "graph kelmarsh-wind-farm-kg @ <commit> · RDF export SHA-256
       <first 12 hex>". The commit links to GitHub; "+ local changes" when tracked files differ from it.
       The full hash is in the tooltip, to compare with `sha256sum output/rdf/kelmarsh_task1.nt.gz`.
       showVersion(status)：页脚一行“图谱 kelmarsh-wind-farm-kg @ 提交号 · RDF 导出 SHA-256 前 12 位”。提交号链接到
       GitHub；受版本控制的文件与该提交不同时注明“+ 本地改动”。完整哈希在悬停提示中，可与
       `sha256sum output/rdf/kelmarsh_task1.nt.gz` 对照。 */
    let versionShown = false;
    function showVersion(s) {
        const el = document.getElementById("kgVersion");
        if (versionShown || !el) return;
        versionShown = true;
        const commit = s.kg_commit
            ? `<a href="https://github.com/y2947392676/kelmarsh-wind-farm-kg/commit/${esc(s.kg_commit)}" target="_blank" rel="noopener">${esc(s.kg_commit_short)}</a>${s.kg_dirty ? ` ${T("ver.dirty")}` : ""}`
            : T("ver.noGit");
        const hash = s.export_sha256 ? `<span title="${esc(s.export_file)} · SHA-256 ${esc(s.export_sha256)}">${esc(s.export_sha256.slice(0, 12))}…</span>` : "–";
        el.innerHTML = `${T("ver.graph")} kelmarsh-wind-farm-kg @ ${commit} · ${T("ver.export")} ${hash}`;
    }
    async function waitForGraph() {
        for (;;) {
            const s = await fetch("/api/kg/status").then((r) => r.json());
            if (s.loaded) { loading().hidden = true; showVersion(s); return; }
            loading().hidden = false;
            await new Promise((r) => setTimeout(r, 1200));
        }
    }
    /* api(path, params, {quiet}) -> parsed JSON. Empty parameters are left out of the URL, so the
       server defaults apply. On an HTTP error: quiet=false shows the red error box of the page;
       quiet=true throws an Error with .status, and the caller shows the message in place
       (used for Q3 and the evidence drawer, where one failed request must not break the page).
       api(路径, 参数, {quiet}) -> 解析后的 JSON。空参数不放进 URL，从而使用服务器端默认值。
       HTTP 出错时：quiet=false 显示页面上的红色错误框；quiet=true 抛出带 .status 的 Error，由调用方
       就地显示（用于 Q3 和原文抽屉，单个请求失败不能让整页出错）。 */
    async function api(path, params = {}, { quiet = false } = {}) {
        const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v !== null && v !== undefined));
        const url = `/api/kg/${path}${qs.toString() ? `?${qs}` : ""}`;
        await waitForGraph();
        const r = await fetch(url);
        const body = await r.json().catch(() => ({}));
        if (!r.ok) {
            if (quiet) { const err = new Error(body.detail || url); err.status = r.status; throw err; }
            const box = document.getElementById("kgError");
            box.textContent = `${r.status}: ${body.detail ? JSON.stringify(body.detail) : url}`;
            box.hidden = false;
            throw new Error(box.textContent);
        }
        return body;
    }

    /* ---------------------------------------------------------- source buttons / 来源按钮 */
    /* "Status_Kelmarsh_6_....csv" -> "Status K6"; "Turbine_Data_Kelmarsh_6_....csv" -> "SCADA K6".
       将长文件名缩写为 “Status K6” 或 “SCADA K6”。 */
    function shortFile(file) {
        const m = /^(Turbine_Data|Status)_Kelmarsh_(\d+)/.exec(file || "");
        if (m) return `${m[1] === "Status" ? "Status" : "SCADA"} K${m[2]}`;
        return file && file.startsWith("manual") ? "manual" : (file || "");
    }
    /* cite = comma-separated column names that hold the fact (highlighted in the drawer) / cite 是逗号分隔的证据列名，用于在抽屉内高亮对应字段。 */
    function sourceButton(file, line, cite = "") {
        if (!file || !line) return "–";
        return `<button type="button" class="kg-src" data-file="${esc(file)}" data-line="${esc(line)}" data-cite="${esc(cite)}"
                 title="${esc(file)}, line ${esc(line)}">${esc(shortFile(file))} · L${esc(line)}</button>`;
    }

    /* ---------------------------------------------------------- evidence drawer / 证据抽屉 */
    /* colLetter(1) = "A", colLetter(27) = "AA": the Excel column letter, so the author can say
       "open the CSV in Excel and look at cell CF5102".
       colLetter(1) = "A"，colLetter(27) = "AA"：即 Excel 列字母，答辩时可以说“在 Excel 中打开这个 CSV，看 CF5102 单元格”。 */
    const colLetter = (n) => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
    /* the drawer is a modal dialog: focus moves into it on open and back to the opener on close / 抽屉为模态对话框；打开时将焦点移入，关闭时将焦点还给触发控件。 */
    let drawerOpener = null;
    function closeDrawer() {
        const drawer = document.getElementById("evidenceDrawer");
        if (!drawer.classList.contains("is-open")) return;
        drawer.classList.remove("is-open");
        drawer.setAttribute("aria-hidden", "true");
        document.getElementById("evidenceOverlay").classList.remove("is-open");
        if (drawerOpener && document.contains(drawerOpener)) drawerOpener.focus();
        drawerOpener = null;
    }
    async function openEvidence(file, line, cite, opener = null) {
        const drawer = document.getElementById("evidenceDrawer");
        const body = document.getElementById("evidenceBody");
        drawerOpener = opener || document.activeElement;
        body.innerHTML = `<div class="kg-muted">…</div>`;
        drawer.setAttribute("role", "dialog");
        drawer.setAttribute("aria-modal", "true");
        drawer.setAttribute("aria-labelledby", "evidenceTitle");
        drawer.setAttribute("aria-hidden", "false");
        drawer.classList.add("is-open");
        document.getElementById("evidenceOverlay").classList.add("is-open");
        document.getElementById("evidenceClose").focus();
        let ev;
        try {
            ev = await api("evidence", { file, line }, { quiet: true });
        } catch (err) {
            const msg = String(err.message).replace("RAW_DATA_MISSING: ", "");
            body.innerHTML = `<dl class="kg-dl"><dt>${T("evidence.file")}</dt><dd class="kg-mono">${esc(file)}</dd>
                <dt>${T("evidence.line")}</dt><dd class="kg-mono">${esc(line)}</dd></dl>
                <p class="kg-note">${T("evidence.missing")}</p><p class="kg-muted kg-small">${esc(msg)}</p>`;
            return;
        }
        /* Which columns to highlight: the caller passes the column names of the fact (cite);
           without them, Status rows highlight the alarm fields and SCADA rows the timestamp. The
           timestamp column is always added for SCADA so the value can be placed in time.
           高亮哪些列：调用方通过 cite 传入事实所在的列名；没有传入时，Status 行高亮告警字段，SCADA 行
           高亮时间戳。SCADA 行总会加上时间戳列，便于把数值对应到时间。 */
        const header = ev.header || [];
        const isStatus = file.startsWith("Status");
        const isScada = file.startsWith("Turbine_Data");
        let cited = (cite || "").split("|").map((s) => s.trim()).filter(Boolean);
        if (!cited.length) cited = isStatus ? ["Timestamp start", "Timestamp end", "Status", "Code", "Message"]
            : isScada ? ["Date and time"] : header.slice();
        if (isScada && !cited.includes("Date and time")) cited.unshift("Date and time");
        const row = (i) => `<tr class="${cited.includes(header[i]) ? "is-cited" : ""}"><td>${i + 1} (${colLetter(i + 1)})</td>
            <td>${esc(header[i] ?? "")}</td><td class="kg-mono">${esc(ev.values[i] ?? "")}</td></tr>`;
        const citedIdx = header.map((h, i) => (cited.includes(h) ? i : -1)).filter((i) => i >= 0);
        body.innerHTML = `
            <dl class="kg-dl">
                <dt>${T("evidence.file")}</dt><dd class="kg-mono">${esc(ev.file)}</dd>
                <dt>${T("evidence.line")}</dt><dd class="kg-mono">${ev.line} <span class="kg-muted">(${T("evidence.header")} ${ev.header_line})</span></dd>
            </dl>
            <h4>${T("evidence.cited")}</h4>
            <table class="kg-table kg-table-tight"><thead><tr><th>${T("evidence.column")}</th><th>${T("evidence.name")}</th><th>${T("evidence.value")}</th></tr></thead>
            <tbody>${citedIdx.map(row).join("")}</tbody></table>
            <p class="kg-muted kg-small">${T("evidence.hint")} ${citedIdx.length ? `→ ${citedIdx.map((i) => colLetter(i + 1) + ev.line).join(", ")}` : ""}</p>
            <details><summary>${T("evidence.all")} (${ev.values.length})</summary>
                <table class="kg-table kg-table-tight"><tbody>${ev.values.map((_, i) => row(i)).join("")}</tbody></table></details>
            <h4>${T("evidence.raw")}</h4><pre class="kg-raw">${esc(ev.raw)}</pre>`;
    }
    document.addEventListener("click", (e) => {
        const b = e.target.closest(".kg-src");
        if (b) { openEvidence(b.dataset.file, b.dataset.line, b.dataset.cite, b); return; }
        if (e.target.id === "evidenceClose" || e.target.id === "evidenceOverlay") closeDrawer();
    });
    document.addEventListener("keydown", (e) => {
        const drawer = document.getElementById("evidenceDrawer");
        if (!drawer.classList.contains("is-open")) return;
        if (e.key === "Escape") { closeDrawer(); return; }
        if (e.key === "Tab") {             /* keep Tab inside the open drawer / 抽屉打开时将 Tab 焦点限制在其中。 */
            const f = [...drawer.querySelectorAll("button, summary, a[href], [tabindex]:not([tabindex='-1'])")].filter((x) => x.offsetParent !== null);
            if (!f.length) return;
            if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
            else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
        }
    });

    /* ---------------------------------------------------------- tables / 表格 */
    /* columns: [{key, label (i18n key or text), render(row) -> html, num: bool}] / 列定义包含字段键、翻译键或标题、行渲染函数和数值标记。 */
    /* table(el, columns, rows, {limit, empty}): plain HTML table, at most `limit` rows with a
       "showing N of M" note (the full result is still in the API response and CSV).
       table(el, 列定义, 行, {limit, empty})：普通 HTML 表格，最多显示 limit 行，并注明“显示 N 行，共 M 行”
       （完整结果仍在 API 响应和 CSV 中）。 */
    function table(el, columns, rows, { limit = 200, empty = "q.empty" } = {}) {
        if (!rows.length) { el.innerHTML = `<p class="kg-muted">${T(empty)}</p>`; return; }
        const shown = rows.slice(0, limit);
        const head = columns.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.labelText ?? T(c.label))}</th>`).join("");
        const body = shown.map((r) => `<tr>${columns.map((c) => `<td class="${c.num ? "num" : ""}">${c.render ? c.render(r) : (c.num ? fmt(r[c.key]) : esc(r[c.key]))}</td>`).join("")}</tr>`).join("");
        const more = rows.length > limit ? `<p class="kg-muted kg-small">${T("common.showing")} ${limit} ${T("common.rows")}, ${T("common.of")} ${rows.length}.</p>` : "";
        el.innerHTML = `<div class="kg-table-wrap"><table class="kg-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
    }

    /* ---------------------------------------------------------- query path diagram / 查询路径图 */
    /* nodes: [{type, id, count}], arrows: [{from, to, rel}] in stored edge direction, start: index / 节点包含类型、标识符和计数；箭头按存储方向绘制，并记录查询起点。 */
    function pathDiagram(el, nodes, arrows, start) {
        const L = window.kgI18n;
        const cells = [];
        nodes.forEach((n, i) => {
            cells.push(`<div class="kg-path-node ${i === start ? "is-start" : ""}">
                ${i === start ? `<span class="kg-path-start">${T("q.start")}</span>` : ""}
                <strong>${esc(n.type)}</strong><span class="kg-muted kg-small">${esc(L.zhOnly(n.type) !== n.type ? L.zhOnly(n.type) : "")}</span>
                <code>${esc(n.id)}</code><em>${esc(n.count ?? "")}</em></div>`);
            if (i < nodes.length - 1) {
                const a = arrows.find((x) => (x.from === i && x.to === i + 1) || (x.from === i + 1 && x.to === i));
                cells.push(`<div class="kg-path-edge"><span>${esc(a ? a.rel : "")}</span><b>${a && a.from > a.to ? "←" : "→"}</b></div>`);
            }
        });
        el.innerHTML = `<div class="kg-path">${cells.join("")}</div>`;
    }

    /* ---------------------------------------------------------- charts / 图表 */
    /* One fixed colour per signal index, so the same signal has the same colour on every chart.
       每个信号序号对应固定颜色，同一信号在所有图表中颜色一致。 */
    const COLORS = ["#38BDF8", "#F59E0B", "#10B981", "#EF4444", "#A78BFA", "#F472B6", "#94A3B8", "#FACC15", "#2DD4BF", "#FB923C", "#60A5FA", "#C084FC", "#4ADE80"];
    function chart(el) {
        const c = echarts.init(el, null, { renderer: "canvas" });
        window.addEventListener("resize", () => c.resize());
        return c;
    }
    const axis = { axisLine: { lineStyle: { color: "#334155" } }, axisLabel: { color: "#94A3B8" }, splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)" } } };
    const baseOption = () => ({ color: COLORS, textStyle: { color: "#CBD5E1" }, tooltip: { trigger: "axis", backgroundColor: "#0E1424", borderColor: "#334155", textStyle: { color: "#F8FAFC" } },
        legend: { textStyle: { color: "#CBD5E1" }, type: "scroll" }, grid: { left: 56, right: 24, top: 40, bottom: 40, containLabel: true } });

    /* Small multiples on one UTC time axis. rows: [{time: "YYYY-MM-DD hh:mm:ss", ...}] (10-minute
       SCADA stamps); series: [{label, value(row)}]; alarm: exact alarm start "YYYY-MM-DD hh:mm:ss" or null.
       Missing 10-minute stamps and missing values are drawn as gaps, the alarm line is placed at its
       exact time (between two samples), and all charts share one cursor.
       band: optional {start, end} from the Q3 API (alarm_interval): the 10-minute SCADA row that
       contains the alarm, read as [start, end) UTC under the interval-start assumption of
       kelmarsh_kg/data/dataset_meta.json. It is shaded on every chart, and the cursor label then
       shows each stamp as its interval (08:30–08:40 UTC).
       band：可选的 {start, end}，来自 Q3 接口的 alarm_interval：按 kelmarsh_kg/data/dataset_meta.json 的
       区间起点假设，包含告警的 10 分钟 SCADA 行代表 [start, end) UTC。每张子图都为它画浅色背景，
       光标标签也会把每个时间戳显示为它的区间（08:30–08:40 UTC）。
       events: optional window alarms from the Q3 API (window_events). They are drawn as an extra
       chart on top: one lane per alarm code (in order of first appearance), one bar per alarm from
       its start to its end (at least 3 px wide, since most warnings last 2 s), red for Stop and amber
       for Warning; the selected alarm is outlined, alarms running past the window end show "→ end".
       Alarms of the same second keep separate bars. onPick(event_id) is called on a bar click.
       The timeline shows order and overlap only, not cause.
       events：可选的窗口内告警，来自 Q3 接口的 window_events。它们画在最上方的一张额外子图里：每个告警
       代码一行（按首次出现的顺序），每条告警一根从开始到结束的横条（至少 3 像素宽，因为大多数警告只持续
       2 秒），Stop 为红色、Warning 为琥珀色；所选告警加描边，持续到时间窗之后的告警标出“→ 结束时间”。
       同一秒的告警各自一根横条。点击横条时调用 onPick(event_id)。时间线只表示先后和重叠，不表示因果。
       All charts use a fixed left margin (no containLabel) so the timeline and the signal charts share
       the same x positions. / 所有子图使用固定的左边距（不用 containLabel），时间线与信号子图的横坐标位置一致。
       各信号子图共享 UTC 时间轴；SCADA 每 10 分钟一个时间点，缺失处断开，并标注告警的精确开始时间
       （落在两个采样点之间），所有子图共用一条光标。

       Why a time axis and not a category axis: the alarm starts at 08:33:07, between the 08:30 and
       08:40 samples. On a category axis it could only be drawn on a sample; on a time axis it sits
       at its true position, and a missing sample leaves a visible hole instead of squeezing the line.
       Why UTC everywhere: the data is UTC (Greenbyte header), so useUTC and toISOString keep the
       browser's own time zone out of the picture.
       为什么用时间轴而不是类目轴：告警开始于 08:33:07，位于 08:30 和 08:40 两个采样点之间。类目轴只能把它
       画在某个采样点上；时间轴能画在真实位置，缺少的采样点也会留下可见的空档，而不是把折线挤在一起。
       为什么处处用 UTC：数据本身是 UTC（Greenbyte 文件头），useUTC 和 toISOString 让浏览器所在时区不影响显示。 */
    const utcMs = (t) => Date.parse(t.replace(" ", "T") + "Z");
    const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
    let chartGroup = 0;
    function timeCharts(el, rows, series, alarm, { height = 165, firstHeight = null, band = null, events = null, selected = null, onPick = null } = {}) {
        const group = `kgTime${++chartGroup}`;
        const STEP = 600000;
        /* Build the full 10-minute grid from the first to the last stamp; a stamp with no row
           becomes null, and connectNulls:false draws it as a gap.
           从第一个到最后一个时间戳建立完整的 10 分钟网格；没有数据行的时刻为 null，
           connectNulls:false 把它画成断开。 */
        const stamps = rows.map((r) => utcMs(r.time));
        const lo = Math.min(...stamps), hi = Math.max(...stamps);
        const byMs = new Map(rows.map((r) => [utcMs(r.time), r]));
        const full = [];
        for (let t = lo; t <= hi; t += STEP) full.push(t);
        const alarmMs = alarm ? utcMs(alarm) : null;
        const bandLo = band && band.start ? utcMs(band.start) : null;
        const bandHi = band && band.end ? utcMs(band.end) : null;
        const stampLabel = (ms) => (bandLo !== null ? `${hhmm(ms)}–${hhmm(ms + STEP)} UTC` : `${hhmm(ms)} UTC`);
        const lanes = events && events.length ? [...new Set(events.map((e) => String(e.code)))] : [];
        const laneH = lanes.length ? lanes.length * 18 + 46 : 0;
        el.innerHTML = (lanes.length ? `<div class="kg-chart kg-timeline" style="height:${laneH}px" id="${group}_tl"></div>` : "") +
            series.map((_, i) => `<div class="kg-chart" style="height:${i === 0 && firstHeight ? firstHeight : height}px" id="${group}_${i}"></div>`).join("");
        const charts = series.map((s, i) => {
            const ch = chart(document.getElementById(`${group}_${i}`));
            ch.group = group;
            const data = full.map((t) => [t, byMs.has(t) ? (s.value(byMs.get(t)) ?? null) : null]);
            ch.setOption({
                ...baseOption(), useUTC: true, legend: { show: false },
                grid: { left: 64, right: 24, top: i === 0 && alarmMs !== null && !lanes.length ? 46 : 26, bottom: 24, containLabel: false },
                title: { text: s.title || s.label, textStyle: { color: "#CBD5E1", fontSize: 12 }, left: 4, top: 0 },
                tooltip: { ...baseOption().tooltip, valueFormatter: (v) => (v === null || v === undefined ? "–" : fmt(v)),
                    axisPointer: { type: "line", label: { formatter: (p) => stampLabel(p.value) } } },
                xAxis: { type: "time", min: lo, max: hi, ...axis, splitNumber: el.clientWidth < 560 ? 4 : 8,
                    axisLabel: { ...axis.axisLabel, formatter: (v) => hhmm(v), hideOverlap: true } },
                yAxis: { type: "value", scale: true, ...axis },
                series: [{ type: "line", data, connectNulls: false, symbolSize: 5, lineStyle: { width: 2 },
                    markLine: alarmMs !== null && alarmMs >= lo - STEP && alarmMs <= hi + STEP ? {
                        symbol: "none", silent: true, lineStyle: { color: "#EF4444", type: "dashed" },
                        label: i === 0 && !lanes.length ? { formatter: `${alarm.slice(11)} UTC`, color: "#f6a5a3", fontSize: 11 } : { show: false },
                        data: [{ xAxis: alarmMs }] } : undefined,
                    markArea: bandLo !== null && bandHi !== null ? {
                        silent: true, itemStyle: { color: "rgba(239, 68, 68, 0.10)" },
                        label: i === 0 ? { show: true, position: "insideBottomLeft", formatter: T("chart.alarmRow"), color: "#94A3B8", fontSize: 10 } : { show: false },
                        data: [[{ xAxis: bandLo }, { xAxis: bandHi }]] } : undefined }],
                color: [COLORS[i % COLORS.length]],
            }, true);
            return ch;
        });
        if (lanes.length) charts.unshift(alarmTimeline(document.getElementById(`${group}_tl`), group, events, lanes, lo, hi, alarm, selected, onPick));
        /* echarts.connect links the charts of this group: hovering one shows the same time on all.
           echarts.connect 把同组图表联动：悬停一张图，所有图显示同一时刻。 */
        if (window.echarts && charts.length > 1) window.echarts.connect(group);
        return charts;
    }

    /* alarmTimeline: the window-alarm chart drawn on top of timeCharts (see "events" above). The
       selected alarm's start time is written above the dashed line here, since this is the top chart.
       alarmTimeline：画在 timeCharts 最上方的窗口内告警子图（见上文 events 的说明）。它是最上面的一张图，
       因此所选告警的开始时间标在这里的虚线上方。 */
    function alarmTimeline(node, group, events, lanes, lo, hi, alarm, selected, onPick) {
        const ch = chart(node);
        ch.group = group;
        const alarmMs = alarm ? utcMs(alarm) : null;
        const data = events.map((e, k) => [Math.max(utcMs(e.start), lo), Math.min(utcMs(e.end), hi), lanes.indexOf(String(e.code)), k]);
        const fill = (e) => (e.status === "Stop" ? "#EF4444" : "#F59E0B");
        ch.setOption({
            ...baseOption(), useUTC: true, legend: { show: false },
            title: { text: T("chart.alarmLanes"), textStyle: { color: "#CBD5E1", fontSize: 12 }, left: 4, top: 0 },
            grid: { left: 64, right: 24, top: 40, bottom: 8, containLabel: false },
            tooltip: { ...baseOption().tooltip, trigger: "item", formatter: (p) => {
                const e = events[p.value[3]];
                return `${esc(e.event_id)}<br>${esc(e.status)} · ${esc(e.code)} ${esc(e.message)}<br>${esc(e.start)} – ${esc(e.end)} UTC<br>Status line ${esc(e.source_line)}`;
            } },
            xAxis: { type: "time", min: lo, max: hi, ...axis, axisLabel: { show: false }, splitLine: { show: false } },
            yAxis: { type: "category", data: lanes, inverse: true, ...axis, axisTick: { show: false }, splitLine: { show: false } },
            series: [{ type: "custom", data, encode: { x: [0, 1], y: 2 }, clip: false,
                renderItem: (params, api) => {
                    const e = events[api.value(3)];
                    const a = api.coord([api.value(0), api.value(2)]), b = api.coord([api.value(1), api.value(2)]);
                    const h = api.size([0, 1])[1] * 0.6;
                    const w = Math.max(b[0] - a[0], 3);
                    const on = e.event_id === selected;
                    const kids = [{ type: "rect", shape: { x: a[0], y: a[1] - h / 2, width: w, height: h },
                        style: { fill: fill(e), stroke: on ? "#F8FAFC" : null, lineWidth: on ? 2 : 0, opacity: on ? 1 : 0.85 } }];
                    if (utcMs(e.end) > hi) kids.push({ type: "text", style: { text: `→ ${e.end.slice(5, 16)}`, x: b[0] - 4, y: a[1],
                        align: "right", verticalAlign: "middle", fill: "#0B1020", fontSize: 10, fontWeight: 600 } });
                    return { type: "group", children: kids };
                },
                markLine: alarmMs !== null ? { symbol: "none", silent: true, lineStyle: { color: "#EF4444", type: "dashed" },
                    label: { formatter: `${alarm.slice(11)} UTC`, color: "#f6a5a3", fontSize: 11 }, data: [{ xAxis: alarmMs }] } : undefined }],
        }, true);
        if (onPick) ch.on("click", (p) => { if (p.seriesType === "custom") onPick(events[p.value[3]].event_id); });
        return ch;
    }

    window.kg = { api, esc, fmt, sourceButton, openEvidence, table, pathDiagram, chart, axis, baseOption, COLORS, colLetter, T, timeCharts };
})();
