/** Waveform peaks and tempo detection. The DSP part works on plain Float32Arrays (testable in Node). */

export interface AudioAnalysis {
  duration: number;
  sampleRate: number;
  mono: Float32Array;
  /** Max |amplitude| per bucket, `peaksPerSecond` buckets per second. */
  peaks: Float32Array;
  peaksPerSecond: number;
}

export const PEAKS_PER_SECOND = 200;

export function mixToMono(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) out[i] += data[i] / buffer.numberOfChannels;
  }
  return out;
}

export function computePeaks(mono: Float32Array, sampleRate: number, peaksPerSecond = PEAKS_PER_SECOND): Float32Array {
  const bucket = sampleRate / peaksPerSecond;
  const n = Math.ceil(mono.length / bucket);
  const peaks = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const end = Math.min(mono.length, Math.floor((i + 1) * bucket));
    for (let j = Math.floor(i * bucket); j < end; j++) {
      const v = Math.abs(mono[j]);
      if (v > m) m = v;
    }
    peaks[i] = m;
  }
  return peaks;
}

export async function analyzeAudio(data: ArrayBuffer): Promise<AudioAnalysis> {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  try {
    const buffer = await ctx.decodeAudioData(data);
    const mono = mixToMono(buffer);
    return { duration: buffer.duration, sampleRate: buffer.sampleRate, mono, peaks: computePeaks(mono, buffer.sampleRate), peaksPerSecond: PEAKS_PER_SECOND };
  } finally {
    void ctx.close();
  }
}

export interface TempoEstimate {
  bpm: number;
  /** Seconds (relative to the analysed signal) of a beat. */
  offset: number;
  /** Peak-to-mean ratio of the tempo score; < ~1.5 means "guess". */
  confidence: number;
}

/**
 * Pick a representative two-minute section of the audible source. Score the existing waveform
 * in one-second blocks; breadth of rhythmic material matters more than a single loud hit.
 */
export function detectSongGrid(a: AudioAnalysis, start: number, sourceIn = 0): TempoEstimate | null {
  const { sampleRate, mono, peaks, peaksPerSecond: pps } = a;
  const first = Math.max(0, Math.round(sourceIn * sampleRate));
  const seconds = (mono.length - first) / sampleRate;
  if (!(seconds >= 4 && Number.isFinite(seconds))) return null;
  const window = 120;
  let head = first;
  if (seconds > window && pps > 0 && peaks.length) {
    const scores: number[] = [];
    // Hold peaks for 25 ms so a sustained bass note's waveform does not count as repeated attacks.
    const hold = Math.max(1, Math.round(pps * 0.025));
    let best = 0, sum = 0;
    for (let second = 0; second < Math.floor(seconds); second++) {
      const lo = Math.floor((first / sampleRate + second) * pps);
      const hi = Math.min(peaks.length, Math.floor((first / sampleRate + second + 1) * pps));
      let level = 0, change = 0, prev = 0;
      for (let i = lo; i < hi; i += hold) {
        let peak = 0;
        const end = Math.min(hi, i + hold);
        for (let j = i; j < end; j++) peak = Math.max(peak, peaks[j]);
        level += peak ** 2;
        if (i > lo) change += Math.max(0, peak - prev) ** 2;
        prev = peak;
      }
      const count = Math.ceil((hi - lo) / hold);
      const score = Math.log1p(20 * Math.sqrt(level / Math.max(1, count))) * Math.min(1, Math.sqrt(change / Math.max(1e-8, level)) * 8);
      scores.push(score);
      sum += score;
      if (second >= window) sum -= scores[second - window];
      // Keep the earlier section when rhythmic coverage is practically tied.
      if (second >= window - 1 && sum > best * 1.01) {
        best = sum;
        head = first + Math.round((second + 1 - window) * sampleRate);
      }
    }
  }
  const est = detectTempo(mono.subarray(head, head + Math.round(window * sampleRate)), sampleRate);
  if (!est) return null;
  const beat = 60 / est.bpm;
  const position = start + head / sampleRate - sourceIn + est.offset;
  return { ...est, offset: ((position % beat) + beat) % beat };
}

/** Separate bass and treble transients so a sustained note cannot mask a hit in another band. */
function onsets(mono: Float32Array, factor: number, sr: number, hop: number, frames: number): Float32Array[] {
  const bands = [new Float32Array(frames), new Float32Array(frames), new Float32Array(frames)];
  const low = 1 - Math.exp((-2 * Math.PI * 180) / sr);
  const high = 1 - Math.exp((-2 * Math.PI * 1300) / sr);
  let bass = 0, bass2 = 0, treble = 0, treble2 = 0, peak = 0;
  for (let f = 0, i = 0; f < frames; f++) {
    let b = 0, full = 0, h = 0;
    for (let k = 0; k < hop; k++) {
      // Average rather than skipping samples when downsampling.
      let v = 0;
      for (let n = 0; n < factor; n++) v += mono[i++];
      v /= factor;
      bass += low * (v - bass);
      bass2 += low * (bass - bass2);
      treble += high * (v - treble);
      treble2 += high * (v - treble - treble2);
      b += bass2 * bass2;
      full += v * v;
      h += (v - treble - treble2) ** 2;
    }
    bands[0][f] = b;
    bands[1][f] = full;
    bands[2][f] = h;
    peak = Math.max(peak, full);
  }
  if (!(peak > hop * 1e-12)) return [];
  const w = Math.round((0.25 * sr) / hop);
  return bands.map((band, k) => {
    const flux = new Float32Array(frames);
    // A three-hop triangular window suppresses level oscillations of sustained bass notes.
    let prev = 0;
    for (let f = 1; f < frames - 1; f++) {
      const e = Math.log1p((band[f - 1] + 2 * band[f] + band[f + 1]) / (4 * peak * 0.0005));
      if (f > 1) flux[f] = Math.max(0, e - prev - 0.035);
      prev = e;
    }
    const onset = new Float32Array(frames);
    let acc = 0;
    for (let f = 0; f < frames + w; f++) {
      if (f < frames) acc += flux[f];
      if (f > 2 * w) acc -= flux[f - 2 * w - 1];
      if (f >= w) onset[f - w] = Math.max(0, flux[f - w] - acc / (2 * w + 1));
    }
    // Widen hits so that periods between hop multiples still correlate.
    const smooth = new Float32Array(frames);
    const weight = [1.35, 0.65, 1][k];
    for (let f = 2; f < frames - 2; f++) {
      smooth[f] = weight * (onset[f - 2] + 2 * onset[f - 1] + 3 * onset[f] + 2 * onset[f + 1] + onset[f + 2]) / 9;
    }
    return smooth;
  });
}

/** Multi-band onset autocorrelation for tempo, then a comb filter for the phase. */
export function detectTempo(mono: Float32Array, sampleRate: number, minBpm = 70, maxBpm = 180): TempoEstimate | null {
  if (!(sampleRate > 0 && minBpm > 0 && maxBpm >= minBpm && Number.isFinite(maxBpm))) return null;
  const factor = Math.max(1, Math.floor(sampleRate / 11025));
  const sr = sampleRate / factor;
  const hop = Math.max(1, Math.round(sr * 0.01));
  const hopSec = hop / sr;
  const n = Math.floor(mono.length / factor);
  const frames = Math.floor(n / hop);
  if (frames < 400) return null;
  const bands = onsets(mono, factor, sr, hop, frames);
  if (!bands.length) return null;
  const smooth = new Float32Array(frames);
  for (const band of bands) for (let f = 0; f < frames; f++) smooth[f] += band[f];
  // Flat tones can produce a small periodic ripple at the hop rate. Require distinct attacks
  // before interpreting a correlation peak (or a pair of isolated noises) as a beat grid.
  const attack = Math.max(0.025, Math.min(0.1, 2.7 * smooth.reduce((sum, v) => sum + v, 0) / frames));
  let hits = 0;
  for (let i = 3; i < frames - 3 && hits < 3; i++) {
    if (smooth[i] < attack) continue;
    hits++;
    i += Math.ceil(0.12 / hopSec);
  }
  if (hits < 3) return null;

  const acf = (lag: number) => {
    if (lag < 0 || lag >= frames) return 0;
    let s = 0;
    // Only correlate like with like: a hi-hat between kicks need not double the tempo.
    for (const band of bands) for (let f = 0; f + lag < frames; f++) s += band[f] * band[f + lag];
    return s / (frames - lag);
  };
  const minLag = Math.max(1, Math.floor(60 / maxBpm / hopSec));
  const maxLag = Math.min(Math.floor(frames / 3), Math.ceil(60 / minBpm / hopSec));
  const scores: number[] = [];
  let bestLag = minLag;
  let best = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = 60 / (lag * hopSec);
    const prior = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2);
    const s = (acf(lag) + 0.5 * acf(2 * lag)) * prior;
    scores.push(s);
    if (s > best) {
      best = s;
      bestLag = lag;
    }
  }
  // No recurring pulse: keep the current grid instead of returning the first tempo in the search.
  if (!(best > 0)) return null;
  // A pulse train is also periodic at twice its period. If the half lag is about as strong,
  // the faster tempo is the real one (e.g. 174 BPM would otherwise come out as 87).
  const acfNear = (lag: number) => Math.max(acf(lag - 1), acf(lag), acf(lag + 1));
  while (60 / ((bestLag / 2) * hopSec) <= maxBpm + 1 && acfNear(Math.round(bestLag / 2)) >= 0.8 * acfNear(bestLag)) {
    bestLag = Math.round(bestLag / 2);
  }
  // The ACF only resolves whole hops (~1 BPM at 140). Refine tempo and phase together with a comb
  // filter over the interpolated envelope: ±2 % around the coarse tempo in 0.01 BPM steps.
  const at = (x: number) => {
    const i0 = Math.floor(x);
    const fr = x - i0;
    return i0 + 1 < frames ? smooth[i0] * (1 - fr) + smooth[i0 + 1] * fr : 0;
  };
  const coarse = 60 / (bestLag * hopSec);
  let bpm = coarse;
  let phase = 0;
  let bestComb = -Infinity;
  const low = Math.max(Math.round(coarse * 98), Math.ceil(minBpm * 100));
  const high = Math.min(Math.round(coarse * 102), Math.floor(maxBpm * 100));
  if (low > high) return null;
  for (let i = low; i <= high; i++) {
    const cand = i / 100;
    const period = 60 / cand / hopSec;
    for (let ph = 0; ph < period; ph += 0.5) {
      let s = 0;
      for (let t = ph; t < frames - 1; t += period) s += at(t);
      if (s > bestComb) {
        bestComb = s;
        bpm = cand;
        phase = ph;
      }
    }
  }
  const rounded = Math.round(bpm);
  if (rounded >= minBpm && rounded <= maxBpm && Math.abs(bpm - rounded) < 0.02) bpm = rounded;

  const mean = scores.reduce((x, y) => x + y, 0) / scores.length;
  // A transient first enters the triangular energy window near its right edge.
  const beat = 60 / bpm;
  const offset = ((((phase + 1) * hopSec) % beat) + beat) % beat;
  return { bpm, offset, confidence: mean > 0 ? best / mean : 0 };
}
