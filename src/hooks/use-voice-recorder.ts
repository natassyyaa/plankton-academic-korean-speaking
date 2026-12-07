import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { friendlyError } from "@/lib/backend-errors";

export type RecorderStatus = "idle" | "recording" | "processing" | "success" | "error";
export type SpeechLanguage = "ko" | "en" | "auto";

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

function pickMime() {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

export function isRecordingSupported() {
  return typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
}

/** Records with MediaRecorder and sends the audio to /api/transcribe on stop. */
export function useVoiceRecorder(opts: { onTranscript: (text: string) => void; language?: SpeechLanguage; sessionId?: string }) {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(true);
  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    setSupported(isRecordingSupported());
    return () => streamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  const upload = useCallback(async (blob: Blob) => {
    setStatus("processing");
    try {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("not_authenticated");
      const type = blob.type.split(";")[0] || "audio/webm";
      const ext = type.includes("mp4") ? "mp4" : type.includes("ogg") ? "ogg" : "webm";
      const form = new FormData();
      form.append("file", new File([blob], `answer.${ext}`, { type }));
      form.append("language", optsRef.current.language ?? "auto");
      if (optsRef.current.sessionId) form.append("sessionId", optsRef.current.sessionId);
      const res = await fetch("/api/transcribe", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string; message?: string };
      if (!res.ok || !body.text) throw new Error(body.message ?? body.error ?? "transcription_failed");
      optsRef.current.onTranscript(body.text);
      setStatus("success");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      const friendly = friendlyError(e);
      setError(friendly.startsWith("Something went wrong") && msg && !/^[a-z_]+$/.test(msg) ? msg : friendly);
      setStatus("error");
    }
  }, []);

  const start = useCallback(async () => {
    setError(null);
    if (!isRecordingSupported()) {
      setSupported(false);
      setError("Your browser doesn't support voice recording. Please use a recent Chrome or Safari, or type your answer.");
      setStatus("error");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = pickMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks.current, { type: rec.mimeType || mime || "audio/webm" });
        void upload(blob);
      };
      recRef.current = rec;
      rec.start(250);
      setStatus("recording");
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      setError(
        name === "NotAllowedError" || name === "SecurityError"
          ? "Microphone access was blocked. Allow the microphone in your browser settings and try again."
          : name === "NotFoundError"
            ? "No microphone was found. Please connect one and try again."
            : "Couldn't start the microphone. Please try again.",
      );
      setStatus("error");
    }
  }, [upload]);

  const stop = useCallback(() => {
    if (recRef.current?.state === "recording") recRef.current.stop();
  }, []);

  return { status, error, supported, start, stop };
}
