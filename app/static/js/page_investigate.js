/* Alarm investigation: alarm ledger (left) and the selected alarm (right): what happened, the signals
   around it (Q3, SPARQL on the RDF graph), the values with their SCADA rows and its place in the graph.
   The selection, window, signals and filters live in the address (#event=...), so a link or a
   reload reopens the same view.
   左侧列出告警，右侧展示选中事件、Q3 信号、来源行和图中位置。筛选、窗口和信号选择写入地址，
   分享链接或刷新页面都会打开同一个视图。

   Data flow / 数据流：
     start     GET meta + events (all 547 alarms) + signals, once; filtering is done in the browser
     select    an alarm id -> state.event -> address -> GET query/q3?event_id=...&before_min&after_min
     answer    rows (one per 10-minute SCADA stamp) -> one-line summary, charts, value table, graph path
     evidence  every value row and the alarm itself carry a source button -> drawer with the CSV line
     启动：一次性获取 meta、全部 547 条告警和信号；筛选在浏览器中完成；
     选择：告警 ID -> state.event -> 地址 -> GET query/q3?event_id=...&before_min&after_min；
     返回：结果行（每个 10 分钟 SCADA 时刻一行）-> 一句话摘要、图表、数值表、图谱路径；
     证据：每一行数值和告警本身都有来源按钮 -> 抽屉中显示 CSV 原行。

   Why the alarm is identified by event_id everywhere: two alarms can start in the same second
   (Kelmarsh 6, 2021-02-05 08:40:36, L863 and L864); the id keeps them apart in the list, in the
   address and in the Q3 request.
   为什么处处用 event_id 标识告警：两条告警可能在同一秒开始（Kelmarsh 6，2021-02-05 08:40:36，
   L863 和 L864）；用 ID 才能在列表、地址和 Q3 请求中把它们区分开。 */
(async () => {
    const { api, fmt, esc, sourceButton, table, pathDiagram, T, timeCharts, COLORS } = window.kg;
    const L = window.kgI18n;
    const tf = (key, vars) => T(key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");

    const [meta, events, signals] = await Promise.all([api("meta"), api("events"), api("signals")]);
    const byId = new Map(events.map((e) => [e.event_id, e]));
    const scadaFile = Object.fromEntries(meta.turbines.map((t) => [t.name, t.source_file]));
    const SIGNAL_COLS = signals.map((s) => `${s.name} (${s.unit})`).sort();
    const DEFAULT_SIGNALS = ["Drive train acceleration (mm/ss)", "Rotor speed (RPM)", "Power (kW)", "Wind speed (m/s)"];
    const STATUS_CITE = "Timestamp start|Timestamp end|Duration|Status|Code|Message";
    const PHONE = () => window.matchMedia("(max-width: 860px)").matches;

    /* Lookup tables built once: how often each code occurs per turbine (shown in the header) and
       which alarms share a start second (offered as "same second" buttons).
       一次性建立的查找表：每个代码在各风机出现的次数（显示在标题区），以及哪些告警在同一秒开始
       （以“同一秒开始”按钮提供切换）。 */
    const codeCount = {};
    const sameSecond = {};
    events.forEach((e) => {
        ((codeCount[e.code] ||= {})[e.turbine] = (codeCount[e.code][e.turbine] || 0) + 1);
        (sameSecond[`${e.turbine}|${e.start}`] ||= []).push(e);
    });

    /* ---------------------------------------------------------- state <-> address / 页面状态与地址同步 */
    /* state is the single source of truth for the page. readHash() fills it from the address,
       writeHash() writes it back with history.replaceState (no new history entry per click).
       Only values that differ from the defaults are written, so links stay short. Unknown event
       ids or signal names in a pasted link are ignored instead of breaking the page.
       state.token counts Q3 requests: see loadWindow.
       state 是页面唯一的状态来源。readHash() 从地址读入，writeHash() 用 history.replaceState 写回
       （每次点击不新增历史记录）。只写与默认值不同的项，链接保持简短。粘贴的链接中若有不存在的事件 ID
       或信号名，会被忽略而不会让页面出错。state.token 用于统计 Q3 请求，见 loadWindow。 */
    const FILTERS = ["turbine", "status", "q", "from", "to"];
    const state = { turbine: "", status: "", q: "", from: "", to: "", desc: false, event: null, closedBy: null,
        before: 60, after: 30, signals: [...DEFAULT_SIGNALS], view: "all", window: null, token: 0 };
    function readHash() {
        const h = new URLSearchParams(location.hash.slice(1));
        for (const k of FILTERS) state[k] = h.get(k) || "";
        state.desc = h.get("sort") === "desc";
        state.before = Number(h.get("before")) || 60;
        state.after = Number(h.get("after")) || 30;
        state.signals = h.has("sig") ? h.get("sig").split("|").filter((c) => SIGNAL_COLS.includes(c)) : [...DEFAULT_SIGNALS];
        state.view = h.get("view") === "related" ? "related" : "all";
        state.event = h.has("event") && byId.has(h.get("event")) ? h.get("event") : null;
    }
    function writeHash() {
        const h = new URLSearchParams();
        if (state.event) h.set("event", state.event);
        for (const k of FILTERS) if (state[k]) h.set(k, state[k]);
        if (state.desc) h.set("sort", "desc");
        if (state.before !== 60) h.set("before", state.before);
        if (state.after !== 30) h.set("after", state.after);
        if (state.signals.join("|") !== DEFAULT_SIGNALS.join("|")) h.set("sig", state.signals.join("|"));
        if (state.view !== "all") h.set("view", state.view);
        history.replaceState(null, "", `${location.pathname}#${h.toString()}`);
    }
    readHash();

    /* ---------------------------------------------------------- filters / 筛选 */
    const form = document.getElementById("invFilters");
    function fillTurbines() {
        form.elements.turbine.innerHTML = `<option value="">${esc(T("inv.allTurbines"))}</option>` +
            meta.turbines.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join("");
    }
    function fillFilters() { for (const k of FILTERS) form.elements[k].value = state[k]; }
    fillTurbines(); fillFilters();
    /* matches(alarm): all filters at once. Dates are compared as "YYYY-MM-DD" text (sorts like
       time). The search box looks in code, message, event id and start time, so "6054", "Pitch"
       or "L842" all work.
       matches(告警)：一次检查全部筛选条件。日期按 "YYYY-MM-DD" 文本比较（字典序即时间顺序）。
       搜索框在代码、消息、事件 ID 和开始时间中查找，输入 "6054"、"Pitch" 或 "L842" 都可以。 */
    const matches = (e) => {
        const q = state.q.toLowerCase();
        return (!state.turbine || e.turbine === state.turbine) && (!state.status || e.status === state.status) &&
            (!state.from || e.start.slice(0, 10) >= state.from) && (!state.to || e.start.slice(0, 10) <= state.to) &&
            (!q || `${e.code} ${e.message} ${e.event_id} ${e.start}`.toLowerCase().includes(q));
    };
    function filtered() {
        const rows = events.filter(matches);
        rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.source_line - b.source_line));
        return state.desc ? rows.reverse() : rows;
    }
    /* A filter change that removes the open alarm closes it, so the detail never shows an alarm the
       ledger no longer lists. An alarm opened on purpose from outside the filter is marked instead.
       筛选后事件不再可见时关闭详情；从外部链接明确打开的筛选范围外事件会单独标记。
       Input is debounced by 150 ms so typing "6054" filters once, not four times.
       输入做 150 毫秒防抖，键入 "6054" 只筛选一次，而不是四次。 */
    function filtersChanged() {
        for (const k of FILTERS) state[k] = form.elements[k].value.trim();
        renderList();
        if (state.event && !matches(byId.get(state.event))) closeEvent("filtered");
        writeHash();
    }
    let timer;
    form.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(filtersChanged, 150); });
    form.addEventListener("submit", (e) => e.preventDefault());
    document.getElementById("invReset").addEventListener("click", clearFilters);
    function clearFilters() {
        for (const k of FILTERS) state[k] = "";
        fillFilters(); renderList();
        if (state.event) renderHead(); else renderDetail();
        writeHash();
    }
    document.getElementById("invSort").addEventListener("click", () => { state.desc = !state.desc; renderList(); writeHash(); });

    /* ---------------------------------------------------------- ledger / 告警台账 */
    const list = document.getElementById("invList");
    let shown = [];
    /* revealRow: scroll inside the ledger only (never the whole page) so the selected row is visible,
       centred when it was outside the visible part.
       revealRow：只在台账内部滚动（不滚动整页），让选中行可见；原本不可见时把它滚到中间。 */
    function revealRow(row) {
        if (!row) return;
        const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        if (top - 30 < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = Math.max(0, top - (list.clientHeight - row.offsetHeight) / 2);
        }
    }
    /* renderList: the filtered alarms as rows (start UTC, turbine, status, code, raw message). Order:
       start time, then Status line, so L863 comes before L864 in the same second; "sort" reverses it.
       The count shows "N / 547" when a filter is active. Messages are shown as in the Status file.
       renderList：把筛选后的告警渲染成行（UTC 开始时间、风机、状态、代码、告警原文）。顺序为开始时间、再按 Status
       行号，因此同一秒的 L863 排在 L864 之前；“排序”按钮可反转。有筛选时计数显示为 “N / 547”。消息按 Status 文件原文显示。 */
    function renderList() {
        shown = filtered();
        document.getElementById("invCount").textContent = shown.length === events.length
            ? tf("inv.countAll", { n: fmt(events.length) }) : tf("inv.count", { n: fmt(shown.length), total: fmt(events.length) });
        document.getElementById("invSort").textContent = T(state.desc ? "inv.sortDesc" : "inv.sortAsc");
        const cols = `<div class="inv-cols" aria-hidden="true"><span>${T("inv.colTime")}</span><span>${T("inv.colTurbine")}</span>
            <span>${T("inv.colStatus")}</span><span>${T("inv.colCode")}</span><span>${T("inv.colMessage")}</span></div>`;
        if (!shown.length) { list.innerHTML = cols + `<p class="inv-empty">${T("inv.noMatch")}</p>`; return; }
        list.innerHTML = cols + shown.map((e) => `
            <div class="inv-row ${e.event_id === state.event ? "is-selected" : ""}" role="option" id="row-${esc(e.event_id.replace(/:/g, "-"))}"
                 data-id="${esc(e.event_id)}" aria-selected="${e.event_id === state.event}">
                <span class="inv-time"><small>${esc(e.start.slice(0, 5))}</small>${esc(e.start.slice(5, 10))} ${esc(e.start.slice(11))}</span>
                <span class="inv-tb">${esc(e.turbine.replace("Kelmarsh ", "K"))}</span>
                <span class="kg-status ${esc(e.status)}">${esc(e.status)}</span>
                <span class="inv-code">${esc(e.code)}</span>
                <span class="inv-msg" title="${esc(e.message)}">${esc(e.message)}</span>
            </div>`).join("");
        revealRow(list.querySelector(".is-selected"));
    }
    list.addEventListener("click", (ev) => {
        const row = ev.target.closest(".inv-row");
        if (row) select(row.dataset.id, { reveal: PHONE() });
    });
    /* Keyboard: the ledger is a listbox; Up/Down select the previous/next visible alarm (and load its
       window), Enter jumps to the detail heading.
       键盘操作：台账是一个列表框；上/下方向键选中前一条/后一条可见告警（并载入其时间窗），Enter 跳到详情标题。 */
    list.addEventListener("keydown", (ev) => {
        if (!["ArrowDown", "ArrowUp", "Enter"].includes(ev.key)) return;
        ev.preventDefault();
        if (ev.key === "Enter") { if (state.event) { toDetail(); document.getElementById("invHead").querySelector("h1")?.focus({ preventScroll: true }); } return; }
        const i = shown.findIndex((e) => e.event_id === state.event);
        const next = shown[i < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1)))];
        if (next) select(next.event_id);
    });

    /* ---------------------------------------------------------- selection / 选择事件 */
    /* select(event id): the single entry point for opening an alarm (row click, keyboard, same-second
       button, address change). Unknown ids are ignored. It updates the address, the row state and the
       header at once, then requests Q3; on phones (reveal) it scrolls to the detail.
       select(事件 ID)：打开告警的唯一入口（点击行、键盘、同秒按钮、地址变化）。不存在的 ID 会被忽略。它同时更新
       地址、行状态和标题区，然后请求 Q3；在手机上（reveal）滚动到详情。 */
    function select(id, { reveal = false } = {}) {
        if (!byId.has(id)) return;
        state.event = id;
        state.closedBy = null;
        writeHash();
        list.querySelectorAll(".inv-row").forEach((r) => {
            const on = r.dataset.id === id;
            r.classList.toggle("is-selected", on);
            r.setAttribute("aria-selected", on);
            if (on) { revealRow(r); list.setAttribute("aria-activedescendant", r.id); }
        });
        renderDetail();
        const loaded = loadWindow();
        if (reveal) { toDetail(); loaded.then(toDetail); }
    }
    /* phone: put the alarm heading at the top of the screen; run again once the charts are in,
       because the page may have been too short to scroll that far before
       手机界面将告警标题滚到屏幕顶部；图表载入后再滚动一次，因为在此之前页面可能还不够长，滚不到那里。 */
    function toDetail() {
        const back = document.getElementById("invBack");      /* shown on phones only: keep the way back in view / 只在手机界面显示返回入口，滚动时也能回到台账。 */
        const head = back.offsetParent ? back : document.getElementById(state.event ? "invHead" : "invMessage");
        window.scrollTo({ top: Math.max(0, head.getBoundingClientRect().top + window.scrollY - 8), behavior: "instant" });
    }
    /* closeEvent(reason): clear the selection; reason "filtered" shows "the alarm is not in the
       filter result (N matches)". Increasing the token drops a Q3 answer that is still on its way.
       closeEvent(原因)：清除选择；原因为 "filtered" 时显示“当前告警不在筛选结果中（共 N 条）”。
       递增 token 会丢弃仍在途中的 Q3 响应。 */
    function closeEvent(reason) {
        state.event = null;
        state.closedBy = reason;
        state.window = null;
        state.token++;                 /* drop an answer that is still on its way / 取消仍在等待的响应。 */
        renderDetail();
    }
    document.getElementById("invBack").addEventListener("click", () => {
        document.querySelector(".inv-ledger").scrollIntoView({ behavior: "smooth", block: "start" });
        list.focus({ preventScroll: true });
    });

    /* ---------------------------------------------------------- detail: what happened / 详情中的事件信息 */
    /* Header of the selected alarm: code + message as the title, then turbine, UTC time span,
       event id and the Status line (source button), then the same-second alarms and how often
       this code occurs. "outside" = the alarm does not match the current filters (opened from a
       link or a same-second button); it is marked, with a button to clear the filters.
       选中告警的标题区：代码和消息作为标题，下面是风机、UTC 时间范围、事件 ID 和 Status 行（来源按钮），
       再下面是同一秒的其他告警和此代码出现的次数。“outside” 表示该告警不符合当前筛选条件
       （从链接或同秒按钮打开）；页面会标出这一点，并提供“清除筛选”按钮。 */
    function renderHead() {
        const e = byId.get(state.event);
        if (!e) return;
        const outside = !matches(e);
        const others = (sameSecond[`${e.turbine}|${e.start}`] || []).filter((x) => x.event_id !== e.event_id);
        const per = codeCount[e.code] || {};
        const total = Object.values(per).reduce((a, b) => a + b, 0);
        const end = e.end.slice(0, 10) === e.start.slice(0, 10) ? e.end.slice(11) : e.end;
        document.getElementById("invHead").innerHTML = `
            <div class="inv-head">
                <span class="kg-status ${esc(e.status)}">${esc(e.status)}</span>
                <h1 tabindex="-1"><span class="inv-codeno">${esc(e.code)}</span>${esc(e.message)}</h1>
                <div class="inv-actions"><button type="button" class="kg-textbtn" id="invCopy">${T("inv.copy")}</button></div>
            </div>
            ${outside ? `<div class="inv-outside" role="status">${T("inv.outside")}
                <button type="button" class="kg-textbtn" id="invClearFilters">${T("inv.reset")}</button></div>` : ""}
            <div class="inv-meta">
                <span><b>${T("inv.turbineLbl")}</b><a href="/turbine/${esc(e.turbine.split(" ").pop())}">${esc(e.turbine)}</a></span>
                <span><b>${T("inv.time")}</b><span class="mono">${esc(e.start)} – ${esc(end)} UTC</span>${e.duration ? `<span class="kg-muted"> · ${esc(e.duration)}</span>` : ""}${e.starts_in_scope === false ? `<span class="kg-muted"> ${T("inv.prevYear")}</span>` : ""}</span>
                <span><b>${T("inv.id")}</b><span class="mono">${esc(e.event_id)}</span></span>
                <span><b>${T("inv.source")}</b>${sourceButton(e.source_file, e.source_line, STATUS_CITE)}</span>
            </div>
            <div class="inv-related">
                ${others.length ? `<span>${T("inv.sameSecond")} ${others.map((o) =>
                    `<button type="button" class="kg-textbtn" data-goto="${esc(o.event_id)}">${esc(o.code)} ${esc(o.message)} · L${esc(o.source_line)}</button>`).join(", ")}</span>` : ""}
                <span>${esc(tf("inv.codeCount", { c: e.code, n: fmt(total), by: Object.entries(per).map(([t, n]) => `${t} ${n}`).join(", ") }))}
                    <button type="button" class="kg-textbtn" id="invOnlyCode">${T("inv.onlyCode")}</button></span>
            </div>`;
        document.querySelectorAll("#invHead [data-goto]").forEach((b) => b.addEventListener("click", () => select(b.dataset.goto)));
        document.getElementById("invClearFilters")?.addEventListener("click", clearFilters);
        document.getElementById("invOnlyCode").addEventListener("click", () => {
            Object.assign(state, { q: String(e.code), turbine: "", status: "", from: "", to: "" });
            fillFilters(); renderList(); renderHead(); writeHash();
        });
        document.getElementById("invCopy").addEventListener("click", async (ev) => {
            try { await navigator.clipboard.writeText(location.href); ev.target.textContent = T("inv.copied"); }
            catch { window.prompt(T("inv.copy"), location.href); }
        });
    }

    /* renderDetail: either a message (nothing selected / the selection was filtered out) or the
       full detail. closedBy tells which message to show.
       renderDetail：要么显示提示（未选择、或选择被筛选掉），要么显示完整详情；closedBy 决定显示哪条提示。 */
    function renderDetail() {
        const msg = document.getElementById("invMessage");
        const content = document.getElementById("invContent");
        if (!state.event) {
            content.hidden = true;
            msg.hidden = false;
            msg.innerHTML = state.closedBy === "filtered"
                ? `<strong>${T("inv.filteredOutTitle")}</strong>${tf("inv.filteredOut", { n: fmt(shown.length) })}`
                : `<strong>${T("inv.pickTitle")}</strong>${T("inv.pick")}`;
            return;
        }
        msg.hidden = true;
        content.hidden = false;
        renderHead();
        renderWindow();
        renderPath();
    }

    /* ---------------------------------------------------------- signals around the alarm / 告警前后的信号 */
    const windowForm = document.getElementById("invWindow");
    windowForm.elements.before.value = String(state.before);
    windowForm.elements.after.value = String(state.after);
    windowForm.addEventListener("change", () => {
        state.before = Number(windowForm.elements.before.value);
        state.after = Number(windowForm.elements.after.value);
        writeHash(); loadWindow();
    });
    document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { state.view = b.dataset.view; showView(); writeHash(); }));
    function showView() {
        document.querySelectorAll("[data-view]").forEach((b) => {
            b.classList.toggle("is-active", b.dataset.view === state.view);
            b.setAttribute("aria-selected", b.dataset.view === state.view);
        });
        document.querySelectorAll("[data-pane-view]").forEach((p) => { p.hidden = p.dataset.paneView !== state.view; });
        if (state.view === "all") renderWindow();
    }

    /* loadWindow: fetch Q3 for the selected alarm. Clicking quickly through the ledger sends
       several requests whose answers can arrive out of order; each request takes a new token and
       an answer is used only if its token is still the latest, so the charts never show the
       signals of an alarm that is no longer selected. Errors are shown in the summary line.
       loadWindow：为选中的告警获取 Q3。快速在台账中切换会发出多个请求，响应可能乱序到达；每个请求
       取一个新的 token，只有 token 仍是最新的响应才会被使用，图表因此不会显示已不再选中的告警的信号。
       出错时在摘要行显示错误信息。 */
    async function loadWindow() {
        const id = state.event;
        if (!id) return;
        const token = ++state.token;
        state.window = null;
        renderWindow(); renderPath();
        try {
            const w = await api("query/q3", { event_id: id, before_min: state.before, after_min: state.after }, { quiet: true });
            if (token !== state.token) return;
            state.window = w;
        } catch (err) {
            if (token !== state.token) return;
            document.getElementById("invSummaryLine").textContent = `${err.status || ""} ${err.message}`;
            return;
        }
        renderWindow(); renderPath();
    }

    const label = (c) => { const name = c.replace(/ \([^)]*\)$/, ""); return L.label(name) + c.slice(name.length); };
    const colour = (c) => COLORS[SIGNAL_COLS.indexOf(c) % COLORS.length];

    /* Signal picker: the chosen signals are shown as removable tags; the others are in a
       checkbox menu. After a change the menu is re-rendered, so focus is put back on the same
       checkbox (keyboard users can tick several in a row); Esc closes the menu.
       信号选择器：已选信号显示为可移除的标签，其余信号放在复选框菜单中。每次更改后菜单会重新渲染，
       因此把焦点放回同一个复选框（键盘用户可以连续勾选多个）；按 Esc 关闭菜单。 */
    function renderSignals(available) {
        const el = document.getElementById("invSignals");
        const chosen = state.signals.filter((c) => available.includes(c));
        el.innerHTML = chosen.map((c) => `<span class="inv-sig"><i style="background:${colour(c)}"></i>${esc(label(c))}
                <button type="button" data-remove="${esc(c)}" aria-label="${esc(T("inv.remove"))}: ${esc(c)}">×</button></span>`).join("") +
            `<details class="inv-picker"><summary>${tf("inv.addSignal", { n: available.length - chosen.length })}</summary>
                <div class="inv-picker-menu">${available.map((c) => `<label><input type="checkbox" value="${esc(c)}" ${chosen.includes(c) ? "checked" : ""}>
                    <i style="width:8px;height:8px;border-radius:1px;background:${colour(c)}"></i>${esc(label(c))}</label>`).join("")}</div></details>`;
        el.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", () => {
            state.signals = state.signals.filter((c) => c !== b.dataset.remove); writeHash(); renderWindow();
        }));
        el.querySelector(".inv-picker").addEventListener("change", (ev) => {
            const c = ev.target.value;
            state.signals = ev.target.checked ? [...state.signals, c] : state.signals.filter((x) => x !== c);
            state.signals.sort((a, b) => SIGNAL_COLS.indexOf(a) - SIGNAL_COLS.indexOf(b));
            writeHash(); renderWindow();
            const picker = document.querySelector("#invSignals .inv-picker");
            picker.open = true;
            [...picker.querySelectorAll("input")].find((i) => i.value === c)?.focus({ preventScroll: true });
        });
        el.querySelector(".inv-picker").addEventListener("keydown", (ev) => {
            if (ev.key !== "Escape") return;
            const picker = ev.currentTarget;
            if (!picker.open) return;
            ev.stopPropagation();
            picker.open = false;
            picker.querySelector("summary").focus();
        });
    }
    document.addEventListener("click", (ev) => {
        const p = document.querySelector("#invSignals .inv-picker[open]");
        if (p && ev.target.isConnected && !p.contains(ev.target)) p.open = false;   /* a re-rendered checkbox is detached / 重新渲染后旧复选框已脱离文档。 */
    });

    /* renderWindow: draws the Q3 answer. The one-line summary says window, number of stamps and
       signals; the server's full note is folded under "full note". No rows = the window has no
       observations (day not loaded or all values missing; the note says which). The value table
       has one source button per row that opens that SCADA line with the chosen columns highlighted.
       renderWindow：绘制 Q3 的结果。一句话摘要说明时间窗、时刻数和信号数；服务器给出的完整说明
       折叠在“完整说明”中。没有结果行表示时间窗内没有观测（该日未载入或数值全部缺失，说明中会写明）。
       数值表每行有一个来源按钮，打开该 SCADA 行并高亮所选的列。 */
    function renderWindow() {
        renderWindowAlarms();
        const line = document.getElementById("invSummaryLine");
        const charts = document.getElementById("invCharts");
        const tableEl = document.getElementById("invTable");
        const sig = document.getElementById("invSignals");
        const w = state.window;
        if (!w) {
            line.textContent = state.event ? T("inv.loading") : "";
            sig.innerHTML = ""; charts.innerHTML = ""; tableEl.innerHTML = "";
            document.getElementById("invValuesHint").textContent = "";
            return;
        }
        const cols = w.columns.filter((c) => c !== "time" && c !== "scada_source_line");
        line.innerHTML = `${esc(tf("inv.windowLine", { b: state.before, a: state.after, n: w.rows.length, s: cols.length }))}
            <details><summary>${T("inv.fullNote")}</summary><span class="inv-fullnote">${esc(w.note)}</span></details>`;
        if (!w.rows.length) {
            sig.innerHTML = ""; tableEl.innerHTML = "";
            charts.innerHTML = `<p class="kg-muted">${T("inv.noValues")}</p>`;
            return;
        }
        renderSignals(cols);
        const chosen = cols.filter((c) => state.signals.includes(c));
        if (state.view === "all" && chosen.length) {
            const tl = (w.window_events || []).length ? 1 : 0;
            timeCharts(charts, w.rows, chosen.map((c) => ({ label: c, title: label(c), value: (r) => r[c] })), w.event_start,
                { height: 150, firstHeight: 210, band: w.alarm_interval, events: w.window_events, selected: state.event, onPick: (id) => select(id) })
                .slice(tl).forEach((ch, i) => ch.setOption({ color: [colour(chosen[i])] }));
        } else {
            charts.innerHTML = chosen.length ? "" : `<p class="kg-muted">${T("inv.noSignal")}</p>`;
        }
        const e = byId.get(state.event);
        const lines = w.rows.map((r) => r.scada_source_line);
        document.getElementById("invValuesHint").textContent =
            tf("inv.valuesHint", { n: w.rows.length, a: Math.min(...lines), b: Math.max(...lines) });
        table(tableEl, [
            { key: "time", labelText: "time (UTC)" },
            { labelText: T("q.evidence"), render: (r) => sourceButton(scadaFile[e.turbine], r.scada_source_line, chosen.join("|")) },
            ...chosen.map((c) => ({ labelText: label(c), num: true, render: (r) => fmt(r[c]) }))], w.rows);
    }

    /* renderWindowAlarms: the window alarms of the Q3 answer as a list under the charts, in the same
       order as the API (start time, then Status line), so the two alarms of 08:40:36 stay two rows
       (L863 before L864). Each row: start and end UTC, status, code, message and the Status source
       line; the event-id button opens that alarm (same select() as the ledger), the current one is
       marked. The list states order and overlap only; it does not say which alarm caused which.
       renderWindowAlarms：把 Q3 响应中的窗口内告警列在图表下方，顺序与接口一致（开始时间、再按 Status 行号），
       因此 08:40:36 的两条告警仍是两行（L863 在 L864 之前）。每行包括 UTC 起止时间、状态、代码、告警原文和 Status
       来源行；点击事件 ID 按钮打开该告警（与台账使用同一个 select()），当前告警有标记。列表只说明先后和重叠，
       不说明哪条告警导致了哪条。 */
    function renderWindowAlarms() {
        const el = document.getElementById("invWindowAlarms");
        const w = state.window;
        const evs = (w && w.window_events) || [];
        if (!evs.length) { el.innerHTML = ""; return; }
        const t0 = Date.parse(w.event_start.replace(" ", "T") + "Z");
        const hi = new Date(t0 + state.after * 60000).toISOString().slice(0, 19).replace("T", " ");
        el.innerHTML = `<h3 class="inv-wa-title">${T("inv.windowAlarms")} <span>${esc(tf("inv.windowAlarmsHint", { n: evs.length }))}</span></h3>
            <div class="inv-wa-list" role="list">${evs.map((e) => {
                const on = e.event_id === state.event;
                const past = e.end > hi;
                return `<div class="inv-wa-row${on ? " is-current" : ""}" role="listitem">
                    <span class="inv-wa-time">${esc(e.start.slice(11))}</span>
                    <span class="kg-status ${esc(e.status)}">${esc(e.status)}</span>
                    <b class="inv-wa-code">${esc(e.code)}</b>
                    <span class="inv-wa-msg">${esc(e.message)}</span>
                    <span class="inv-wa-end${past ? " is-past" : ""}" title="${past ? esc(T("inv.untilAfter")) : ""}">→ ${esc(past ? e.end.slice(5, 19) : e.end.slice(11))}</span>
                    ${on ? `<span class="inv-wa-id is-current">${esc(e.event_id.split(":").pop())} · ${T("inv.current")}</span>`
                         : `<button type="button" class="inv-wa-id" data-pick="${esc(e.event_id)}">${esc(e.event_id.split(":").pop())}</button>`}
                    ${sourceButton(e.source_file, e.source_line)}
                </div>`;
            }).join("")}</div>`;
        el.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => select(b.dataset.pick)));
    }

    /* ---------------------------------------------------------- detail: place in the graph / 详情中的图谱位置 */
    /* renderPath: the alarm's place in the graph, Code <- Event <- Turbine -> Observation -> Signal,
       with the SPARQL text that produced the window (taken from the API answer, not rewritten here).
       renderPath：告警在图谱中的位置（代码 <- 事件 <- 风机 -> 观测 -> 信号），并附上生成该时间窗的
       SPARQL 文本（直接取自 API 响应，这里不改写）。 */
    function renderPath() {
        const e = byId.get(state.event);
        if (!e) return;
        const w = state.window;
        const n = e.turbine.split(" ").pop();
        pathDiagram(document.getElementById("invPathDiagram"), [
            { type: "EventCode", id: `code:${e.code}`, count: e.message },
            { type: "Event", id: e.event_id, count: e.start },
            { type: "Turbine", id: `turbine:Kelmarsh_${n}`, count: e.turbine },
            { type: "Observation", id: w && w.rows.length ? `obs:Kelmarsh_${n}:${w.rows[0].time.replace(" ", "T")}:…` : "–",
                count: w ? `${fmt(w.rows.length)} × ${w.columns.length - 2}` : "…" },
            { type: "Signal", id: "signal:…", count: w ? `${w.columns.length - 2}` : "…" },
        ], [{ from: 1, to: 0, rel: "HAS_CODE" }, { from: 2, to: 1, rel: "HAS_EVENT" },
            { from: 2, to: 3, rel: "HAS_OBSERVATION" }, { from: 3, to: 4, rel: "OF_SIGNAL" }], 1);
        document.getElementById("invSparql").textContent = w ? w.sparql : "";
        document.getElementById("invSparqlFile").textContent = w ? (w.sparql_files || []).join(", ") : "";
    }

    /* ---------------------------------------------------------- start / 页面初始化 */
    function renderScope() {
        document.getElementById("invScope").textContent = tf("inv.scope", {
            t: meta.turbines.map((t) => t.name.replace("Kelmarsh ", "K")).join(" "), y: meta.years.join(", "),
            s: signals.length, n: fmt(events.length) });
    }
    function renderAll() { renderScope(); renderList(); renderDetail(); showView(); }
    /* First alarm to open: the one in the address; otherwise the report example (L842) if it
       passes the filters; otherwise the first row of the ledger.
       首先打开的告警：地址中指定的那条；否则如果报告示例（L842）符合筛选条件就打开它；否则打开台账第一行。 */
    const linkedEvent = !!state.event;            /* opened from a link that names an alarm / 通过带告警 ID 的链接打开。 */
    if (!state.event && !location.hash.includes("event=")) {
        const first = meta.defaults.q3.event_id;
        state.event = first && matches(byId.get(first)) ? first : (filtered()[0] || {}).event_id || null;
        writeHash();
    }
    renderAll();
    const first = state.event ? loadWindow() : Promise.resolve();
    if (linkedEvent && PHONE()) { toDetail(); first.then(toDetail); }
    L.onChange(() => { fillTurbines(); fillFilters(); renderAll(); });
    /* Back/forward or an edited address: re-read the state and follow it.
       浏览器前进/后退或手动修改地址：重新读取状态并照此更新页面。 */
    window.addEventListener("hashchange", () => {
        const before = state.event;
        readHash(); fillFilters(); renderList();
        if (state.event && state.event !== before) select(state.event); else if (!state.event) closeEvent(null);
    });
})();
