// "Read it to me": SEAN says a question and its answers out loud with the same bot voice as the lesson player.
import { useEffect, useRef, useState } from "react";
import { Volume2, Square } from "lucide-react";
import { LineSpeaker, buildLine, canSpeak, loadPrefs, sortVoices, PITCH } from "@/lib/speech";

export function SpeakButton({ text, label = "Read it to me" }: { text: string; label?: string }) {
  const [on, setOn] = useState(false);
  const [msg, setMsg] = useState("");
  const sp = useRef<LineSpeaker | null>(null);
  useEffect(() => () => sp.current?.stop(), []);
  useEffect(() => {
    sp.current?.stop();
    setOn(false);
  }, [text]);
  if (!canSpeak) return null;

  const click = () => {
    if (!sp.current) sp.current = new LineSpeaker();
    if (on) {
      sp.current.stop();
      setOn(false);
      return;
    }
    LineSpeaker.unlock();
    const prefs = loadPrefs();
    const voices = sortVoices(window.speechSynthesis.getVoices());
    const voice = voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null;
    setOn(true);
    sp.current.say(buildLine(text), {
      voice, fallbacks: voices, rate: prefs.rate, pitch: PITCH[prefs.style], onWord: () => {}, onEnd: () => setOn(false),
      onSound: (s) => setMsg(s.kind === "silent" ? "No sound: check the tab is not muted and the volume is up" : ""),
    });
  };
  return (
    <button type="button" className={`sq-speak${on ? " is-on" : ""}${msg ? " is-mute" : ""}`} onClick={click}
      aria-label={on ? "Stop reading" : label} title={msg || (on ? "Stop" : label)}>
      {on ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
      <span>{on ? (msg ? "No sound" : "Stop") : "Listen"}</span>
    </button>
  );
}
