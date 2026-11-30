/* Render alarm distributions and SCADA coverage / 展示告警分布与 SCADA 覆盖情况
   Data: GET /api/kg/statistics. Charts: alarms per month and turbine (stacked bars; only alarms that
   start in the scope year, so the 2 alarms open since 2020 are not counted), the 15 most frequent
   codes split into Stop and Warning, then one row per signal with observations, missing values
   (from build_log/missing_values.csv) and the manual-table component, and the records outside the
   scope (e.g. other statuses) with the reason they were not imported.
   数据：GET /api/kg/statistics。图表：每月各风机的告警数（堆叠柱状图；只统计范围年份内开始的告警，从 2020 年
   持续下来的 2 条不计入）、出现最多的 15 个代码（分 Stop 和 Warning），然后每个信号一行，显示观测数、缺失数
   （来自 build_log/missing_values.csv）和人工映射表中的部件，最后列出范围外的记录（如其他状态）及未导入的原因。 */
(async () => {
    const { api, fmt, esc, sourceButton, table, chart, axis, baseOption, T } = window.kg;
    const L = window.kgI18n;
    const s = await api("statistics");
    const mc = chart(document.getElementById("monthChart")), cc = chart(document.getElementById("codeChart"));
    const turbines = s.turbines.map((t) => t.name);

    function render() {
        mc.setOption({ ...baseOption(), xAxis: { type: "category", data: s.events_by_month.map((m) => m.month), ...axis },
            yAxis: { type: "value", ...axis },
            series: turbines.map((t) => ({ name: t, type: "bar", stack: "e", data: s.events_by_month.map((m) => m[t] || 0) })) }, true);

        const codes = [...s.codes].reverse();
        cc.setOption({ ...baseOption(), grid: { left: 10, right: 30, top: 30, bottom: 10, containLabel: true },
            xAxis: { type: "value", ...axis },
            yAxis: { type: "category", data: codes.map((c) => `${c.code} ${c.message.length > 34 ? c.message.slice(0, 33) + "…" : c.message}`), ...axis, axisLabel: { color: "#CBD5E1", fontSize: 11 } },
            series: [{ name: "Stop", type: "bar", stack: "c", data: codes.map((c) => c.stop), itemStyle: { color: "#EF4444" } },
                { name: "Warning", type: "bar", stack: "c", data: codes.map((c) => c.warning), itemStyle: { color: "#F59E0B" } }] }, true);

        table(document.getElementById("signalTable"), [
            { labelText: T("q.signal"), render: (r) => esc(L.label(r.name)) },
            { labelText: "id", render: (r) => `<code>${esc(r.id)}</code>` },
            { labelText: T("q.unit"), render: (r) => esc(r.unit) },
            { labelText: T("q.component"), render: (r) => (r.component ? esc(L.label(r.component)) : `<span class="kg-muted">${T("common.none")}</span>`) },
            { labelText: T("sa.observations"), num: true, render: (r) => fmt(r.observations) },
            { labelText: T("sa.missing"), num: true, render: (r) => fmt(r.missing) },
            { labelText: T("q.evidence"), render: (r) => sourceButton(r.source_file, r.source_line) }], s.signals);

        table(document.getElementById("rejectedTable"), [
            { labelText: T("evidence.file"), render: (r) => `<span class="kg-mono">${esc(r.source_file)}</span>` },
            { labelText: T("sa.reason"), render: (r) => esc(r.reason) }], s.rejected_records);
    }
    render();
    L.onChange(render);
})();
