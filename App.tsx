import React, { useState, useRef, useEffect } from 'react';
import { Upload, FileText, Wand2, Download, AlertTriangle, PlayCircle, StopCircle, RefreshCw, Volume2, Loader2 } from 'lucide-react';
import { Subtitle, ProcessingStats } from './types';
import { parseSRT } from './utils/srtParser';
import { generateSpeech } from './services/geminiService';
import { decodeAudioData, mergeAudioBuffers, encodeToMp3, fitAudioToDuration } from './utils/audioProcessor';
import { SubtitleItem } from './components/SubtitleItem';

const CONCURRENT_REQUESTS = 3;
// Gemini TTS output sample rate is 24000Hz
const SAMPLE_RATE = 24000;

const App: React.FC = () => {
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);
  const [stats, setStats] = useState<ProcessingStats>({ total: 0, completed: 0, failed: 0, isProcessing: false });
  const [dragActive, setDragActive] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  
  // Refs for managing audio context and processing queue
  const audioContextRef = useRef<AudioContext | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);

  // Initialize AudioContext
  useEffect(() => {
    // Browser AudioContext (usually 44.1k or 48k)
    // We can use it to play buffers of any sample rate (browser resamples automatically)
    audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    return () => {
      audioContextRef.current?.close();
    };
  }, []);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement> | React.DragEvent) => {
    event.preventDefault();
    setDragActive(false);

    let file: File | undefined;
    if ('files' in event.target && event.target.files) {
      file = event.target.files[0];
    } else if ('dataTransfer' in event) {
      file = event.dataTransfer.files[0];
    }

    if (!file) return;

    const readFile = (encoding: string): Promise<string> => {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result as string);
        reader.onerror = (e) => reject(e);
        reader.readAsText(file!, encoding);
      });
    };

    try {
      let parsed: Subtitle[] = [];
      let usedEncoding = 'UTF-8';

      // 1. Try UTF-8 first (Standard)
      let text = await readFile('UTF-8');
      
      // Check for common decoding error character (Replacement Character )
      const hasEncodingError = text.includes('\ufffd');
      
      parsed = parseSRT(text);

      // 2. If UTF-8 fails (empty or encoding errors), try GBK (Simplified Chinese)
      if (parsed.length === 0 || hasEncodingError) {
        console.log(`UTF-8 parsing unsatisfactory. Trying GBK...`);
        try {
            const textGBK = await readFile('GBK');
            const parsedGBK = parseSRT(textGBK);
            if (parsedGBK.length > 0) {
                parsed = parsedGBK;
                usedEncoding = 'GBK';
            }
        } catch (e) {
            console.warn("GBK read failed", e);
        }
      }

      // 3. If GBK also fails, try Big5 (Traditional Chinese)
      if (parsed.length === 0 && usedEncoding !== 'GBK') {
        console.log("GBK parsing failed, trying Big5...");
        try {
            const textBig5 = await readFile('Big5');
            const parsedBig5 = parseSRT(textBig5);
            if (parsedBig5.length > 0) {
                parsed = parsedBig5;
                usedEncoding = 'Big5';
            }
        } catch (e) {
            console.warn("Big5 read failed", e);
        }
      }

      if (parsed.length > 0) {
        console.log(`Successfully parsed ${parsed.length} subtitles using ${usedEncoding}`);
        setSubtitles(parsed);
        setStats({ total: parsed.length, completed: 0, failed: 0, isProcessing: false });
      } else {
        alert("Could not parse subtitles. Please ensure the file is a valid .srt file.");
      }
    } catch (err) {
      console.error("Error reading file:", err);
      alert("Failed to read file.");
    }
  };

  const startProcessing = () => {
    abortControllerRef.current = new AbortController();
    setStats(prev => ({ ...prev, isProcessing: true }));
    runBatchLoop();
  };

  const stopProcessing = () => {
    abortControllerRef.current?.abort();
    setStats(prev => ({ ...prev, isProcessing: false }));
    setSubtitles(prev => prev.map(s => s.status === 'generating' ? { ...s, status: 'idle' } : s));
  };

  const runBatchLoop = async () => {
    const idsToProcess = subtitles
      .filter(s => s.status === 'idle' || s.status === 'error')
      .map(s => s.id);

    for (let i = 0; i < idsToProcess.length; i += CONCURRENT_REQUESTS) {
      if (abortControllerRef.current?.signal.aborted) break;

      const batchIds = idsToProcess.slice(i, i + CONCURRENT_REQUESTS);
      
      setSubtitles(prev => prev.map(s => batchIds.includes(s.id) ? { ...s, status: 'generating' } : s));

      await Promise.all(batchIds.map(async (id) => {
        const item = subtitles.find(s => s.id === id);
        if (!item) return;

        try {
          const base64Audio = await generateSpeech(item.text);
          // Decodes raw PCM to AudioBuffer
          let buffer = await decodeAudioData(base64Audio, audioContextRef.current!);
          
          // Fit audio to duration
          const targetDuration = item.endTime - item.startTime;
          // Only process if targetDuration is valid (>0)
          if (targetDuration > 0) {
             try {
                buffer = await fitAudioToDuration(buffer, targetDuration);
             } catch (fitErr) {
                console.warn("Could not fit audio to duration, using original", fitErr);
             }
          }

          setSubtitles(prev => prev.map(s => s.id === id ? { ...s, status: 'completed', audioBuffer: buffer } : s));
          setStats(prev => ({ ...prev, completed: prev.completed + 1 }));
        } catch (error) {
          console.error(`Error processing ${id}`, error);
          setSubtitles(prev => prev.map(s => s.id === id ? { ...s, status: 'error' } : s));
          setStats(prev => ({ ...prev, failed: prev.failed + 1 }));
        }
      }));
    }
    
    setStats(prev => ({ ...prev, isProcessing: false }));
  };

  const handleDownload = () => {
    if (!audioContextRef.current) return;
    
    setIsExporting(true);

    // Use setTimeout to allow the UI to render the "Exporting..." state
    // before the main thread gets blocked by the synchronous encoding.
    setTimeout(() => {
        try {
            // Merge using 24000Hz (matching TTS output)
            const { buffer } = mergeAudioBuffers(subtitles, SAMPLE_RATE);
            
            if (buffer.length === 0) {
              alert("No generated audio found. Please process subtitles first.");
              setIsExporting(false);
              return;
            }

            // Encode to MP3 at 24000Hz
            const mp3Blob = encodeToMp3(buffer, SAMPLE_RATE);
            
            const url = URL.createObjectURL(mp3Blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `dubbed_audio_${Date.now()}.mp3`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        } catch (e) {
            console.error("Encoding error", e);
            alert("Failed to create MP3. Please check console for errors.");
        } finally {
            setIsExporting(false);
        }
    }, 50);
  };

  const handlePreview = (subtitle: Subtitle) => {
    if (!subtitle.audioBuffer || !audioContextRef.current) return;
    if (previewSourceRef.current) {
      previewSourceRef.current.stop();
    }
    const source = audioContextRef.current.createBufferSource();
    source.buffer = subtitle.audioBuffer;
    source.connect(audioContextRef.current.destination);
    source.start();
    previewSourceRef.current = source;
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-20">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-10 shadow-sm">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-600 rounded-lg">
              <Volume2 className="w-6 h-6 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-violet-600">
                Gemini SRT Dubbing
              </h1>
              <p className="text-xs text-slate-500">AI-Powered Subtitle to Speech</p>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
             {stats.completed > 0 && !stats.isProcessing && (
               <button
                 onClick={handleDownload}
                 disabled={isExporting}
                 className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all shadow-lg hover:shadow-xl ${
                   isExporting 
                     ? 'bg-slate-700 text-slate-300 cursor-wait' 
                     : 'bg-slate-900 hover:bg-slate-800 text-white'
                 }`}
               >
                 {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                 {isExporting ? 'Exporting...' : 'Download MP3'}
               </button>
             )}
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-8">
        {subtitles.length === 0 ? (
          <div 
            className={`border-2 border-dashed rounded-2xl p-12 text-center transition-all ${
              dragActive ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-white'
            }`}
            onDragEnter={() => setDragActive(true)}
            onDragLeave={() => setDragActive(false)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleFileUpload}
          >
            <div className="w-16 h-16 bg-indigo-50 rounded-full flex items-center justify-center mx-auto mb-4 text-indigo-600">
              <Upload className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-semibold mb-2">Upload .srt file</h3>
            <p className="text-slate-500 mb-6 max-w-sm mx-auto">
              Drag and drop your subtitle file here (supports UTF-8, GBK, Big5).
            </p>
            <label className="inline-block">
              <input 
                type="file" 
                accept=".srt,.txt" 
                className="hidden" 
                onChange={handleFileUpload} 
              />
              <span className="cursor-pointer bg-indigo-600 hover:bg-indigo-700 text-white px-6 py-3 rounded-xl font-medium transition-colors">
                Select File
              </span>
            </label>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="md:col-span-1 space-y-6">
              <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm sticky top-24">
                <h3 className="font-semibold text-slate-800 mb-4 flex items-center gap-2">
                  <Wand2 className="w-4 h-4 text-indigo-500" />
                  Status
                </h3>
                
                <div className="space-y-4 mb-6">
                  <div className="flex justify-between text-sm text-slate-600">
                    <span>Total</span>
                    <span className="font-mono font-medium">{stats.total}</span>
                  </div>
                  <div className="flex justify-between text-sm text-green-600">
                    <span>Done</span>
                    <span className="font-mono font-medium">{stats.completed}</span>
                  </div>
                  <div className="flex justify-between text-sm text-red-600">
                    <span>Failed</span>
                    <span className="font-mono font-medium">{stats.failed}</span>
                  </div>
                  
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div 
                      className="h-full bg-indigo-500 transition-all duration-300 ease-out"
                      style={{ width: `${stats.total ? (stats.completed / stats.total) * 100 : 0}%` }}
                    />
                  </div>
                </div>

                {!stats.isProcessing ? (
                  <button 
                    onClick={startProcessing}
                    disabled={stats.completed === stats.total}
                    className={`w-full flex items-center justify-center gap-2 py-3 rounded-xl font-medium transition-colors ${
                      stats.completed === stats.total
                      ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                      : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md hover:shadow-lg'
                    }`}
                  >
                    {stats.completed > 0 && stats.completed < stats.total ? <RefreshCw className="w-4 h-4"/> : <PlayCircle className="w-5 h-5" />}
                    {stats.completed > 0 ? 'Resume' : 'Start Processing'}
                  </button>
                ) : (
                  <button 
                    onClick={stopProcessing}
                    className="w-full flex items-center justify-center gap-2 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 py-3 rounded-xl font-medium transition-colors"
                  >
                    <StopCircle className="w-5 h-5" />
                    Stop
                  </button>
                )}
                
                <div className="mt-6 pt-6 border-t border-slate-100">
                  <button 
                    onClick={() => {
                        setSubtitles([]);
                        setStats({ total: 0, completed: 0, failed: 0, isProcessing: false });
                    }} 
                    className="text-slate-400 hover:text-slate-600 text-sm w-full text-center"
                  >
                    Upload different file
                  </button>
                </div>
              </div>
            </div>

            <div className="md:col-span-2">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
                  <h3 className="font-semibold text-slate-800 flex items-center gap-2">
                    <FileText className="w-4 h-4 text-slate-400" />
                    Subtitles
                  </h3>
                  <span className="text-xs text-slate-500 bg-white border border-slate-200 px-2 py-1 rounded-md">
                    Detected: {subtitles.length > 0 ? 'Success' : 'None'}
                  </span>
                </div>
                <div className="max-h-[600px] overflow-y-auto custom-scrollbar p-4">
                  {subtitles.map((sub, idx) => (
                    <SubtitleItem 
                      key={idx} 
                      subtitle={sub} 
                      onPreview={handlePreview}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default App;