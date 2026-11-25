// ============================================================
//  Just Us — call link quality (pure helpers)
//
//  WebRTC getStats reports *cumulative* packets lost. On a 30-min
//  call, a rough patch in minute 2 gets diluted into a low average,
//  so the engine never drops bitrate when the current link is bad.
//  These helpers compare consecutive samples instead.
// ============================================================

export type LinkQuality = "good" | "fair" | "poor";

export interface PacketSample {
  packetsLost: number;
  packetsReceived: number;
}

/** Loss percentage between two cumulative samples, or null on the first one. */
export function intervalPacketLoss(
  previous: PacketSample | null | undefined,
  current: PacketSample,
): number | null {
  if (!previous) return null;
  const lost = Math.max(0, current.packetsLost - previous.packetsLost);
  const received = Math.max(0, current.packetsReceived - previous.packetsReceived);
  const total = lost + received;
  if (total <= 0) return null;
  return (lost / total) * 100;
}

export interface LinkSample {
  /** Interval loss %, or null when the browser did not report it. */
  lossPct: number | null;
  /** Round-trip time in seconds. */
  rttSeconds: number;
  /** Jitter in seconds. */
  jitterSeconds: number;
}

/**
 * Verdict thresholds are intentionally conservative: a brief spike should
 * not drop video quality. The engine additionally requires a streak of
 * samples before changing the bitrate ladder.
 */
export function judgeCallQuality(sample: LinkSample): LinkQuality {
  const { lossPct, rttSeconds, jitterSeconds } = sample;
  const loss = lossPct ?? 0;
  if (loss > 10 || rttSeconds > 1.2 || jitterSeconds > 0.4) return "poor";
  if (loss > 4 || rttSeconds > 0.6 || jitterSeconds > 0.2) return "fair";
  return "good";
}

/** Short user-facing label; never claims a call is perfect. */
export function callQualityLabel(quality: LinkQuality | "unknown"): string | null {
  if (quality === "poor") return "Weak connection — audio may break up";
  if (quality === "fair") return "Connection is unstable";
  return null;
}
