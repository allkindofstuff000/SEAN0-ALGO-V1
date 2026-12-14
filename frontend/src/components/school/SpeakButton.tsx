// "Read it to me": SEAN says a question and its answers out loud with the narrator voice of our video lessons
// (a recorded clip, made by SEAN-SCHOOL/tools/voice_build.py quiz). Not recorded yet -> the browser voice reads it.
import { useEffect, useRef, useState } from "react";
import { Volume2, Square } from "lucide-react";
import { LineSpeaker, buildLine, canSpeak, estimateMs, loadPrefs, sortVoices } from "@/lib/speech";
import { narratorKey } from "@/lib/sha1";
import { voiceUrl } from "@/lib/school";

export function SpeakButton({ text, label = "Read it to me", className }: { text: string; label?: string; className?: string }) {
  const [on, setOn] = useState(false);
  const [msg, setMsg] = useState("");
  const sp = useRef<LineSpeaker | null>(null);
  useEffect(() => () => sp.current?.stop(), []);
  useEffect(() => {
    sp.current?.stop();
    setOn(false);
  }, [text]);

  const click = () => {
    if (!sp.current) sp.current = new LineSpeaker(true);
    if (on) {
      sp.current.stop();
      setOn(false);
      return;
    }
    LineSpeaker.unlock();
    const prefs = loadPrefs();
    const voices = canSpeak ? sortVoices(window.speechSynthesis.getVoices()) : [];
    const voice = voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null;
    const line = buildLine(text);
    const clip = { url: voiceUrl(narratorKey(line.speak)), ms: estimateMs(line, 1), w: [] as [number, number][] };
    setOn(true);
    setMsg("");
    sp.current.say(line, {
      clip, voice, fallbacks: voices, rate: prefs.rate, pitch: 1, onWord: () => {}, onEnd: () => setOn(false),
      onSound: (s) => setMsg(s.kind === "silent" ? "No sound: check the tab is not muted and the volume is up" : ""),
    });
  };
  return (
    <button type="button" className={className ? `${className}${on ? " text-foreground" : ""}` : `sq-speak${on ? " is-on" : ""}${msg ? " is-mute" : ""}`} onClick={click}
      aria-label={on ? "Stop reading" : label} title={msg || (on ? "Stop" : label)}>
      {on ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
      <span>{on ? (msg ? "No sound" : "Stop") : "Listen"}</span>
    </button>
  );
}
