import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { SchoolApi } from "@/lib/school";
import { SeanBot } from "./SeanBot";
import "./school.css";

/** The little SEAN bot in the bottom-right corner of every page: shows how many quiz questions are waiting. */
export function BotLauncher() {
  const [location, navigate] = useLocation();
  const { data, isError } = useQuery({
    queryKey: ["school-state"],
    queryFn: () => SchoolApi.state(),
    refetchInterval: 60_000,
    retry: 1,
  });
  const waiting = (data?.counts.new ?? 0) + (data?.counts.review ?? 0);
  const [bubble, setBubble] = useState(false);

  // say hello for a few seconds when there is something to answer
  useEffect(() => {
    if (waiting <= 0) return;
    setBubble(true);
    const t = setTimeout(() => setBubble(false), 7000);
    return () => clearTimeout(t);
  }, [waiting]);

  if (location.startsWith("/school") || isError || !data) return null;

  const cur = data.path?.current;
  const text = cur
    ? `Level ${data.player?.game?.level ?? cur} is waiting: ${data.path?.current_title ?? ""}. ${waiting > 0 ? `${waiting} questions to play.` : ""}`
    : waiting > 0
      ? `${waiting} question${waiting === 1 ? "" : "s"} waiting! Quick quiz?`
      : data.counts.total > 0
        ? "All answered. Want to practise?"
        : "No questions yet. Ask the SEAN SCHOOL teacher for a pack.";

  return (
    <div className="sb-launch">
      {bubble && (
        <button type="button" className="sb-launch-bubble" onClick={() => navigate("/school")}>
          {text}
        </button>
      )}
      <button
        type="button"
        className="sb-launch-btn"
        aria-label={`SEAN SCHOOL quiz: ${text}`}
        title={text}
        onClick={() => navigate("/school")}
        onMouseEnter={() => setBubble(true)}
        onMouseLeave={() => setBubble(false)}
      >
        <SeanBot mood={waiting > 0 ? "happy" : "idle"} size={50} />
        {waiting > 0 && <span className="sb-launch-badge">{waiting > 99 ? "99+" : waiting}</span>}
      </button>
    </div>
  );
}
