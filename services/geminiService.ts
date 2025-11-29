import { GoogleGenAI, Modality } from "@google/genai";

let aiInstance: GoogleGenAI | null = null;

const getAiInstance = () => {
  if (!aiInstance) {
    if (!process.env.API_KEY) {
      throw new Error("API Key is missing from environment variables.");
    }
    aiInstance = new GoogleGenAI({ apiKey: process.env.API_KEY });
  }
  return aiInstance;
};

export const generateSpeech = async (text: string): Promise<string> => {
  const ai = getAiInstance();
  
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash-preview-tts",
      contents: [
        {
          parts: [{ text: text }],
        },
      ],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            // 'Aoede', 'Charon', 'Fenrir', 'Kore', 'Puck', 'Zephyr'
            // Using 'Kore' as it has a good neutral tone, or 'Puck' for clarity. 
            // Let's use 'Zephyr' for a standard helpful voice.
            prebuiltVoiceConfig: { voiceName: 'Zephyr' },
          },
        },
      },
    });

    const audioData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audioData) {
      throw new Error("No audio data received from Gemini.");
    }

    return audioData;

  } catch (error) {
    console.error("Gemini TTS Error:", error);
    throw error;
  }
};
