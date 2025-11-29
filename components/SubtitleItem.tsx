import React from 'react';
import { Subtitle } from '../types';
import { Play, Loader2, CheckCircle, AlertCircle, Clock } from 'lucide-react';

interface SubtitleItemProps {
  subtitle: Subtitle;
  onPreview: (subtitle: Subtitle) => void;
}

const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 100);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
};

export const SubtitleItem: React.FC<SubtitleItemProps> = ({ subtitle, onPreview }) => {
  const getStatusIcon = () => {
    switch (subtitle.status) {
      case 'generating':
        return <Loader2 className="w-5 h-5 text-blue-500 animate-spin" />;
      case 'completed':
        return <CheckCircle className="w-5 h-5 text-green-500" />;
      case 'error':
        return <AlertCircle className="w-5 h-5 text-red-500" />;
      default:
        return <div className="w-5 h-5 rounded-full border-2 border-slate-300" />;
    }
  };

  return (
    <div className={`flex items-center p-3 mb-2 bg-white rounded-lg border transition-all ${
      subtitle.status === 'generating' ? 'border-blue-300 shadow-md' : 'border-slate-200 hover:border-slate-300'
    }`}>
      {/* Status */}
      <div className="mr-4 flex-shrink-0" title={subtitle.status}>
        {getStatusIcon()}
      </div>

      {/* Time & Text */}
      <div className="flex-grow min-w-0">
        <div className="flex items-center text-xs text-slate-400 mb-1 font-mono">
          <Clock className="w-3 h-3 mr-1" />
          <span>{formatTime(subtitle.startTime)}</span>
          <span className="mx-1">→</span>
          <span>{formatTime(subtitle.endTime)}</span>
        </div>
        <p className="text-slate-800 text-sm truncate" title={subtitle.text}>
          {subtitle.text}
        </p>
      </div>

      {/* Preview Action */}
      <button 
        onClick={() => onPreview(subtitle)}
        disabled={!subtitle.audioBuffer}
        className={`ml-3 p-2 rounded-full flex-shrink-0 ${
          subtitle.audioBuffer 
            ? 'bg-slate-100 text-slate-700 hover:bg-slate-200 hover:text-slate-900' 
            : 'bg-slate-50 text-slate-300 cursor-not-allowed'
        }`}
      >
        <Play className="w-4 h-4 fill-current" />
      </button>
    </div>
  );
};
