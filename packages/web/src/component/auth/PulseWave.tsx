"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/* ──────────────────────────── Configuración ──────────────────────────── */

/** Debe coincidir con el backgroundSize del grid en auth/layout.tsx */
const GRID = 44;
/** Muestras por píxel CSS (más = picos más exactos) */
const SPP = 2;
/** Ancho máximo del latido (px). Igual al ancho de la tarjeta (max-w-md) */
const BEAT_MAX_WIDTH = 440;
/** Pausa entre un barrido y el siguiente (s) */
const PAUSE_SECONDS = 0.9;
/** Segmentos de la estela (más = degradado más suave) */
const TRAIL_CHUNKS = 48;
const MAX_DPR = 2;
/** Opacidad de la traza tenue permanente (0 = solo línea base) */
const GHOST_ALPHA = 0.14;

/* ─────────────────── Forma del pulso (inspirada en el ícono) ─────────────────── */

type Point = readonly [x: number, y: number];

// Complejo QRS: u = posición dentro del latido (0..1), y = amplitud (R = 1)
const QRS: readonly Point[] = [
  [0.33, 0],
  [0.4, -0.08], // Q
  [0.49, 1], // R (pico)
  [0.6, -1.12], // S (valle)
  [0.68, 0],
];
const R_U = 0.49;
const S_U = 0.6;
const S_AMP = -1.12;

// Ondas suaves P y T
const P_WAVE = { c: 0.22, w: 0.045, a: 0.1 };
const T_WAVE = { c: 0.82, w: 0.055, a: 0.15 };

const gauss = (u: number, g: { c: number; w: number; a: number }) => {
  const d = (u - g.c) / g.w;
  return g.a * Math.exp(-0.5 * d * d);
};

function beatShape(u: number): number {
  if (u < 0 || u > 1) return 0; // fuera del latido: línea plana
  let v = gauss(u, P_WAVE) + gauss(u, T_WAVE);
  if (u > QRS[0][0] && u < QRS[QRS.length - 1][0]) {
    for (let i = 1; i < QRS.length; i++) {
      const [x1, y1] = QRS[i];
      if (u <= x1) {
        const [x0, y0] = QRS[i - 1];
        v += y0 + ((y1 - y0) * (u - x0)) / (x1 - x0);
        break;
      }
    }
  }
  return v;
}

/* ───────────────────────── Colores de la estela ───────────────────────── */

const COLOR_STOPS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 207, 250, 254], // cabeza: casi blanco
  [0.15, 34, 211, 238], // cian
  [0.55, 56, 189, 248], // sky
  [1, 59, 130, 246], // azul
];

function colorAt(age: number): [number, number, number] {
  for (let i = 1; i < COLOR_STOPS.length; i++) {
    const [t1, r1, g1, b1] = COLOR_STOPS[i];
    if (age <= t1) {
      const [t0, r0, g0, b0] = COLOR_STOPS[i - 1];
      const k = (age - t0) / (t1 - t0);
      return [
        Math.round(r0 + (r1 - r0) * k),
        Math.round(g0 + (g1 - g0) * k),
        Math.round(b0 + (b1 - b0) * k),
      ];
    }
  }
  const last = COLOR_STOPS[COLOR_STOPS.length - 1];
  return [last[1], last[2], last[3]];
}

// Estilos precalculados por segmento (0 = más reciente)
const CHUNK_STYLES = Array.from({ length: TRAIL_CHUNKS }, (_, i) => {
  const age = (i + 0.5) / TRAIL_CHUNKS;
  const [r, g, b] = colorAt(age);
  const alpha = Math.pow(1 - age, 1.5);
  return {
    core: `rgba(${r},${g},${b},${alpha.toFixed(3)})`,
    glow: `rgba(${r},${g},${b},${(alpha * 0.14).toFixed(3)})`,
  };
});

const clamp = (v: number, min: number, max: number) =>
  Math.min(max, Math.max(min, v));

/* ────────────────────────────── Componente ────────────────────────────── */

export default function PulseWave({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduced = motionQuery.matches;

    let W = 0;
    let H = 0;
    let N = 0;
    let baseY = 0;
    let amp = 0;
    let speed = 1;
    let trailLen = 1;
    let cycle = 1;
    let rIdx = 0;
    let profile = new Float32Array(0);
    let ghostPath: Path2D | null = null;
    let ghostGrad: CanvasGradient | null = null;
    let staticGrad: CanvasGradient | null = null;

    let raf = 0;
    let t0 = 0;

    /* ── Dibujo animado ── */
    const draw = (headX: number) => {
      ctx.clearRect(0, 0, W, H);

      // Traza tenue permanente (línea base de borde a borde + latido)
      if (ghostPath && ghostGrad) {
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.lineWidth = 1;
        ctx.strokeStyle = ghostGrad;
        ctx.stroke(ghostPath);
      }

      const headI = headX * SPP;
      const chunkI = (trailLen * SPP) / TRAIL_CHUNKS;

      // Estela con degradado (de la cabeza hacia atrás)
      ctx.lineJoin = "round";
      ctx.lineCap = "butt";
      for (let c = 0; c < TRAIL_CHUNKS; c++) {
        const bF = headI - c * chunkI;
        if (bF <= 0) break;
        const aF = headI - (c + 1) * chunkI;
        if (aF >= N - 1) continue;
        const a = Math.max(0, Math.floor(aF));
        const b = Math.min(N - 1, Math.floor(bF));
        if (b <= a) continue;

        ctx.beginPath();
        ctx.moveTo(a / SPP, baseY - profile[a]);
        for (let i = a + 1; i <= b; i++) {
          ctx.lineTo(i / SPP, baseY - profile[i]);
        }
        const s = CHUNK_STYLES[c];
        ctx.lineWidth = 6;
        ctx.strokeStyle = s.glow;
        ctx.stroke();
        ctx.lineWidth = 1.8;
        ctx.strokeStyle = s.core;
        ctx.stroke();
      }

      // Anillo de pulso al cruzar el pico R
      const rX = rIdx / SPP;
      const rY = baseY - profile[rIdx];
      const p = (headX - rX) / (speed * 0.8);
      if (p >= 0 && p < 1) {
        const eased = 1 - Math.pow(1 - p, 3);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = `rgba(103,232,249,${(0.35 * (1 - p) * (1 - p)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(rX, rY, 6 + 46 * eased, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Cabeza luminosa
      if (headI >= 0 && headI <= N - 1) {
        const hi = Math.floor(headI);
        const hx = hi / SPP;
        const hv = profile[hi];
        const hy = baseY - hv;
        const r = 14 + Math.min(1, Math.abs(hv) / (amp * 1.1)) * 16;

        const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, r);
        halo.addColorStop(0, "rgba(165,243,252,0.55)");
        halo.addColorStop(0.4, "rgba(34,211,238,0.18)");
        halo.addColorStop(1, "rgba(34,211,238,0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(hx, hy, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#ecfeff";
        ctx.beginPath();
        ctx.arc(hx, hy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // Versión estática (prefers-reduced-motion)
    const drawStatic = () => {
      ctx.clearRect(0, 0, W, H);
      if (!ghostPath || !staticGrad) return;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.strokeStyle = staticGrad;
      ctx.globalAlpha = 0.15;
      ctx.lineWidth = 6;
      ctx.stroke(ghostPath);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.8;
      ctx.stroke(ghostPath);
    };

    /* ── Loop (basado en tiempo, no en frames) ── */
    const frame = (now: number) => {
      if (!t0) t0 = now;
      const t = ((now - t0) / 1000) % cycle;
      draw(t * speed - trailLen * 0.05);
      raf = requestAnimationFrame(frame);
    };

    const start = () => {
      cancelAnimationFrame(raf);
      t0 = 0;
      if (reduced) {
        drawStatic();
      } else {
        raf = requestAnimationFrame(frame);
      }
    };

    /* ── Resize ── */
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      W = Math.max(1, Math.round(rect.width));
      H = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Línea base alineada con una línea del grid de fondo
      baseY = Math.round(H / 2 / GRID) * GRID + 0.5;

      // El latido ocupa solo la zona del formulario (centrado)
      const beatW = Math.min(W * 0.9, BEAT_MAX_WIDTH);
      const beatX0 = (W - beatW) / 2;
      const room = Math.min(baseY, H - baseY) - 14;
      amp = Math.max(20, Math.min(beatW * 0.44, room / 1.15));

      // Perfil muestreado: plano en todo el ancho, con latido en el centro
      N = Math.ceil(W * SPP) + 1;
      profile = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        profile[i] = beatShape((i / SPP - beatX0) / beatW) * amp;
      }
      // Picos exactos (evita recortar R y S por el muestreo)
      rIdx = clamp(Math.round((beatX0 + R_U * beatW) * SPP), 0, N - 1);
      const sIdx = clamp(Math.round((beatX0 + S_U * beatW) * SPP), 0, N - 1);
      profile[rIdx] = amp;
      profile[sIdx] = S_AMP * amp;

      // Traza completa (tenue y estática)
      const path = new Path2D();
      path.moveTo(0, baseY - profile[0]);
      for (let i = 1; i < N; i++) path.lineTo(i / SPP, baseY - profile[i]);
      ghostPath = path;

      const makeGrad = (alpha: number) => {
        const g = ctx.createLinearGradient(0, 0, W, 0);
        g.addColorStop(0, "rgba(34,211,238,0)");
        g.addColorStop(0.04, `rgba(34,211,238,${alpha})`);
        g.addColorStop(0.5, `rgba(56,189,248,${alpha})`);
        g.addColorStop(0.96, `rgba(59,130,246,${alpha})`);
        g.addColorStop(1, "rgba(59,130,246,0)");
        return g;
      };
      ghostGrad = makeGrad(GHOST_ALPHA);
      staticGrad = makeGrad(0.85);

      // Temporización: velocidad constante, proporcional al ancho de pantalla
      speed = clamp(W * 0.33, 260, 640);
      trailLen = clamp(beatW * 1.4, 160, 620);
      cycle = (W + trailLen) / speed + PAUSE_SECONDS;

      if (reduced) drawStatic();
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
      reduced = e.matches;
      resize();
      start();
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    motionQuery.addEventListener("change", onMotionChange);

    resize();
    start();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      motionQuery.removeEventListener("change", onMotionChange);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 h-full w-full select-none",
        className,
      )}
      style={{
        maskImage:
          "linear-gradient(to right, transparent, black 3%, black 97%, transparent)",
        WebkitMaskImage:
          "linear-gradient(to right, transparent, black 3%, black 97%, transparent)",
      }}
    />
  );
}