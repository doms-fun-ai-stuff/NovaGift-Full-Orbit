import { useState } from "react";
import type { QrEvent } from "@/api/projects.api";

interface EventPosterProps {
  /**
   * Only what the poster prints. Every ticket is personal (one guest, one gift),
   * so the poster never receives a ticket code or a claim link.
   */
  event: Pick<QrEvent, "startAt" | "endAt" | "amount"> & { name: string; assetCode: string };
  /** Tickets can no longer be claimed: the poster then asks nobody to scan one. */
  closed?: boolean;
}

/**
 * How guests really get their gift: the host emails each guest a ticket from
 * Studio ("Email a ticket") or hands out its downloaded QR image.
 */
function posterGuestLine(amount: string, assetCode: string): string {
  return `Scan the personal ticket your host emails or hands you to claim your ${amount} ${assetCode}.`;
}

const CLAIMS_CLOSED = "Ticket claims have closed. If your spot is still reserved, check your email link for when to collect.";

const formatDate = (dateStr: string) => {
  return new Date(dateStr).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const WIDTH = 340;
const PADDING = 24;
const SCALE = 2;

/** One block of the poster: its text, font, colour and line height (CSS pixels). */
type Block = { text: string; font: string; color: string; lineHeight: number; gapBefore: number };

/** Breaks text into lines that fit maxWidth, at spaces. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The poster as a PNG: its own text (event name, dates, the guest line and
 * "NovaGift") drawn on a plain white canvas, and nothing else. No page capture,
 * so the page's colours and anything else on screen cannot get in the way.
 */
function posterPng(blocks: Block[]): string {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw the poster.");
  const laidOut = blocks.map((block) => {
    ctx.font = block.font;
    return { ...block, lines: wrap(ctx, block.text, WIDTH - 2 * PADDING) };
  });
  const height = laidOut.reduce((sum, b) => sum + b.gapBefore + b.lines.length * b.lineHeight, 2 * PADDING);
  canvas.width = WIDTH * SCALE;
  canvas.height = Math.ceil(height) * SCALE;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, WIDTH, height);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  let y = PADDING;
  for (const block of laidOut) {
    y += block.gapBefore;
    ctx.font = block.font;
    ctx.fillStyle = block.color;
    for (const line of block.lines) {
      ctx.fillText(line, WIDTH / 2, y);
      y += block.lineHeight;
    }
  }
  return canvas.toDataURL("image/png");
}

export function EventPoster({ event, closed = false }: EventPosterProps) {
  const [posterError, setPosterError] = useState<string | null>(null);
  const dates = `${formatDate(event.startAt)} – ${formatDate(event.endAt)}`;
  const guestLine = closed ? CLAIMS_CLOSED : posterGuestLine(event.amount, event.assetCode);

  const downloadPng = () => {
    setPosterError(null);
    try {
      const png = posterPng([
        { text: event.name, font: `600 18px ${FONT}`, color: "#0f172a", lineHeight: 26, gapBefore: 0 },
        { text: dates, font: `12px ${FONT}`, color: "#475569", lineHeight: 18, gapBefore: 2 },
        { text: guestLine, font: `14px ${FONT}`, color: "#334155", lineHeight: 20, gapBefore: 8 },
        { text: "NovaGift", font: `12px ${FONT}`, color: "#64748b", lineHeight: 18, gapBefore: 12 },
      ]);
      const a = document.createElement("a");
      a.href = png;
      a.download = `${event.name.replace(/\s+/g, "_")}_poster.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      setPosterError("Could not create the poster image. Please try again.");
    }
  };

  return (
    <div className="st-poster">
      <div data-testid="event-poster" className="mx-auto w-full max-w-[340px] rounded-2xl bg-white p-5 text-center shadow-xl dark:bg-zinc-900">
        <div className="text-lg font-semibold text-slate-900 dark:text-white">
          {event.name}
        </div>
        <div className="text-xs text-slate-600 dark:text-slate-400">
          {dates}
        </div>
        <div data-testid="poster-guest-line" className="mt-2 text-sm text-slate-700 dark:text-slate-300">
          {guestLine}
        </div>
        <div className="mt-3 text-xs text-slate-500 dark:text-slate-500">
          NovaGift
        </div>
      </div>
      <button 
        onClick={downloadPng} 
        className="st-btn st-primary mt-4 w-full"
      >
        Download PNG
      </button>
      {posterError && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">
          {posterError}
        </p>
      )}
    </div>
  );
}
