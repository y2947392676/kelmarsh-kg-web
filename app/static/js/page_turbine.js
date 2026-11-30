/* Turbine page: 3D model, the components of the graph with their signals, alarm calendar, the
   turbine's alarms and the signals around a selected alarm (Q3).
   风机页：3D 模型、图谱中的部件及其信号、告警日历、该风机的告警，以及选中告警前后的信号（Q3）。 */
import { initTurbine3D } from "/static/js/turbine3d_app.js?v=2";

const { api, fmt, esc, sourceButton, table, chart, axis, baseOption, T, COLORS, timeCharts } = window.kg;
const L = window.kgI18n;
const N = window.KG_TURBINE;

/* 3D part (alias from the viewer) -> components in the graph: components whose id contains the
   part name (e.g. generator -> generator, generator_bearing), plus parts named differently in the model.
   将三维查看器的部件别名映射到图谱部件，包括名称匹配和模型异名。
   The 3D model has its own part names (aliases); the graph has 7 components. The mapping is by
   name ("generator" -> component:generator and component:generator_bearing); PART_EXTRA covers
   the parts whose 3D name differs from the graph name. A part with no match shows a message
   instead of empty charts.
   3D 模型有自己的部件名称（别名），图谱中有 7 个部件。按名称对应（"generator" -> component:generator
   和 component:generator_bearing）；PART_EXTRA 处理 3D 名称与图谱名称不同的部件。没有对应部件时
   显示提示，而不是空白图表。 */
const PART_EXTRA = { shaft: ["component:drivetrain", "component:rotor_bearing"], oilcool: ["component:gearbox"] };
const partComponents = (alias) => {
    if (!alias || alias === "unknown") return [];
    const ids = components.map((c) => c.id).filter((id) => id.split(":")[1].split("_").includes(alias));
    return [...new Set([...ids, ...(PART_EXTRA[alias] || [])])].filter((id) => compById[id]);
};

const [turbines, components, signals, days, events, meta] = await Promise.all([
    api("turbines"), api("components"), api("signals", { turbine: N }), api(`alarm-days/${N}`), api("events", { turbine: N }), api("meta")]);
const turbine = turbines.find((t) => t.number === N);
const compById = Object.fromEntries(components.map((c) => [c.id, c]));
const sigById = Object.fromEntries(signals.map((s) => [s.id, s]));

const state = { part: null, partLabel: null, status: "", day: "", event: null, window: null };
const DEFAULT_SIGNALS = ["Drive train acceleration (mm/ss)", "Rotor speed (RPM)", "Power (kW)", "Wind speed (m/s)"];

/* ---------- header / 页面标题 */
function renderHeader() {
    document.getElementById("turbineMeta").textContent =
        `${turbine.model} · ${fmt(turbine.events)} ${T("ov.events")} (Stop ${turbine.stop}, Warning ${turbine.warning}) · ${turbine.alarm_days} ${T("ov.alarmDays")}`;
}

/* ---------- 3D viewer / 三维查看器 */
initTurbine3D(document.getElementById("viewer3d"), {
    name: turbine.name,
    onPartSelect: (alias, label) => { state.part = alias; state.partLabel = label; renderPart(); renderWindow(); },
});

function partSignalColumns() {
    const comps = partComponents(state.part);
    return comps.flatMap((c) => (compById[c]?.signals || []).map((s) => `${s.name} (${s.unit})`));
}

/* renderPart: the part picked in the 3D model (alias and its Chinese name) and, for each matching graph
   component (see partComponents), its signals with this turbine's observation count and the manual-table
   source line. Nothing picked -> the hint is shown; a part with no component -> the "no signal" note.
   renderPart：显示在 3D 模型中选中的部件（别名及中文名），并对每个匹配的图谱部件（见 partComponents）列出其信号、
   本风机的观测数和人工映射表来源行。未选择时显示提示；部件没有对应图谱部件时显示“没有对应信号”的说明。 */
function renderPart() {
    const name = document.getElementById("partName");
    const box = document.getElementById("partSignals");
    const hint = document.getElementById("partHint");
    if (!state.part) { name.textContent = "–"; box.innerHTML = ""; hint.hidden = false; return; }
    hint.hidden = true;
    name.textContent = L.lang() === "zh" ? `${state.partLabel} · ${({ rotor: "转子", shaft: "主轴", gearbox: "齿轮箱", oilcool: "油冷装置", generator: "发电机", pitch: "变桨系统", yaw: "偏航电机", fancool: "风冷装置", control: "控制柜" })[state.part] || "未知部件"}` : state.partLabel;
    const comps = partComponents(state.part);
    if (!comps.length) { box.innerHTML = `<p class="kg-note">${T("tb.noSignal")}</p>`; return; }
    box.innerHTML = comps.map((cid) => {
        const c = compById[cid];
        return `<h4 style="margin:10px 0 6px"><code>${esc(cid)}</code> ${esc(L.zhOnly(cid) !== cid ? L.zhOnly(cid) : "")}</h4>
            <div class="kg-part-list">${c.signals.map((s) => {
                const sig = sigById[s.id];
                return `<div><span>${esc(L.label(s.name))} <span class="kg-muted">(${esc(s.unit)})</span></span>
                    <span class="kg-small kg-muted">${fmt(sig?.observations)} · ${sourceButton(s.source_file, s.source_line)}</span></div>`;
            }).join("")}</div>`;
    }).join("");
}

/* ---------- calendar of alarm days / 告警日期日历 */
const cal = chart(document.getElementById("calendarChart"));
function renderCalendar() {
    /* one calendar row per year that has loaded alarm days (years come from the graph) / 根据图谱，为每个有已加载告警日的年份显示一行。 */
    const loaded = days.filter((d) => d.loaded);
    const years = [...new Set(loaded.map((d) => d.day.slice(0, 4)))].sort();
    const el = document.getElementById("calendarChart");
    el.style.height = `${Math.max(1, years.length) * 140 + 25}px`;
    cal.resize();
    const max = Math.max(1, ...loaded.map((d) => d.stop + d.warning));
    cal.setOption({
        tooltip: { formatter: (p) => `${p.value[0]}: ${p.value[1]} ${T("ov.events")}` },
        visualMap: { min: 1, max, show: false, inRange: { color: ["#1e3a5f", "#38BDF8", "#F59E0B", "#EF4444"] } },
        calendar: years.map((y, i) => ({ range: y, cellSize: ["auto", 14], top: 24 + i * 140, left: 44, right: 10,
            itemStyle: { color: "#0A0F1D", borderColor: "#121B30" }, splitLine: { lineStyle: { color: "#334155" } },
            dayLabel: { color: "#64748B", fontSize: 9 }, monthLabel: { color: "#94A3B8" }, yearLabel: { show: true, color: "#94A3B8", margin: 24 } })),
        series: years.map((y, i) => ({ type: "heatmap", coordinateSystem: "calendar", calendarIndex: i,
            data: loaded.filter((d) => d.day.startsWith(y)).map((d) => [d.day, d.stop + d.warning]) })),
    }, true);
}
cal.on("click", (p) => { state.day = state.day === p.value[0] ? "" : p.value[0]; renderEvents(); });

/* ---------- events / 事件 */
document.getElementById("statusFilter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-status]");
    if (b) { state.status = b.dataset.status; renderEvents(); }
    if (e.target.id === "dayFilter") { state.day = ""; renderEvents(); }
});
/* renderEvents: the turbine's alarms, filtered by status chip and by the day clicked in the calendar
   (click the day again or the day chip to clear). Rows keep the Status source button; a row click
   runs Q3 for that event id. The alarms open since 2020 are marked "(2020)".
   renderEvents：本风机的告警，按状态按钮和日历中点击的日期筛选（再次点击该日期或日期标签即清除）。每行保留 Status
   来源按钮；点击行会按该事件 ID 运行 Q3。从 2020 年持续下来的告警标注 “(2020)”。 */
function renderEvents() {
    document.querySelectorAll("#statusFilter [data-status]").forEach((b) => b.classList.toggle("is-active", b.dataset.status === state.status));
    const dayChip = document.getElementById("dayFilter");
    dayChip.hidden = !state.day; dayChip.textContent = `${state.day} ×`;
    const rows = events.filter((e) => (!state.status || e.status === state.status) && (!state.day || e.start.startsWith(state.day)));
    document.getElementById("eventCount").textContent = `${rows.length}`;
    table(document.getElementById("eventTable"), [
        { labelText: T("tb.start"), render: (e) => `${esc(e.start)}${e.starts_in_scope === false ? ` <span class="kg-muted kg-small">(2020)</span>` : ""}` },
        { labelText: T("tb.status"), render: (e) => `<span class="kg-status ${esc(e.status)}">${esc(e.status)}</span>` },
        { labelText: T("tb.code"), render: (e) => esc(e.code) },
        { labelText: T("tb.message"), render: (e) => esc(e.message) },
        { labelText: T("q.evidence"), render: (e) => sourceButton(e.source_file, e.source_line, "Timestamp start|Timestamp end|Status|Code|Message") }], rows, { limit: 400 });
    const trs = document.querySelectorAll("#eventTable tbody tr");
    trs.forEach((tr, i) => {
        tr.classList.toggle("is-selected", state.event && rows[i].event_id === state.event.event_id);
        tr.addEventListener("click", (ev) => { if (!ev.target.closest(".kg-src")) selectEvent(rows[i]); });
    });
}

/* selectEvent: Q3 by event_id for the clicked alarm. A slower answer for an older click is ignored
   (state.event !== e), so the charts always belong to the selected row.
   selectEvent：按 event_id 为点击的告警运行 Q3。旧点击的较慢响应会被忽略（state.event !== e），
   图表始终对应当前选中的行。 */
async function selectEvent(e) {
    state.event = e;
    renderEvents();
    state.window = null;
    renderWindow();
    try {
        const w = await api("query/q3", { event_id: e.event_id, turbine: N, event_start: e.start }, { quiet: true });
        if (state.event === e) { state.window = w; renderWindow(); }     /* ignore answers for an older selection / 忽略过时选择对应的响应。 */
    } catch (err) {
        document.getElementById("windowNote").textContent = `${err.status || ""} ${err.message}`;
    }
}

/* ---------- signals around the selected alarm (query Q3) / 选中告警前后的信号，通过 Q3 查询。 */
function renderWindow() {
    const note = document.getElementById("windowNote");
    const charts = document.getElementById("windowCharts");
    const tableEl = document.getElementById("windowTable");
    if (!state.window) { note.textContent = state.event ? "…" : ""; charts.innerHTML = ""; tableEl.innerHTML = ""; return; }
    const w = state.window;
    note.textContent = `${w.note} ${T("tb.timeAssoc")}`;
    charts.innerHTML = ""; tableEl.innerHTML = "";
    if (!w.rows.length) return;
    const sigCols = w.columns.filter((c) => c !== "time" && c !== "scada_source_line");
    const fromPart = partSignalColumns().filter((c) => sigCols.includes(c));
    const shown = fromPart.length ? fromPart : DEFAULT_SIGNALS.filter((c) => sigCols.includes(c));
    timeCharts(charts, w.rows, shown.map((col) => {
        const name = col.replace(/ \([^)]*\)$/, "");
        return { label: col, title: L.label(name) + col.slice(name.length), value: (r) => r[col] };
    }), w.event_start, { height: 160, band: w.alarm_interval, events: w.window_events, selected: w.event_id });
    table(tableEl, [
        { key: "time", labelText: "time" },
        { labelText: T("q.evidence"), render: (r) => sourceButton(turbine.source_file, r.scada_source_line, shown.join("|")) },
        ...shown.map((c) => ({ labelText: c, num: true, render: (r) => fmt(r[c]) }))], w.rows);
}

function renderAll() { renderHeader(); renderPart(); renderCalendar(); renderEvents(); renderWindow(); }
renderAll();
L.onChange(renderAll);

/* start with the default Q3 alarm of the graph when it is on this turbine, otherwise the first alarm in scope / 当前风机包含图谱的默认 Q3 告警时先选它，否则选数据范围内的首个告警。 */
const first = (meta.defaults.q3.turbine === N && events.find((e) => e.event_id === meta.defaults.q3.event_id))
    || events.find((e) => e.starts_in_scope !== false);
if (first) selectEvent(first);
