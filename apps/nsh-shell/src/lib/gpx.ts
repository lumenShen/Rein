// 轨迹 GPX 1.1 生成/解析纯函数（不 import `nsh`，node 单测可直接跑）。
// 只导出轨迹几何与已有派生字段；不包含任何原始传感器数据。

import type { RunPoint } from "./run";

function isoTime(epochMs: number): string {
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString();
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export interface GpxOptions {
  readonly name?: string;
  /** 起始墙钟时间（ms）；用于给每个轨迹点生成 <time>。 */
  readonly startedAtMs?: number | null;
  readonly description?: string;
}

/** 把轨迹点生成 GPX 1.1 文本；无有效坐标返回空串，不伪造点。 */
export function buildGpx(points: readonly RunPoint[], options: GpxOptions = {}): string {
  const valid = points.filter(
    (point) =>
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lon) &&
      point.lat >= -90 &&
      point.lat <= 90 &&
      point.lon >= -180 &&
      point.lon <= 180,
  );
  if (valid.length === 0) return "";
  const name = escapeXml(options.name ?? "Rein Run");
  const desc = options.description !== undefined ? `<desc>${escapeXml(options.description)}</desc>` : "";
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Rein" xmlns="http://www.topografix.com/GPX/1/1">`,
    `<trk><name>${name}</name>${desc}<trkseg>`,
  ];
  const base = options.startedAtMs;
  for (const point of valid) {
    const lat = point.lat.toFixed(7);
    const lon = point.lon.toFixed(7);
    const parts: string[] = [];
    if (typeof point.altM === "number" && Number.isFinite(point.altM)) {
      parts.push(`<ele>${point.altM.toFixed(2)}</ele>`);
    }
    if (typeof base === "number" && Number.isFinite(base)) {
      const time = isoTime(base + Math.max(0, point.tMs));
      if (time.length > 0) parts.push(`<time>${time}</time>`);
    }
    lines.push(parts.length > 0 ? `<trkpt lat="${lat}" lon="${lon}">${parts.join("")}</trkpt>` : `<trkpt lat="${lat}" lon="${lon}"/>`);
  }
  lines.push(`</trkseg></trk></gpx>`);
  return lines.join("\n");
}

export interface ParsedGpxPoint {
  readonly tMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly altM: number | null;
}

/** 极简 GPX 轨迹解析（只取 trkpt 经纬度/海拔/时间），供导入回放/工具预览用。 */
export function parseGpx(xml: string): ParsedGpxPoint[] {
  const points: ParsedGpxPoint[] = [];
  const trkptRe = /<trkpt\b[^>]*\blat="([^"]+)"[^>]*\blon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>|<trkpt\b[^>]*\blon="([^"]+)"[^>]*\blat="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/g;
  let match: RegExpExecArray | null;
  let index = 0;
  let baseMs: number | null = null;
  while ((match = trkptRe.exec(xml)) !== null) {
    const lat = Number(match[1] ?? match[5]);
    const lon = Number(match[2] ?? match[4]);
    const body = match[3] ?? match[6] ?? "";
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const eleMatch = /<ele>([^<]+)<\/ele>/.exec(body);
    const alt = eleMatch ? Number(eleMatch[1]) : NaN;
    const timeMatch = /<time>([^<]+)<\/time>/.exec(body);
    let tMs = index * 1_000;
    if (timeMatch) {
      const time = Date.parse(timeMatch[1]);
      if (Number.isFinite(time)) {
        if (baseMs === null) baseMs = time;
        tMs = Math.max(0, time - baseMs);
      }
    }
    points.push({
      tMs,
      lat,
      lon,
      altM: Number.isFinite(alt) ? alt : null,
    });
    index += 1;
  }
  return points;
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * 6_371_000 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 轨迹工具页的轻量预览：点数、距离（m）、GPX 字节数。 */
export function trackSummaryForTools(points: readonly RunPoint[]): {
  readonly points: number;
  readonly distanceM: number;
  readonly hasAltitude: boolean;
  readonly gpxChars: number;
  readonly valid: boolean;
} {
  const validPoints = points.filter(
    (point) =>
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lon) &&
      point.lat >= -90 &&
      point.lat <= 90 &&
      point.lon >= -180 &&
      point.lon <= 180,
  );
  let distanceM = 0;
  for (let i = 1; i < validPoints.length; i += 1) {
    if (validPoints[i].brk === true) continue;
    const prev = validPoints[i - 1];
    const curr = validPoints[i];
    distanceM += haversineM(prev.lat, prev.lon, curr.lat, curr.lon);
  }
  const gpx = validPoints.length > 0 ? buildGpx(validPoints) : "";
  return {
    points: validPoints.length,
    distanceM,
    hasAltitude: validPoints.some((point) => typeof point.altM === "number" && Number.isFinite(point.altM)),
    gpxChars: gpx.length,
    valid: gpx.length > 0,
  };
}
