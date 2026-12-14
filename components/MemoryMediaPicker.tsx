"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, ImagePlus, Video } from "lucide-react";
import { validateMemoryFile } from "@/lib/memories";

const actionClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 text-sm font-medium hover:bg-white/10";
type CaptureMode = "photo" | "video";

function Webcam({ mode, onFile, onClose }: { mode: CaptureMode; onFile: (file: File) => void; onClose: () => void }) {
  const preview = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia || (mode === "video" && typeof MediaRecorder === "undefined")) {
      setError("Camera capture is unavailable here. You can still choose a file from your device.");
      return;
    }

    let closed = false;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: mode === "photo" ? 3840 : 1280 } }, audio: mode === "video" })
      .then((media) => {
        if (closed) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        stream.current = media;
        if (preview.current) preview.current.srcObject = media;
      })
      .catch(() => {
        if (!closed) setError("Couldn’t open the camera. Check permissions or choose a file from your device.");
      });

    return () => {
      closed = true;
      if (timer.current) clearTimeout(timer.current);
      if (recorder.current) {
        recorder.current.onstop = null;
        recorder.current.onerror = null;
        if (recorder.current.state !== "inactive") recorder.current.stop();
      }
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, [mode]);

  function takePhoto() {
    const video = preview.current;
    if (!video?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (blob && stream.current?.active) onFile(new File([blob], "memory.png", { type: "image/png" }));
    }, "image/png");
  }

  function toggleRecording() {
    if (recorder.current?.state === "recording") {
      recorder.current.stop();
      return;
    }
    if (!stream.current) return;

    try {
      const type = ["video/mp4", "video/webm"].find((format) => MediaRecorder.isTypeSupported(format));
      const capture = new MediaRecorder(stream.current, { mimeType: type, videoBitsPerSecond: 3_000_000 });
      const chunks: Blob[] = [];
      recorder.current = capture;
      capture.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      capture.onerror = () => {
        setError("Couldn’t record the video. Try again or choose a file from your device.");
        if (timer.current) clearTimeout(timer.current);
        capture.onstop = null;
        setRecording(false);
      };
      capture.onstop = () => {
        if (timer.current) clearTimeout(timer.current);
        setRecording(false);
        const mime = capture.mimeType.split(";")[0];
        const extension = mime === "video/mp4" ? "mp4" : "webm";
        onFile(new File(chunks, `memory.${extension}`, { type: mime }));
      };
      capture.start();
      setRecording(true);
      timer.current = setTimeout(() => {
        if (capture.state === "recording") capture.stop();
      }, 59_500);
    } catch {
      setError("Recording isn’t available on this browser. You can still choose a video from your device.");
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-white/10 p-3">
      <video ref={preview} autoPlay muted playsInline onCanPlay={() => setReady(true)} className="max-h-64 w-full rounded-lg bg-black object-contain" />
      {!ready && !error && <p role="status" className="text-sm text-white/70">Waiting for the camera…</p>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onClose} className={actionClass}>Close camera</button>
        <button type="button" disabled={!ready || Boolean(error)} onClick={mode === "photo" ? takePhoto : toggleRecording} className={`${actionClass} disabled:opacity-50`}>
          {mode === "photo" ? "Take photo" : recording ? "Stop recording" : "Start recording"}
        </button>
      </div>
    </div>
  );
}

export default function MemoryMediaPicker({ onChange }: { onChange: (file: File) => void }) {
  const device = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState<CaptureMode | null>(null);
  const [error, setError] = useState("");

  function select(file?: File) {
    if (!file) return;
    const issue = validateMemoryFile(file);
    setError(issue ?? "");
    setCamera(null);
    if (!issue) onChange(file);
  }

  function openCamera(mode: CaptureMode) {
    setError("");
    if (window.matchMedia("(pointer: coarse)").matches) {
      (mode === "photo" ? photo : video).current?.click();
    } else {
      setCamera(mode);
    }
  }

  const readInput = (event: React.ChangeEvent<HTMLInputElement>) => {
    select(event.currentTarget.files?.[0]);
    event.currentTarget.value = "";
  };

  return (
    <div className="space-y-3">
      <input ref={device} hidden type="file" accept="image/*,video/*" onChange={readInput} />
      <input ref={photo} hidden type="file" accept="image/*" capture="environment" onChange={readInput} />
      <input ref={video} hidden type="file" accept="video/*" capture="environment" onChange={readInput} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className={actionClass} onClick={() => { setCamera(null); device.current?.click(); }}><ImagePlus size={17} aria-hidden="true" />Choose from device</button>
        <button type="button" className={actionClass} onClick={() => openCamera("photo")}><Camera size={17} aria-hidden="true" />Take photo</button>
        <button type="button" className={actionClass} onClick={() => openCamera("video")}><Video size={17} aria-hidden="true" />Record video</button>
      </div>
      {camera && <Webcam key={camera} mode={camera} onFile={select} onClose={() => setCamera(null)} />}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
    </div>
  );
}
