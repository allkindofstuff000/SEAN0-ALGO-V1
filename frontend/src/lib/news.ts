// NEWS page: economic-calendar countdowns for gold + live headlines (backend web/news.py).
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";
import { DISPLAY_TZ } from "@/lib/tz";

export type NewsImpact = "High" | "Medium" | "Low" | "Holiday";
export type NewsEvent = {
  id: string;
  title: string;
  currency: string;
  impact: NewsImpact;
  time_utc: string;
  all_day: boolean;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  source: "forexfactory" | "nasdaq";
  /** 3 = big gold mover (US high impact), 2 = gold mover (US medium), 1 = can move gold (Fed talk, US holiday, China, ECB), 0 = minor */
  gold: number;
};
export type NewsCalendar = {
  now_utc: string;
  calendar_updated_utc: string | null;
  nasdaq_days: string[];
  sources: { schedule: string; actuals: string; headlines: string };
  events: NewsEvent[];
};
export type Headline = { title: string; source: string; link: string; time_utc: string };
export type Headlines = { topic: string; updated_utc: string; source: string; items: Headline[] };
export type HeadlineTopic = "gold" | "macro";

export const NewsApi = {
  calendar: () => apiGet<NewsCalendar>("/api/news/calendar"),
  headlines: (topic: HeadlineTopic) => apiGet<Headlines>(`/api/news/headlines?topic=${topic}`),
};

export const tms = (e: NewsEvent) => Date.parse(e.time_utc);

/** Calendar, polled fast (5 s) while a gold mover is due or just out, otherwise every 20 s (nav: 60 s). */
export function useNewsCalendar(slow = false) {
  return useQuery({
    queryKey: ["news-calendar"],
    queryFn: NewsApi.calendar,
    staleTime: 4_000,
    refetchInterval: (q) => {
      if (slow) return 60_000;
      const ev = (q.state.data as NewsCalendar | undefined)?.events ?? [];
      const now = Date.now();
      const hot = ev.some((e) => e.gold >= 1 && !e.all_day && tms(e) - now < 5 * 60_000 && now - tms(e) < 30 * 60_000 && !e.actual);
      return hot ? 5_000 : 20_000;
    },
  });
}

export function useHeadlines(topic: HeadlineTopic) {
  return useQuery({ queryKey: ["news-headlines", topic], queryFn: () => NewsApi.headlines(topic), refetchInterval: 60_000, staleTime: 30_000 });
}

/** Re-render every `ms` (live clocks and countdowns). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

const pad = (n: number) => String(n).padStart(2, "0");
export function splitMs(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}
/** "2d 4h" · "3h 12m" · "42m 05s" · "0:59" */
export function fmtLeft(ms: number): string {
  if (ms <= 0) return "now";
  const { d, h, m, s } = splitMs(ms);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${pad(m)}m`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `0:${pad(s)}`;
}
/** "just now" · "12m ago" · "3h ago" · "2d ago" */
export function fmtAgo(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const _f = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions) {
  const k = tz + JSON.stringify(opts);
  let f = _f.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour12: false, ...opts });
    _f.set(k, f);
  }
  return f;
}
/** "20:40" in a zone (default Dhaka). */
export const hm = (t: number, tz = DISPLAY_TZ) => fmt(tz, { hour: "2-digit", minute: "2-digit" }).format(t);
/** "20:40:05" in a zone. */
export const hms = (t: number, tz = DISPLAY_TZ) => fmt(tz, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(t);
/** "Fri 11 Dec" in a zone. */
export const dayLabel = (t: number, tz = DISPLAY_TZ) => fmt(tz, { weekday: "short", day: "numeric", month: "short" }).format(t);
/** "2026-12-11" in a zone (grouping key). */
export const dayKey = (t: number, tz = DISPLAY_TZ) => fmt(tz, { year: "numeric", month: "2-digit", day: "2-digit" }).format(t);

/** Events at the earliest upcoming time that matches `test`, grouped (CPI m/m + y/y + core = one release). */
export function nextGroup(events: NewsEvent[], now: number, test: (e: NewsEvent) => boolean): NewsEvent[] {
  const fut = events.filter((e) => !e.all_day && tms(e) > now && test(e));
  if (!fut.length) return [];
  const t = Math.min(...fut.map(tms));
  return events.filter((e) => tms(e) === t && (test(e) || e.currency === fut.find((x) => tms(x) === t)!.currency));
}

/** A gold mover released in the last `mins` minutes, grouped by time. */
export function justOut(events: NewsEvent[], now: number, mins = 20): NewsEvent[] {
  const past = events.filter((e) => !e.all_day && e.gold >= 2 && tms(e) <= now && now - tms(e) < mins * 60_000);
  if (!past.length) return [];
  const t = Math.max(...past.map(tms));
  return events.filter((e) => tms(e) === t && e.gold >= 1);
}

export type WindowState = "window" | "soon" | "clear";
const inWindow = (e: NewsEvent, now: number) => tms(e) - now <= 30 * 60_000 && now - tms(e) <= 15 * 60_000;
/** Our trading rule: no new entries from 30 min before to 15 min after BIG US news (gold 3) = "window".
 *  Medium US news (gold 2) inside its window or any gold mover within 2 h = "soon" (caution). */
export function newsWindow(events: NewsEvent[], now: number): { state: WindowState; at: number | null } {
  const movers = events.filter((e) => !e.all_day && e.gold >= 2);
  const big = movers.find((e) => e.gold >= 3 && inWindow(e, now));
  if (big) return { state: "window", at: tms(big) };
  const med = movers.find((e) => inWindow(e, now));
  if (med) return { state: "soon", at: tms(med) };
  const next = movers.filter((e) => tms(e) > now).sort((a, b) => tms(a) - tms(b))[0];
  if (next && tms(next) - now <= 2 * 3600_000) return { state: "soon", at: tms(next) };
  return { state: "clear", at: next ? tms(next) : null };
}

/** Number inside "0.2%", "1,661K", "-27B", "5.44|2.4" (first part). */
export function num(v: string | null): { n: number; unit: string } | null {
  if (!v) return null;
  const m = v.split("|")[0].replace(/,/g, "").trim().match(/^([-+]?\d*\.?\d+)\s*([%KMBT]?)/i);
  return m ? { n: parseFloat(m[1]), unit: m[2].toUpperCase() } : null;
}
/** Actual against forecast: above / below / in line (null when it cannot be compared). */
export function vsForecast(e: NewsEvent): "above" | "below" | "inline" | null {
  const a = num(e.actual), f = num(e.forecast);
  if (!a || !f || a.unit !== f.unit) return null;
  if (Math.abs(a.n - f.n) < 1e-9) return "inline";
  return a.n > f.n ? "above" : "below";
}

export const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CNY", "CAD", "AUD", "NZD", "CHF"];
