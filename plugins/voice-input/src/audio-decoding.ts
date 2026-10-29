import { runProcess, validateWave } from "./backend";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_WAVE_BASE64 = 5_120_060;

/** Decode from bytes, including files whose original extension was lost. */
export const decodeAudioScript = String.raw`
import sys,json,base64,io,wave
def main():
    try:
        import av
    except ImportError:
        return {'error':'decoder-unavailable'}
    raw=base64.b64decode(json.load(sys.stdin)['audio'],validate=True)
    pcm=bytearray()
    try:
        with av.open(io.BytesIO(raw),mode='r') as container:
            if not container.streams.audio:
                return {'error':'no-audio'}
            resampler=av.AudioResampler(format='s16',layout='mono',rate=16000)
            def append(frames):
                for frame in frames:
                    pcm.extend(frame.to_ndarray().astype('<i2',copy=False).tobytes())
                    if len(pcm)>3840000:
                        raise OverflowError()
            for frame in container.decode(audio=0):
                append(resampler.resample(frame))
            append(resampler.resample(None))
    except OverflowError:
        return {'error':'too-long'}
    except Exception:
        return {'error':'invalid-audio'}
    if len(pcm)<6400:
        return {'error':'too-short'}
    output=io.BytesIO()
    with wave.open(output,'wb') as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(16000)
        writer.writeframes(pcm)
    return {'audio':base64.b64encode(output.getvalue()).decode('ascii')}
try:
    print(json.dumps(main()))
except Exception:
    print(json.dumps({'error':'invalid-audio'}))
`;

const decodeErrors: Readonly<Record<string, string>> = {
  "decoder-unavailable":
    "The audio decoder is not installed. Run local voice model setup again to update the speech runtime.",
  "too-long":
    "Audio attachments support up to 120 seconds. Split this recording into shorter files and try again.",
  "too-short":
    "The recording is too short. Choose at least 0.2 seconds of audio.",
  "no-audio":
    "This file has no audio track. Choose a WAV, MP3, or M4A recording.",
  "invalid-audio":
    "This audio file could not be decoded. Export it as WAV, MP3, or M4A and try again.",
};

export interface DecodedAudio {
  audio: string;
  durationSeconds: number;
}

export async function decodeAudioAttachment(
  bytes: Buffer,
  python: string,
  signal: AbortSignal,
  execute: typeof runProcess = runProcess,
): Promise<DecodedAudio> {
  signal.throwIfAborted();
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES)
    throw new Error("Choose an audio file of at most 25 MiB.");
  let audio = bytes.toString("base64");
  try {
    // Microphone recordings already have this exact format and need no decoder.
    validateWave(audio);
  } catch {
    let output: string;
    const decodingSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(60_000),
    ]);
    try {
      output = await execute(
        python,
        ["-c", decodeAudioScript],
        decodingSignal,
        JSON.stringify({ audio }),
        MAX_WAVE_BASE64 + 1000,
      );
    } catch {
      signal.throwIfAborted();
      if (decodingSignal.aborted)
        throw new Error("Audio decoding timed out. Try a shorter recording.");
      throw new Error(
        "The local speech runtime could not decode this file. Run local voice model setup again, then retry the recording.",
      );
    }
    signal.throwIfAborted();
    let decoded: { audio?: unknown; error?: unknown };
    try {
      decoded = JSON.parse(output);
    } catch {
      throw new Error(decodeErrors["invalid-audio"]);
    }
    if (decoded.error)
      throw new Error(
        decodeErrors[String(decoded.error)] ?? decodeErrors["invalid-audio"],
      );
    if (
      typeof decoded.audio !== "string" ||
      decoded.audio.length > MAX_WAVE_BASE64
    )
      throw new Error(decodeErrors["invalid-audio"]);
    audio = decoded.audio;
    try {
      validateWave(audio);
    } catch {
      throw new Error(decodeErrors["invalid-audio"]);
    }
  }
  return {
    audio,
    durationSeconds: (Buffer.from(audio, "base64").length - 44) / 32000,
  };
}
