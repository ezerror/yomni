export function encodeWave(samples: Float32Array, sampleRate: number): string {
  const count = Math.floor((samples.length * 16000) / sampleRate);
  const bytes = new Uint8Array(44 + count * 2);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, text: string) =>
    [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  label(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  label(8, "WAVE");
  label(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, "data");
  view.setUint32(40, count * 2, true);
  // Average each source interval when reducing the sample rate.
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * sampleRate) / 16000);
    const end = Math.min(
      samples.length,
      Math.max(start + 1, Math.floor(((i + 1) * sampleRate) / 16000)),
    );
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j]!;
    const value = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(
      44 + i * 2,
      Math.round(value * (value < 0 ? 32768 : 32767)),
      true,
    );
  }
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

export async function captureAudio(
  maxSeconds: number,
  ended: () => void,
  onLevel: (level: number) => void = () => {},
) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    video: false,
  });
  let context: AudioContext | undefined;
  try {
    context = new AudioContext();
    await context.resume();
    const source = context.createMediaStreamSource(stream);
    // A host-owned processor keeps microphone access out of plugin documents.
    const processor = context.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    let length = 0,
      closed = false,
      drained = 0;
    const snapshot = (start = 0) => {
      const samples = new Float32Array(length - start);
      let offset = 0;
      for (const chunk of chunks) {
        const from = Math.max(0, start - offset);
        if (from < chunk.length)
          samples.set(chunk.subarray(from), Math.max(0, offset - start));
        offset += chunk.length;
      }
      return encodeWave(samples, context!.sampleRate);
    };
    processor.onaudioprocess = (event) => {
      if (closed) return;
      const input = event.inputBuffer.getChannelData(0);
      let power = 0;
      for (const sample of input) power += sample * sample;
      onLevel(Math.min(1, Math.sqrt(power / input.length) * 6));
      const remaining = Math.floor(maxSeconds * context!.sampleRate) - length;
      if (remaining > 0) {
        const chunk = input.slice(0, remaining);
        chunks.push(chunk);
        length += chunk.length;
      }
      if (remaining <= input.length) ended();
    };
    source.connect(processor);
    processor.connect(context.destination);
    const timer = window.setTimeout(ended, maxSeconds * 1000);
    return {
      /** Drain only newly captured samples. Leave short tails for the next call. */
      drain() {
        if (closed || length - drained < context!.sampleRate * 0.2) return "";
        const wave = snapshot(drained);
        drained = length;
        return wave;
      },
      finish(cancel = false) {
        if (closed) return "";
        closed = true;
        clearTimeout(timer);
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        stream.getTracks().forEach((track) => track.stop());
        const rate = context!.sampleRate;
        void context!.close();
        if (cancel) return "";
        if (length < rate * 0.2) throw new Error("Recording is too short");
        return snapshot();
      },
    };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    if (context) void context.close();
    throw error;
  }
}
