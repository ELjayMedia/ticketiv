/**
 * Renders the shareable ticket image (portrait card) for WhatsApp / email.
 * Drawn on a canvas in the browser so it needs no extra dependencies.
 *
 * Layout — Option A "Stub", portrait: a violet event half (type, title,
 * date / time / holder, venue), a dashed tear line with half-circle
 * notches, then a white stub with a large QR, the short code and order.
 * The printed strip (`TicketPrintCard`) is the same design turned
 * landscape; a tall card reads better in a chat thread.
 *
 * The QR is passed in as the SVG markup already rendered on the page, so
 * the image always encodes exactly what the gate scanner expects.
 */

export interface TicketImageData {
  eventTitle: string;
  dateLabel: string;
  timeLabel: string;
  venueName: string;
  venueAddress: string;
  holderName: string;
  typeLabel: string;
  orderNumber: string;
  shortCode: string;
  qrSvg: string;
}

// Portrait 1240 × 1748 (A5 proportion) — stays sharp when opened on a phone.
export const TICKET_IMAGE_WIDTH = 1240;
export const TICKET_IMAGE_HEIGHT = 1748;

const INK = "#0a0a0c";
const INK_3 = "#6e6c70";
const LINE_2 = "#d8d6d3";
const SURFACE_2 = "#f3f1ee";
const ACCENT = "#6b3fbd";
const SANS = '"Inter Tight Variable", "Inter Tight", "Inter", system-ui, sans-serif';
const MONO = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, Menlo, monospace';

export async function renderTicketImage(data: TicketImageData): Promise<Blob> {
  await loadFonts();
  const qr = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.qrSvg)}`);
  return toPng(draw(data, qr));
}

function draw(d: TicketImageData, qr: HTMLImageElement): HTMLCanvasElement {
  const W = TICKET_IMAGE_WIDTH;
  const H = TICKET_IMAGE_HEIGHT;
  const P = 72; // page margin around the ticket
  const PAD = 64; // padding inside the ticket
  const FOOTER = 96;
  const NOTCH = 34;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");

  const cardX = P;
  const cardW = W - P * 2;
  const cardY = P;
  const cardH = H - P - FOOTER - cardY;
  const innerX = cardX + PAD;
  const innerW = cardW - PAD * 2;

  ctx.fillStyle = SURFACE_2;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = "top";

  // Measure the event half first so the seam sits just under it.
  ctx.font = `900 108px ${SANS}`;
  const titleLines = wrap(ctx, d.eventTitle.toUpperCase(), innerW, 2);
  const fields: Array<[string, string]> = [];
  if (d.dateLabel) fields.push(["Date", d.dateLabel]);
  if (d.timeLabel) fields.push(["Time", d.timeLabel]);
  if (d.holderName) fields.push(["Holder", d.holderName]);
  const where = [d.venueName, d.venueAddress].filter(Boolean).join(", ");
  const headH =
    PAD + 34 + 28 + titleLines.length * 100 + 32 + (fields.length ? 96 : 0) + (where ? 52 : 0) + PAD - 16;
  const seamY = cardY + headH;

  // Card: white, with the event half in violet.
  ctx.save();
  roundRect(ctx, cardX, cardY, cardW, cardH, 44);
  ctx.clip();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.fillStyle = ACCENT;
  ctx.fillRect(cardX, cardY, cardW, headH);
  ctx.restore();

  // Event half
  let y = cardY + PAD;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.font = `600 28px ${MONO}`;
  setLetterSpacing(ctx, "3px");
  ctx.fillText(fit(ctx, d.typeLabel.toUpperCase(), innerW), innerX, y);
  setLetterSpacing(ctx, "0px");
  y += 34 + 28;

  ctx.fillStyle = "#ffffff";
  ctx.font = `900 108px ${SANS}`;
  for (const line of titleLines) {
    ctx.fillText(line, innerX, y);
    y += 100;
  }
  y += 32;

  if (fields.length) {
    let fx = innerX;
    const colW = Math.floor(innerW / fields.length);
    for (const [label, value] of fields) {
      ctx.font = `500 26px ${SANS}`;
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fillText(label, fx, y);
      ctx.font = `700 38px ${SANS}`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(fit(ctx, value, colW - 28), fx, y + 36);
      fx += colW;
    }
    y += 96;
  }
  if (where) {
    ctx.font = `500 32px ${SANS}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(fit(ctx, where, innerW), innerX, y);
  }

  // Tear line + notches (punched out in the page colour)
  ctx.save();
  ctx.strokeStyle = LINE_2;
  ctx.lineWidth = 5;
  ctx.setLineDash([18, 14]);
  ctx.beginPath();
  ctx.moveTo(cardX + NOTCH + 20, seamY);
  ctx.lineTo(cardX + cardW - NOTCH - 20, seamY);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = SURFACE_2;
  for (const cx of [cardX, cardX + cardW]) {
    ctx.beginPath();
    ctx.arc(cx, seamY, NOTCH, 0, Math.PI * 2);
    ctx.fill();
  }

  // QR stub: QR as large as the remaining space allows, centred.
  const stubTop = seamY + 56;
  const stubBottom = cardY + cardH - PAD;
  const textBlock = 150;
  const qrSize = Math.max(360, Math.min(680, stubBottom - stubTop - textBlock));
  const qrX = Math.round((W - qrSize) / 2);
  ctx.drawImage(qr, qrX, stubTop, qrSize, qrSize);

  let sy = stubTop + qrSize + 34;
  ctx.textAlign = "center";
  ctx.fillStyle = INK;
  ctx.font = `700 48px ${MONO}`;
  setLetterSpacing(ctx, "4px");
  ctx.fillText(d.shortCode, W / 2, sy);
  setLetterSpacing(ctx, "0px");
  sy += 70;
  ctx.font = `500 30px ${SANS}`;
  ctx.fillStyle = INK_3;
  ctx.fillText(fit(ctx, `Order #${d.orderNumber}`, innerW), W / 2, sy);

  // Footer
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.font = `500 26px ${SANS}`;
  ctx.fillStyle = INK_3;
  ctx.fillText("Show this QR at the gate · one entry per ticket", P, H - 44);
  ctx.font = `600 26px ${MONO}`;
  ctx.fillStyle = ACCENT;
  ctx.textAlign = "right";
  ctx.fillText("ticketiv.app", W - P, H - 44);
  ctx.textAlign = "left";

  return canvas;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Greedy word wrap; the last allowed line is ellipsised if text remains. */
export function wrapText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (let i = 0; i < words.length; i++) {
    const next = current ? `${current} ${words[i]}` : words[i];
    if (measure(next) <= maxWidth || !current) {
      current = next;
      continue;
    }
    lines.push(current);
    current = words[i];
    if (lines.length === maxLines - 1) {
      current = words.slice(i).join(" ");
      break;
    }
  }
  if (current) lines.push(current);
  const last = lines.length - 1;
  if (last >= 0) lines[last] = fitText(measure, lines[last], maxWidth);
  return lines.slice(0, maxLines);
}

export function fitText(measure: (text: string) => number, text: string, maxWidth: number): string {
  if (measure(text) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && measure(`${out}…`) > maxWidth) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  return wrapText((t) => ctx.measureText(t).width, text, maxWidth, maxLines);
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  return fitText((t) => ctx.measureText(t).width, text, maxWidth);
}

function setLetterSpacing(ctx: CanvasRenderingContext2D, value: string) {
  // Supported in current Chrome / Safari; harmless no-op elsewhere.
  (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = value;
}

async function loadFonts() {
  if (typeof document === "undefined" || !document.fonts) return;
  await Promise.all([
    document.fonts.load(`900 108px ${SANS}`),
    document.fonts.load(`700 38px ${SANS}`),
    document.fonts.load(`700 48px ${MONO}`),
  ]).catch(() => undefined);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src.slice(0, 60)}`));
    img.src = src;
  });
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG encoding failed"))), "image/png");
    } catch (error) {
      reject(error);
    }
  });
}
