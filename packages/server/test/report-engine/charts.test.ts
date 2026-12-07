import { describe, expect, it } from "vitest";
import { buildChartSvg, renderChartPng, type ChartSpec } from "@/report";

const barChart: ChartSpec = {
  kind: "bar",
  title: "Trafico por interfaz",
  yLabel: "Mbps",
  labels: ["Gi0/1", "Gi0/2", "Gi0/3"],
  series: [
    { name: "Entrada", values: [12, 30, 8] },
    { name: "Salida", values: [7, 22, 15] },
  ],
};

const lineChart: ChartSpec = {
  kind: "line",
  title: "Latencia",
  labels: ["Ene", "Feb", "Mar"],
  series: [{ name: "RTT", values: [10, 12, 9] }],
};

const pieChart: ChartSpec = {
  kind: "pie",
  title: "Distribucion",
  slices: [
    { label: "Switches", value: 10 },
    { label: "Routers", value: 5 },
    { label: "Firewalls", value: 5 },
  ],
};

describe("buildChartSvg", () => {
  it("renders a bar chart with labels and legend", () => {
    const svg = buildChartSvg(barChart);

    expect(svg.startsWith("<?xml")).toBe(true);
    expect(svg).toContain('viewBox="0 0 900 480"');
    expect(svg).toContain("Gi0/1");
    expect(svg).toContain("Gi0/3");
    expect(svg).toContain("Entrada");
    expect(svg).toContain("Salida");
    expect(svg).toContain("<rect");
  });

  it("renders a line chart with points", () => {
    const svg = buildChartSvg(lineChart);

    expect(svg).toContain("Ene");
    expect(svg).toContain("Mar");
    expect(svg).toContain("<polyline");
    expect(svg).toContain("<circle");
  });

  it("renders a pie chart with slices", () => {
    const svg = buildChartSvg(pieChart);

    expect(svg).toContain("Switches");
    expect(svg).toContain("Routers");
    expect(svg).toContain("<path");
  });

  it("escapes XML in titles and labels", () => {
    const svg = buildChartSvg({
      kind: "line",
      title: "<script>alert(1)</script>",
      labels: ["a<b", "c&d"],
      series: [
        { name: 'serie "x"', values: [1, 2] },
        { name: "otra", values: [2, 1] },
      ],
    });

    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("a&lt;b");
    expect(svg).toContain("c&amp;d");
    expect(svg).toContain("&quot;x&quot;");
  });
});

describe("renderChartPng", () => {
  it("returns a PNG buffer", async () => {
    const png = await renderChartPng(barChart);

    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.length).toBeGreaterThan(1024);
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("honours a custom width", async () => {
    const small = await renderChartPng(pieChart, { width: 450 });
    const large = await renderChartPng(pieChart, { width: 1800 });

    expect(small.length).toBeLessThan(large.length);
  });
});
