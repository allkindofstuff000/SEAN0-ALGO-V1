import { Link, useLocation } from "wouter";
import { Newspaper } from "lucide-react";
import "@/components/news/news.css";
import { fmtLeft, newsWindow, useNewsCalendar, useNow } from "@/lib/news";

/** NEWS link in the top bar with a live countdown to the next gold-moving news. */
export function NewsNavButton() {
  const [location] = useLocation();
  const { data } = useNewsCalendar(true);
  const now = useNow(1000);
  const win = newsWindow(data?.events ?? [], now);
  const left = win.at == null ? null : win.state === "window" ? (win.at > now ? fmtLeft(win.at - now) : "NOW") : fmtLeft(win.at - now);
  return (
    <Link
      href="/news"
      className={`nw-nav nw-nav-${win.state} ${location === "/news" ? "is-on" : ""}`}
      title="Next gold-moving news (no new entries from 30 min before to 15 min after)"
    >
      <Newspaper className="h-3.5 w-3.5" />
      NEWS
      {left && <span className="nw-nav-left">{left}</span>}
    </Link>
  );
}
