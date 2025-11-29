import { Subtitle } from '../types';

// Helper to convert SRT timestamp (00:00:00,000) to seconds
const timeToSeconds = (timeString: string): number => {
  const parts = timeString.split(':');
  // Handle both comma (SRT standard) and dot (VTT/Non-standard)
  const secondsParts = parts[2].split(/[,.]/);
  
  const hours = parseInt(parts[0], 10);
  const minutes = parseInt(parts[1], 10);
  const seconds = parseInt(secondsParts[0], 10);
  // Default to 0 ms if missing
  const milliseconds = secondsParts[1] ? parseInt(secondsParts[1].padEnd(3, '0').slice(0, 3), 10) : 0;

  return hours * 3600 + minutes * 60 + seconds + milliseconds / 1000;
};

export const parseSRT = (data: string): Subtitle[] => {
  // Normalize line endings to \n and handle multiple empty lines
  const normalizedData = data.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalizedData.split(/\n\s*\n/);
  
  const subtitles: Subtitle[] = [];

  // Regex to find timestamp line: 00:00:00,000 --> 00:00:00,000
  // Supports loose spacing and dot/comma separators
  // Milliseconds can be 1 to 3 digits
  const timeRegex = /(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/;

  blocks.forEach((block) => {
    const lines = block.split('\n').map(l => l.trim()).filter(l => l);
    if (lines.length === 0) return;

    // Find the timeline line
    let timeLineIndex = -1;
    let startTime = 0;
    let endTime = 0;

    for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(timeRegex);
        if (match) {
            timeLineIndex = i;
            startTime = timeToSeconds(match[1]);
            endTime = timeToSeconds(match[2]);
            break;
        }
    }

    if (timeLineIndex !== -1) {
      // ID is the line before timeline, or assume index
      const id = timeLineIndex > 0 ? lines[timeLineIndex - 1] : `${subtitles.length + 1}`;
      
      // Text is everything after timeline
      const textLines = lines.slice(timeLineIndex + 1);
      
      // Join lines and remove simple HTML tags like <i>, <b>, <font>, and also SSA/ASS style tags like {\an8}
      // Replace <br> with space
      const text = textLines
        .join(' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, '') // Remove HTML tags
        .replace(/\{[^}]+\}/g, '') // Remove SSA/ASS tags
        .trim();
      
      if (text) {
        subtitles.push({
          id,
          startTime,
          endTime,
          text,
          status: 'idle',
        });
      }
    }
  });

  return subtitles;
};