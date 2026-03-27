'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { Mic, Loader2, Volume2, Square } from 'lucide-react';
import { base64ToInt16Array, int16ToFloat32, float32ToInt16, int16ToBase64 } from '@/lib/audio';
import { motion } from 'motion/react';

const SAMPLE_RATE = 16000;

export default function VoiceChat() {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);

  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sessionRef = useRef<any>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const sourceNodesRef = useRef<AudioBufferSourceNode[]>([]);

  const connect = async () => {
    setIsConnecting(true);
    setError(null);

    try {
      const apiKey = process.env.NEXT_PUBLIC_GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error('Gemini API key is missing.');
      }

      const ai = new GoogleGenAI({ apiKey });

      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
        sampleRate: SAMPLE_RATE,
      });
      nextPlayTimeRef.current = audioContextRef.current.currentTime;

      mediaStreamRef.current = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: SAMPLE_RATE,
          channelCount: 1,
          echoCancellation: true,
          autoGainControl: true,
          noiseSuppression: true,
        },
      });

      const source = audioContextRef.current.createMediaStreamSource(mediaStreamRef.current);
      processorRef.current = audioContextRef.current.createScriptProcessor(4096, 1, 1);

      source.connect(processorRef.current);
      processorRef.current.connect(audioContextRef.current.destination);

      const sessionPromise = ai.live.connect({
        model: 'gemini-3.1-flash-live-preview',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          systemInstruction: `
            Bạn là trợ lý giọng nói.

            Yêu cầu:
            - Luôn nói tiếng Việt
            - Giọng nữ, nhẹ nhàng, thân thiện
            - Tốc độ nói vừa phải
            - Ngắt nghỉ tự nhiên
            - Không nói quá nhanh
            - Không dùng từ kỹ thuật khó hiểu
          `,
        },
        callbacks: {
          onopen: () => {
            setIsConnected(true);
            setIsConnecting(false);

            // Start sending audio
            if (processorRef.current) {
              processorRef.current.onaudioprocess = (e) => {
                const inputData = e.inputBuffer.getChannelData(0);
                const int16Data = float32ToInt16(inputData);
                const base64Data = int16ToBase64(int16Data);

                sessionPromise.then((session) => {
                  session.sendRealtimeInput({
                    audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' },
                  });
                });
              };
            }
          },
          onmessage: (message: LiveServerMessage) => {
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio) {
              setIsSpeaking(true);
              playAudioChunk(base64Audio);
            }

            if (message.serverContent?.interrupted) {
              stopPlayback();
            }
            
            if (message.serverContent?.turnComplete) {
                setTimeout(() => {
                    setIsSpeaking(false);
                }, 500);
            }
          },
          onclose: () => {
            cleanup();
          },
          onerror: (err) => {
            console.error('Live API Error:', err);
            setError('Connection error occurred.');
            cleanup();
          },
        },
      });

      sessionRef.current = sessionPromise;

    } catch (err: any) {
      console.error('Failed to connect:', err);
      setError(err.message || 'Failed to connect to microphone or API.');
      cleanup();
    }
  };

  const playAudioChunk = (base64Audio: string) => {
    if (!audioContextRef.current) return;

    const int16Array = base64ToInt16Array(base64Audio);
    const float32Array = int16ToFloat32(int16Array);

    const audioBuffer = audioContextRef.current.createBuffer(1, float32Array.length, SAMPLE_RATE);
    audioBuffer.getChannelData(0).set(float32Array);

    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);

    const currentTime = audioContextRef.current.currentTime;
    if (nextPlayTimeRef.current < currentTime) {
      nextPlayTimeRef.current = currentTime;
    }

    source.start(nextPlayTimeRef.current);
    nextPlayTimeRef.current += audioBuffer.duration;
    
    sourceNodesRef.current.push(source);
    
    source.onended = () => {
        sourceNodesRef.current = sourceNodesRef.current.filter(s => s !== source);
    };
  };

  const stopPlayback = () => {
    sourceNodesRef.current.forEach(source => {
        try {
            source.stop();
        } catch (e) {}
    });
    sourceNodesRef.current = [];
    if (audioContextRef.current) {
        nextPlayTimeRef.current = audioContextRef.current.currentTime;
    }
    setIsSpeaking(false);
  };

  const cleanup = useCallback(() => {
    setIsConnected(false);
    setIsConnecting(false);
    setIsSpeaking(false);
    
    stopPlayback();

    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }

    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }

    if (sessionRef.current) {
      sessionRef.current.then((session: any) => {
          try {
              session.close();
          } catch(e) {}
      });
      sessionRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  return (
    <div className="flex flex-col items-center justify-center w-full max-w-md mx-auto p-8 bg-white text-black border-4 border-black shadow-[12px_12px_0px_0px_rgba(0,0,0,1)] rounded-2xl">
      <div className="mb-12 text-center">
        <h2 className="text-4xl font-black uppercase tracking-tighter mb-3 font-display">Voice Chat</h2>
        <p className="text-gray-600 font-bold uppercase tracking-widest text-sm">Gemini 2.5 Flash Native</p>
      </div>

      <div className="relative flex items-center justify-center w-56 h-56 mb-12">
        {isConnected && (
          <>
            <motion.div
              className="absolute inset-0 rounded-full border-2 border-black opacity-20"
              animate={{ scale: isSpeaking ? [1, 1.6, 1] : [1, 1.15, 1] }}
              transition={{ duration: isSpeaking ? 0.8 : 2, repeat: Infinity, ease: "easeInOut" }}
            />
            <motion.div
              className="absolute inset-4 rounded-full border-2 border-black opacity-40"
              animate={{ scale: isSpeaking ? [1, 1.4, 1] : [1, 1.08, 1] }}
              transition={{ duration: isSpeaking ? 0.8 : 2, repeat: Infinity, ease: "easeInOut", delay: 0.1 }}
            />
            <motion.div
              className="absolute inset-8 rounded-full border-2 border-black opacity-60"
              animate={{ scale: isSpeaking ? [1, 1.2, 1] : [1, 1.04, 1] }}
              transition={{ duration: isSpeaking ? 0.8 : 2, repeat: Infinity, ease: "easeInOut", delay: 0.2 }}
            />
          </>
        )}

        <button
          onClick={isConnected ? cleanup : connect}
          disabled={isConnecting}
          className={`relative z-10 flex items-center justify-center w-28 h-28 rounded-full border-4 border-black transition-all duration-200 ${
            isConnected
              ? 'bg-black text-white hover:bg-gray-800 shadow-[0_0_20px_rgba(0,0,0,0.5)]'
              : 'bg-white text-black hover:bg-gray-100 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-x-[2px] hover:translate-y-[2px]'
          } ${isConnecting ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        >
          {isConnecting ? (
            <Loader2 className="w-12 h-12 animate-spin" />
          ) : isConnected ? (
            <Square className="w-10 h-10 fill-current" />
          ) : (
            <Mic className="w-12 h-12" />
          )}
        </button>
      </div>

      <div className="h-16 flex items-center justify-center bg-gray-100 w-full rounded-xl border-2 border-black">
        {error ? (
          <p className="text-red-600 font-bold text-center px-4">{error}</p>
        ) : isConnecting ? (
          <p className="text-black font-bold uppercase tracking-widest animate-pulse">Connecting...</p>
        ) : isConnected ? (
          <div className="flex items-center space-x-3">
            {isSpeaking ? (
              <>
                <Volume2 className="w-6 h-6 animate-pulse" />
                <p className="text-black font-bold uppercase tracking-widest">AI is speaking</p>
              </>
            ) : (
              <>
                <Mic className="w-6 h-6 animate-pulse" />
                <p className="text-black font-bold uppercase tracking-widest">Listening...</p>
              </>
            )}
          </div>
        ) : (
          <p className="text-gray-500 font-bold uppercase tracking-widest">Tap mic to start</p>
        )}
      </div>
    </div>
  );
}
