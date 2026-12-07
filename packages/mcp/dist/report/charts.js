"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ChartSpecSchema = exports.PieChartSpecSchema = exports.LineChartSpecSchema = exports.BarChartSpecSchema = exports.CHART_HEIGHT = exports.CHART_WIDTH = exports.CHART_PALETTE = void 0;
exports.escapeXml = escapeXml;
exports.colorAt = colorAt;
exports.buildChartSvg = buildChartSvg;
exports.renderChartPng = renderChartPng;
const resvg_js_1 = require("@resvg/resvg-js");
const zod_1 = require("zod");
exports.CHART_PALETTE = [
    "#2563eb",
    "#f59e0b",
    "#10b981",
    "#ef4444",
    "#8b5cf6",
    "#0ea5e9",
];
exports.CHART_WIDTH = 900;
exports.CHART_HEIGHT = 480;
const FONT_FAMILY = "Inter, 'Segoe UI', Arial, sans-serif";
const seriesSchema = zod_1.z.object({
    name: zod_1.z.string().min(1).max(80),
    values: zod_1.z.array(zod_1.z.number()).min(1),
});
const cartesianBase = {
    title: zod_1.z.string().max(200).optional(),
    labels: zod_1.z.array(zod_1.z.string().max(120)).min(1).max(200),
    series: zod_1.z.array(seriesSchema).min(1).max(6),
    yLabel: zod_1.z.string().max(80).optional(),
};
exports.BarChartSpecSchema = zod_1.z.object({
    kind: zod_1.z.literal("bar"),
    ...cartesianBase,
});
exports.LineChartSpecSchema = zod_1.z.object({
    kind: zod_1.z.literal("line"),
    ...cartesianBase,
});
exports.PieChartSpecSchema = zod_1.z.object({
    kind: zod_1.z.literal("pie"),
    title: zod_1.z.string().max(200).optional(),
    slices: zod_1.z
        .array(zod_1.z.object({
        label: zod_1.z.string().min(1).max(80),
        value: zod_1.z.number().min(0),
    }))
        .min(1)
        .max(12),
});
exports.ChartSpecSchema = zod_1.z
    .discriminatedUnion("kind", [exports.BarChartSpecSchema, exports.LineChartSpecSchema, exports.PieChartSpecSchema])
    .superRefine((chart, ctx) => {
    if (chart.kind === "pie") {
        const total = chart.slices.reduce((sum, slice) => sum + slice.value, 0);
        if (total <= 0) {
            ctx.addIssue({
                code: "custom",
                message: "Pie chart slice values must add up to more than 0",
                path: ["slices"],
            });
        }
        return;
    }
    chart.series.forEach((series, index) => {
        if (series.values.length !== chart.labels.length) {
            ctx.addIssue({
                code: "custom",
                message: `Series "${series.name}" has ${series.values.length} values but the chart has ${chart.labels.length} labels`,
                path: ["series", index, "values"],
            });
        }
    });
});
function escapeXml(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}
function colorAt(index) {
    return exports.CHART_PALETTE[index % exports.CHART_PALETTE.length];
}
function formatNumber(value) {
    if (!Number.isFinite(value))
        return "0";
    if (Number.isInteger(value))
        return String(value);
    return value.toFixed(2).replace(/\.?0+$/, "");
}
function clampText(value, max) {
    return value.length > max ? `${value.slice(0, max - 1)}\u2026` : value;
}
function niceStep(raw) {
    if (!Number.isFinite(raw) || raw <= 0)
        return 1;
    const exponent = Math.floor(Math.log10(raw));
    const base = 10 ** exponent;
    const normalized = raw / base;
    const multiplier = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
    return multiplier * base;
}
function buildScale(values) {
    const finite = values.filter((value) => Number.isFinite(value));
    const dataMin = Math.min(0, ...finite);
    const dataMax = Math.max(0, ...finite);
    if (dataMax - dataMin <= 0) {
        return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
    }
    const step = niceStep((dataMax - dataMin) / 5);
    const min = Math.floor(dataMin / step) * step;
    const max = Math.ceil(dataMax / step) * step || step;
    const ticks = [];
    for (let value = min; value <= max + step / 2 && ticks.length < 12; value += step) {
        ticks.push(Math.round(value * 1e6) / 1e6);
    }
    return { min, max: max === min ? min + step : max, ticks };
}
function renderTitle(title, subtitle) {
    const parts = [];
    if (title) {
        parts.push(`<text x="32" y="38" font-size="19" font-weight="600" fill="#111827">${escapeXml(clampText(title, 96))}</text>`);
    }
    if (subtitle) {
        parts.push(`<text x="32" y="58" font-size="12" fill="#6b7280">${escapeXml(clampText(subtitle, 110))}</text>`);
    }
    return parts.join("\n");
}
function renderCartesian(chart) {
    const { labels, series } = chart;
    const hasLegend = series.length > 1;
    const legendHeight = hasLegend ? 34 : 0;
    const plotTop = chart.title ? 74 : 32;
    const plotBottom = exports.CHART_HEIGHT - 58 - legendHeight;
    const plotLeft = 82;
    const plotRight = exports.CHART_WIDTH - 32;
    const plotWidth = plotRight - plotLeft;
    const plotHeight = plotBottom - plotTop;
    const scale = buildScale(series.flatMap((item) => item.values));
    const yOf = (value) => plotBottom - ((value - scale.min) / (scale.max - scale.min)) * plotHeight;
    const bandWidth = plotWidth / Math.max(labels.length, 1);
    const xOf = (index) => plotLeft + bandWidth * (index + 0.5);
    const parts = [renderTitle(chart.title)];
    for (const tick of scale.ticks) {
        const y = yOf(tick).toFixed(2);
        parts.push(`<line x1="${plotLeft}" y1="${y}" x2="${plotRight}" y2="${y}" stroke="#e5e7eb" stroke-width="1" />`);
        parts.push(`<text x="${plotLeft - 10}" y="${y}" text-anchor="end" dominant-baseline="middle" font-size="12" fill="#4b5563">${escapeXml(formatNumber(tick))}</text>`);
    }
    parts.push(`<line x1="${plotLeft}" y1="${plotTop}" x2="${plotLeft}" y2="${plotBottom}" stroke="#9ca3af" stroke-width="1.5" />`);
    parts.push(`<line x1="${plotLeft}" y1="${plotBottom}" x2="${plotRight}" y2="${plotBottom}" stroke="#9ca3af" stroke-width="1.5" />`);
    if (chart.yLabel) {
        const centerY = (plotTop + plotBottom) / 2;
        parts.push(`<text transform="translate(24 ${centerY.toFixed(2)}) rotate(-90)" text-anchor="middle" dominant-baseline="middle" font-size="12" fill="#374151">${escapeXml(clampText(chart.yLabel, 40))}</text>`);
    }
    const labelStride = Math.ceil(labels.length / 14);
    labels.forEach((label, index) => {
        if (index % labelStride !== 0)
            return;
        const x = xOf(index).toFixed(2);
        parts.push(`<text x="${x}" y="${plotBottom + 20}" text-anchor="middle" font-size="11" fill="#374151">${escapeXml(clampText(label, 16))}</text>`);
    });
    if (chart.kind === "bar") {
        const groupWidth = bandWidth * 0.78;
        const barWidth = (groupWidth / series.length) * 0.86;
        const baseline = yOf(0);
        series.forEach((item, seriesIndex) => {
            const color = colorAt(seriesIndex);
            labels.forEach((_, labelIndex) => {
                const value = item.values[labelIndex] ?? 0;
                const valueY = yOf(value);
                const x = xOf(labelIndex) - groupWidth / 2 + (groupWidth / series.length) * seriesIndex + (groupWidth / series.length - barWidth) / 2;
                parts.push(`<rect x="${x.toFixed(2)}" y="${Math.min(baseline, valueY).toFixed(2)}" width="${barWidth.toFixed(2)}" height="${Math.max(Math.abs(valueY - baseline), 0.5).toFixed(2)}" fill="${color}" rx="2" />`);
            });
        });
    }
    else {
        series.forEach((item, seriesIndex) => {
            const color = colorAt(seriesIndex);
            const points = labels
                .map((_, labelIndex) => `${xOf(labelIndex).toFixed(2)},${yOf(item.values[labelIndex] ?? 0).toFixed(2)}`)
                .join(" ");
            parts.push(`<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />`);
            labels.forEach((_, labelIndex) => {
                parts.push(`<circle cx="${xOf(labelIndex).toFixed(2)}" cy="${yOf(item.values[labelIndex] ?? 0).toFixed(2)}" r="3.5" fill="#ffffff" stroke="${color}" stroke-width="2" />`);
            });
        });
    }
    if (hasLegend) {
        const items = series.map((item, index) => ({
            name: item.name,
            color: colorAt(index),
            width: 26 + clampText(item.name, 24).length * 6.8 + 22,
        }));
        let legendX = (exports.CHART_WIDTH - items.reduce((sum, item) => sum + item.width, 0)) / 2;
        const legendY = exports.CHART_HEIGHT - 26;
        for (const item of items) {
            parts.push(`<rect x="${legendX.toFixed(2)}" y="${legendY - 10}" width="12" height="12" rx="2" fill="${item.color}" />`);
            parts.push(`<text x="${(legendX + 18).toFixed(2)}" y="${legendY}" font-size="12" fill="#374151">${escapeXml(clampText(item.name, 24))}</text>`);
            legendX += item.width;
        }
    }
    return parts.join("\n");
}
function renderPie(chart) {
    const total = chart.slices.reduce((sum, slice) => sum + slice.value, 0);
    const centerX = 280;
    const centerY = chart.title ? 282 : 262;
    const radius = 148;
    const parts = [renderTitle(chart.title)];
    if (total <= 0) {
        parts.push(`<text x="${centerX}" y="${centerY}" text-anchor="middle" font-size="14" fill="#6b7280">No data</text>`);
        return parts.join("\n");
    }
    let angle = -Math.PI / 2;
    chart.slices.forEach((slice, index) => {
        const share = slice.value / total;
        if (share <= 0)
            return;
        const sweep = share * Math.PI * 2;
        const color = colorAt(index);
        if (sweep >= Math.PI * 2 - 1e-6) {
            parts.push(`<circle cx="${centerX}" cy="${centerY}" r="${radius}" fill="${color}" />`);
            return;
        }
        const startX = centerX + radius * Math.cos(angle);
        const startY = centerY + radius * Math.sin(angle);
        const endAngle = angle + sweep;
        const endX = centerX + radius * Math.cos(endAngle);
        const endY = centerY + radius * Math.sin(endAngle);
        const largeArc = sweep > Math.PI ? 1 : 0;
        parts.push(`<path d="M ${centerX} ${centerY} L ${startX.toFixed(2)} ${startY.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${endX.toFixed(2)} ${endY.toFixed(2)} Z" fill="${color}" stroke="#ffffff" stroke-width="1.5" />`);
        if (share >= 0.05) {
            const midAngle = angle + sweep / 2;
            const labelX = centerX + radius * 0.62 * Math.cos(midAngle);
            const labelY = centerY + radius * 0.62 * Math.sin(midAngle);
            parts.push(`<text x="${labelX.toFixed(2)}" y="${labelY.toFixed(2)}" text-anchor="middle" dominant-baseline="middle" font-size="12" font-weight="600" fill="#ffffff">${Math.round(share * 100)}%</text>`);
        }
        angle = endAngle;
    });
    const rowHeight = 24;
    const legendX = 520;
    let legendY = Math.max(96, centerY - (chart.slices.length * rowHeight) / 2 + 8);
    chart.slices.forEach((slice, index) => {
        const share = slice.value / total;
        parts.push(`<rect x="${legendX}" y="${legendY - 11}" width="12" height="12" rx="2" fill="${colorAt(index)}" />`);
        parts.push(`<text x="${legendX + 20}" y="${legendY}" font-size="12" fill="#374151">${escapeXml(clampText(slice.label, 26))} \u00b7 ${Math.round(share * 100)}%</text>`);
        legendY += rowHeight;
    });
    return parts.join("\n");
}
function buildChartSvg(chart) {
    const body = chart.kind === "pie" ? renderPie(chart) : renderCartesian(chart);
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<svg xmlns="http://www.w3.org/2000/svg" width="${exports.CHART_WIDTH}" height="${exports.CHART_HEIGHT}" viewBox="0 0 ${exports.CHART_WIDTH} ${exports.CHART_HEIGHT}" font-family="${FONT_FAMILY}">`,
        '<rect width="100%" height="100%" fill="#ffffff" />',
        body,
        "</svg>",
        "",
    ].join("\n");
}
async function renderChartPng(chart, options = {}) {
    const resvg = new resvg_js_1.Resvg(buildChartSvg(chart), {
        fitTo: { mode: "width", value: options.width ?? 1800 },
        background: "#ffffff",
    });
    return resvg.render().asPng();
}
//# sourceMappingURL=charts.js.map