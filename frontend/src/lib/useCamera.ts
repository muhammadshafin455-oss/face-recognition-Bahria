import { useCallback, useEffect, useRef, useState } from "react";

export type CameraState = "idle" | "starting" | "live" | "denied" | "unavailable" | "error" | "disconnected";

export interface UseCamera {
  videoRef: React.RefObject<HTMLVideoElement>;
  state: CameraState;
  error: string | null;
  devices: MediaDeviceInfo[];
  start: (deviceId?: string) => Promise<void>;
  stop: () => void;
  refreshDevices: () => Promise<void>;
  /** Encode the current video frame as JPEG (max width keeps payload bounded). */
  capture: (maxWidth?: number, quality?: number) => Promise<Blob | null>;
}

/** Camera access only starts on explicit `start()`; all tracks are stopped on `stop()` and unmount. */
export function useCamera(): UseCamera {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<CameraState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    setDevices(all.filter((d) => d.kind === "videoinput"));
  }, []);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setState("idle");
  }, []);

  const start = useCallback(
    async (deviceId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setState("unavailable");
        setError("This browser cannot access a camera. Camera access requires HTTPS or localhost.");
        return;
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      setState("starting");
      setError(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        streamRef.current = stream;
        stream.getVideoTracks().forEach((t) =>
          t.addEventListener("ended", () => {
            setState("disconnected");
            setError("The camera was disconnected. Reconnect it and select Retry camera.");
          }),
        );
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setState("live");
        await refreshDevices();
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        if (name === "NotAllowedError" || name === "SecurityError") {
          setState("denied");
          setError("Camera permission was denied. Allow camera access in the browser's site settings, or use manual attendance.");
        } else if (name === "NotFoundError" || name === "OverconstrainedError") {
          setState("unavailable");
          setError("No camera was found. Connect a camera, or use manual attendance.");
        } else if (name === "NotReadableError") {
          setState("error");
          setError("The camera is in use by another application.");
        } else {
          setState("error");
          setError(e instanceof Error ? e.message : "Could not start the camera.");
        }
      }
    },
    [refreshDevices],
  );

  const capture = useCallback(async (maxWidth = 960, quality = 0.82): Promise<Blob | null> => {
    const v = videoRef.current;
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    const scale = Math.min(1, maxWidth / v.videoWidth);
    const w = Math.round(v.videoWidth * scale);
    const h = Math.round(v.videoHeight * scale);
    const c = canvasRef.current ?? (canvasRef.current = document.createElement("canvas"));
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, w, h);
    return new Promise((resolve) => c.toBlob((b) => resolve(b), "image/jpeg", quality));
  }, []);

  useEffect(() => {
    void refreshDevices().catch(() => undefined);
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [refreshDevices]);

  return { videoRef, state, error, devices, start, stop, refreshDevices, capture };
}
