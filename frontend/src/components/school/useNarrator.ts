// Plays a list of lines one after another in the narrator voice (recorded clip per line, browser voice when a clip is
// missing), like the lesson Listen mode but for short parts (drawing levels). `onLine` gets the line being said (the
// bot's speech bubble), null when it stops.
import { useEffect, useRef, useState } from "react";
import { LineSpeaker, buildLine, canSpeak, estimateMs, loadPrefs, sortVoices } from "@/lib/speech";
import { narratorKey } from "@/lib/sha1";
import { voiceUrl } from "@/lib/school";

export function useNarrator(onLine?: (text: string | null) => void) {
  const sp = useRef<LineSpeaker | null>(null);
  const run = useRef(0);
  const cb = useRef(onLine);
  cb.current = onLine;
  const [playing, setPlaying] = useState<string | null>(null);
  const [mute, setMute] = useState(false);

  const stop = () => {
    run.current++;
    sp.current?.stop();
    setPlaying(null);
    cb.current?.(null);
  };

  const play = (id: string, lines: string[]) => {
    const todo = lines.map((x) => x.trim()).filter(Boolean);
    if (!todo.length) return;
    if (!sp.current) sp.current = new LineSpeaker(true);
    sp.current.stop();
    const my = ++run.current;
    LineSpeaker.unlock();
    const prefs = loadPrefs();
    const voices = canSpeak ? sortVoices(window.speechSynthesis.getVoices()) : [];
    const voice = voices.find((v) => v.name === prefs.voice) ?? voices[0] ?? null;
    let i = 0;
    setPlaying(id);
    setMute(false);
    const next = () => {
      if (my !== run.current) return;
      if (i >= todo.length) {
        setPlaying(null);
        cb.current?.(null);
        return;
      }
      const text = todo[i++];
      const line = buildLine(text);
      cb.current?.(text);
      sp.current!.say(line, {
        clip: { url: voiceUrl(narratorKey(line.speak)), ms: estimateMs(line, 1), w: [] },
        voice, fallbacks: voices, rate: prefs.rate, pitch: 1,
        onWord: () => {},
        onEnd: () => window.setTimeout(next, 220),
        onSound: (s) => setMute(s.kind === "silent"),
      });
    };
    next();
  };

  useEffect(() => () => {
    run.current++;
    sp.current?.stop();
  }, []);

  return { playing, play, stop, mute };
}
