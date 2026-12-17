import { ARC_VOICE_MAX_SECONDS, ARC_VOICE_SAMPLE_RATE } from "./arc";

// The worklet posts 20 ms frames. Include a short lead-in so the first syllable survives.
export function createArcVoiceDetector() {
  const leadIn: Float32Array[] = [];
  let speech: Float32Array[] | null = null;
  let noise = 0.006;
  let loud = 0;
  let audible = 0;
  let quiet = 0;

  return {
    push(frame: Float32Array): { recording: boolean; turn?: Float32Array[] } {
      const level = Math.sqrt(frame.reduce((sum, sample) => sum + sample * sample, 0) / frame.length);
      const talking = level > Math.min(0.085, Math.max(0.012, noise * (speech ? 2 : 2.8)));
      if (!speech) {
        leadIn.push(frame);
        if (leadIn.length > 12) leadIn.shift();
        if (!talking) noise = 0.97 * noise + 0.03 * level;
        loud = talking ? loud + 1 : 0;
        if (loud >= 4) {
          speech = leadIn.slice();
          audible = loud;
          quiet = 0;
        }
        return { recording: Boolean(speech) };
      }
      speech.push(frame);
      if (talking) audible++;
      quiet = talking ? 0 : quiet + 1;
      if (quiet < 42 && speech.length < ARC_VOICE_MAX_SECONDS * 50) return { recording: true };
      const turn = audible >= 9 ? speech.slice(0, speech.length - Math.max(0, quiet - 8)) : undefined;
      speech = null;
      leadIn.length = 0;
      loud = 0;
      return { recording: false, turn };
    },
  };
}

export function encodeArcVoiceWav(frames: readonly Float32Array[], sampleRate: number): ArrayBuffer {
  const samples = new Float32Array(frames.reduce((total, frame) => total + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    samples.set(frame, offset);
    offset += frame.length;
  }
  const ratio = sampleRate / ARC_VOICE_SAMPLE_RATE;
  const length = Math.min(ARC_VOICE_SAMPLE_RATE * ARC_VOICE_MAX_SECONDS, Math.floor(samples.length / ratio));
  const wav = new ArrayBuffer(44 + length * 2);
  const header = new DataView(wav);
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, wav.byteLength - 8, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, ARC_VOICE_SAMPLE_RATE, true);
  header.setUint32(28, ARC_VOICE_SAMPLE_RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    header.setInt16(44 + 2 * i, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return wav;
}
