import { Subtitle } from '../types';

export const decodeAudioData = async (
  base64Data: string,
  audioContext: AudioContext
): Promise<AudioBuffer> => {
  // 1. Decode Base64 string to binary string
  const binaryString = atob(base64Data);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  // 2. Process Raw PCM Data
  // Gemini TTS returns raw PCM: 16-bit Integer, Little Endian, 24000Hz, Mono.
  // It does NOT have a WAV header, so audioContext.decodeAudioData will fail.
  // We must manually convert bytes to Float32 AudioBuffer.

  const sampleRate = 24000;
  const numChannels = 1;
  
  // Create Int16 view of the bytes
  const dataInt16 = new Int16Array(bytes.buffer);
  
  // Create AudioBuffer
  const buffer = audioContext.createBuffer(numChannels, dataInt16.length, sampleRate);
  const channelData = buffer.getChannelData(0);

  // Convert Int16 [-32768, 32767] to Float32 [-1.0, 1.0]
  for (let i = 0; i < dataInt16.length; i++) {
    channelData[i] = dataInt16[i] / 32768.0;
  }

  return buffer;
};

// Remove silence from start and end of buffer
export const trimSilence = (buffer: AudioBuffer, threshold = 0.005): AudioBuffer => {
  const rawData = buffer.getChannelData(0);
  let start = 0;
  let end = rawData.length;

  // Find start
  while (start < end && Math.abs(rawData[start]) < threshold) {
    start++;
  }

  // Find end
  while (end > start && Math.abs(rawData[end - 1]) < threshold) {
    end--;
  }

  // Check if buffer is empty or fully silent
  if (start >= end) {
    // Return a minimum valid buffer
    const ctx = new OfflineAudioContext(1, 1, buffer.sampleRate);
    return ctx.createBuffer(1, 1, buffer.sampleRate);
  }

  // If no silence to trim
  if (start === 0 && end === rawData.length) {
    return buffer;
  }

  const newLength = end - start;
  // Create a new buffer with just the non-silent audio
  // We use the same context type (standard AudioContext doesn't construct buffers directly easily without context)
  // But we can just create a dummy context or use the parameters to create a structure.
  // Actually, we need an AudioContext to createBuffer usually, but OfflineAudioContext is safer for non-DOM dependent logic.
  try {
    const ctx = new OfflineAudioContext(1, newLength, buffer.sampleRate);
    const newBuffer = ctx.createBuffer(1, newLength, buffer.sampleRate);
    newBuffer.copyToChannel(rawData.subarray(start, end), 0);
    return newBuffer;
  } catch (e) {
    // Fallback if OfflineContext fails (unlikely in modern browsers)
    return buffer;
  }
};

export const fitAudioToDuration = async (
  buffer: AudioBuffer,
  targetDuration: number
): Promise<AudioBuffer> => {
  // 1. Trim silence first. This often fixes the length issue without needing speedup.
  const trimmed = trimSilence(buffer);

  // Tolerance in seconds (e.g., if it's 0.1s longer, we let it slide to avoid distortion? 
  // User asked for specific timeline fit, so we should be strict, but microscopic overlaps are inaudible)
  // Let's use 0.05s tolerance.
  if (trimmed.duration <= targetDuration + 0.05) {
    return trimmed;
  }

  // Safety check: if targetDuration is absurdly small (e.g. < 0.2s), we clamp it to avoid 10x speedup
  // which might crash the audio engine or produce noise.
  const safeTargetDuration = Math.max(targetDuration, 0.2);

  const currentDuration = trimmed.duration;
  const rate = currentDuration / safeTargetDuration;

  // Use OfflineAudioContext to render the audio at a faster playback rate
  const offlineCtx = new OfflineAudioContext(
    trimmed.numberOfChannels,
    Math.ceil(safeTargetDuration * trimmed.sampleRate),
    trimmed.sampleRate
  );

  const source = offlineCtx.createBufferSource();
  source.buffer = trimmed;
  
  // This changes pitch! High speed = High pitch (Chipmunk effect).
  // Without complex time-stretching libraries (WSOLA/Phase Vocoder), this is the standard Web Audio way.
  source.playbackRate.value = rate;
  
  source.connect(offlineCtx.destination);
  source.start(0);

  return await offlineCtx.startRendering();
};

export const mergeAudioBuffers = (
  subtitles: Subtitle[],
  sampleRate: number = 24000 // Default to 24kHz to match Gemini TTS output
): { buffer: Float32Array; duration: number } => {
  // 1. Calculate total duration based ONLY on processed items
  // This prevents creating huge empty files if only the first few lines are processed
  // but the subtitle file spans hours.
  let maxEndTime = 0;
  
  subtitles.forEach(sub => {
    if (sub.audioBuffer) {
      // Logic: Audio starts at sub.startTime.
      // If we fitted it, duration matches sub.endTime - sub.startTime.
      // If we didn't (because it was shorter), it ends earlier.
      // We trust the audioBuffer.duration.
      const audioEnd = sub.startTime + sub.audioBuffer.duration;
      if (audioEnd > maxEndTime) {
        maxEndTime = audioEnd;
      }
    }
  });

  if (maxEndTime === 0) return { buffer: new Float32Array(0), duration: 0 };

  const totalSamples = Math.ceil(maxEndTime * sampleRate);
  
  // 2. Create a single buffer
  const combinedBuffer = new Float32Array(totalSamples);

  // 3. Mix in audio
  subtitles.forEach((sub) => {
    if (sub.audioBuffer) {
      // NOTE: This assumes sub.audioBuffer.sampleRate matches the target sampleRate (24000).
      // Since we create buffers at 24000 in decodeAudioData and fitAudioToDuration, this matches.
      const startSample = Math.floor(sub.startTime * sampleRate);
      const audioData = sub.audioBuffer.getChannelData(0); 
      
      for (let i = 0; i < audioData.length; i++) {
        if (startSample + i < totalSamples) {
          // Simple additive mixing
          combinedBuffer[startSample + i] += audioData[i];
        }
      }
    }
  });

  return { buffer: combinedBuffer, duration: maxEndTime };
};

export const encodeToMp3 = (channelData: Float32Array, sampleRate: number): Blob => {
  if (!window.lamejs) {
    throw new Error('lamejs library not loaded');
  }

  const lib = window.lamejs;
  const mp3encoder = new lib.Mp3Encoder(1, sampleRate, 128); // Mono, SampleRate, 128kbps
  const mp3Data: Int8Array[] = [];
  
  // Process in chunks to avoid creating a massive Int16Array for the whole file
  // This significantly reduces memory usage for large files.
  const blockSize = 1152; // Standard mp3 block size
  const samples = new Int16Array(blockSize); 
  
  for (let i = 0; i < channelData.length; i += blockSize) {
    const end = Math.min(i + blockSize, channelData.length);
    const chunkLen = end - i;
    
    // Fill the reusable small buffer with converted PCM data
    for (let j = 0; j < chunkLen; j++) {
        let s = Math.max(-1, Math.min(1, channelData[i + j]));
        s = s < 0 ? s * 0x8000 : s * 0x7FFF;
        samples[j] = s;
    }
    
    // If the chunk is smaller than blockSize (last chunk), we slice it.
    const bufferToEncode = (chunkLen === blockSize) ? samples : samples.subarray(0, chunkLen);
    
    const mp3buf = mp3encoder.encodeBuffer(bufferToEncode);
    if (mp3buf.length > 0) {
      mp3Data.push(mp3buf);
    }
  }

  const endBuf = mp3encoder.flush();
  if (endBuf.length > 0) {
    mp3Data.push(endBuf);
  }

  return new Blob(mp3Data, { type: 'audio/mp3' });
};