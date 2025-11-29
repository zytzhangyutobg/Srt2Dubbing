export interface Subtitle {
  id: string;
  startTime: number; // in seconds
  endTime: number; // in seconds
  text: string;
  status: 'idle' | 'generating' | 'completed' | 'error';
  audioBuffer?: AudioBuffer;
}

export interface ProcessingStats {
  total: number;
  completed: number;
  failed: number;
  isProcessing: boolean;
}

// Global declaration for lamejs loaded via script tag
declare global {
  interface Window {
    lamejs: any;
  }
}
