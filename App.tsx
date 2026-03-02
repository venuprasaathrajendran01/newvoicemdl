import { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { motion, AnimatePresence } from "motion/react";
import { Mic, MicOff, Volume2, VolumeX, Sparkles, MessageSquare, Heart, Brain } from "lucide-react";
import Markdown from 'react-markdown';

// Constants for Audio Processing
const SAMPLE_RATE = 16000;
const CHUNK_SIZE = 4096;

export default function App() {
  const [isConnected, setIsConnected] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcription, setTranscription] = useState<{ user?: string; model?: string }>({});
  const [volume, setVolume] = useState(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sessionRef = useRef<any>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const isPlayingRef = useRef(false);

  // Initialize Gemini
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

  const stopAudio = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    setIsRecording(false);
  }, []);

  const playQueuedAudio = useCallback(async () => {
    if (isPlayingRef.current || audioQueueRef.current.length === 0 || !audioContextRef.current) return;

    isPlayingRef.current = true;
    const chunk = audioQueueRef.current.shift()!;
    
    const audioBuffer = audioContextRef.current.createBuffer(1, chunk.length, SAMPLE_RATE);
    audioBuffer.getChannelData(0).set(chunk);
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);
    
    source.onended = () => {
      isPlayingRef.current = false;
      playQueuedAudio();
    };
    
    source.start();
  }, []);

  const handleMessage = useCallback((message: LiveServerMessage) => {
    // Handle Audio Output
    const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
    if (base64Audio && audioContextRef.current) {
      const binaryString = atob(base64Audio);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      const pcmData = new Int16Array(bytes.buffer);
      const floatData = new Float32Array(pcmData.length);
      for (let i = 0; i < pcmData.length; i++) {
        floatData[i] = pcmData[i] / 32768.0;
      }
      audioQueueRef.current.push(floatData);
      playQueuedAudio();
    }

    // Handle Interruption
    if (message.serverContent?.interrupted) {
      audioQueueRef.current = [];
      isPlayingRef.current = false;
    }

    // Handle Transcriptions
    if (message.serverContent?.modelTurn?.parts?.[0]?.text) {
      setTranscription(prev => ({ ...prev, model: (prev.model || "") + message.serverContent?.modelTurn?.parts?.[0]?.text }));
    }

    if (message.serverContent?.outputTranscription?.text) {
      setTranscription(prev => ({ ...prev, model: (prev.model || "") + message.serverContent?.outputTranscription?.text }));
    }

    if (message.serverContent?.inputTranscription?.text) {
      setTranscription(prev => ({ ...prev, user: (prev.user || "") + message.serverContent?.inputTranscription?.text }));
    }
  }, [playQueuedAudio]);

  const startConnection = async () => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: SAMPLE_RATE });
      }

      const session = await ai.live.connect({
        model: "gemini-2.5-flash-native-audio-preview-09-2025",
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } },
          },
          systemInstruction: "You are Sentient Echo, an emotionally intelligent AI companion. Your primary goal is to listen deeply, understand the user's underlying emotions (sadness, joy, frustration, anxiety, etc.), and respond with genuine empathy and insight. Keep your responses concise and conversational. If you detect a shift in mood, acknowledge it gently.",
        },
        callbacks: {
          onopen: () => {
            setIsConnected(true);
            startRecording();
          },
          onmessage: handleMessage,
          onclose: () => setIsConnected(false),
          onerror: (err) => console.error("Live API Error:", err),
        }
      });

      sessionRef.current = session;
    } catch (err) {
      console.error("Failed to connect:", err);
    }
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const source = audioContextRef.current!.createMediaStreamSource(stream);
      const processor = audioContextRef.current!.createScriptProcessor(CHUNK_SIZE, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (e) => {
        if (isMuted) return;
        
        const inputData = e.inputBuffer.getChannelData(0);
        
        // Calculate volume for UI
        let sum = 0;
        for (let i = 0; i < inputData.length; i++) {
          sum += inputData[i] * inputData[i];
        }
        setVolume(Math.sqrt(sum / inputData.length));

        // Convert to PCM16
        const pcm16 = new Int16Array(inputData.length);
        for (let i = 0; i < inputData.length; i++) {
          pcm16[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7FFF;
        }

        // Send to Gemini
        const base64Data = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));
        sessionRef.current?.sendRealtimeInput({
          media: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
        });
      };

      source.connect(processor);
      processor.connect(audioContextRef.current!.destination);
      setIsRecording(true);
    } catch (err) {
      console.error("Microphone access denied:", err);
    }
  };

  const toggleMute = () => setIsMuted(!isMuted);

  const disconnect = () => {
    stopAudio();
    sessionRef.current?.close();
    setIsConnected(false);
    setTranscription({});
  };

  return (
    <div className="relative min-h-screen flex flex-col items-center justify-center p-6 overflow-hidden">
      {/* Immersive Background */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="atmosphere absolute inset-0" />
        <motion.div 
          animate={{ 
            scale: [1, 1.2, 1],
            opacity: [0.3, 0.5, 0.3]
          }}
          transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
          className="absolute top-1/4 left-1/4 w-96 h-96 bg-orange-500/20 rounded-full blur-[120px]" 
        />
        <motion.div 
          animate={{ 
            scale: [1.2, 1, 1.2],
            opacity: [0.2, 0.4, 0.2]
          }}
          transition={{ duration: 15, repeat: Infinity, ease: "easeInOut" }}
          className="absolute bottom-1/4 right-1/4 w-[500px] h-[500px] bg-purple-500/10 rounded-full blur-[150px]" 
        />
      </div>

      {/* Main Content */}
      <div className="relative z-10 w-full max-w-2xl flex flex-col items-center gap-12">
        {/* Header */}
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="text-center"
        >
          <h1 className="text-5xl font-serif italic tracking-tight mb-2">Sentient Echo</h1>
          <p className="text-white/50 text-sm uppercase tracking-[0.2em] font-medium">Emotionally Aware Companion</p>
        </motion.div>

        {/* Visualizer / Orb */}
        <div className="relative group">
          <motion.div
            animate={{
              scale: isRecording ? [1, 1.05 + volume * 2, 1] : 1,
              boxShadow: isRecording 
                ? [`0 0 40px rgba(242, 125, 38, 0.2)`, `0 0 80px rgba(242, 125, 38, 0.4)`, `0 0 40px rgba(242, 125, 38, 0.2)`]
                : "0 0 20px rgba(255, 255, 255, 0.05)"
            }}
            transition={{ duration: 0.15, repeat: isRecording ? Infinity : 0 }}
            className={`w-48 h-48 rounded-full flex items-center justify-center transition-all duration-500 ${
              isConnected ? 'bg-orange-500/10 border border-orange-500/30' : 'bg-white/5 border border-white/10'
            }`}
          >
            <AnimatePresence mode="wait">
              {!isConnected ? (
                <motion.button
                  key="start"
                  initial={{ scale: 0.8, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.8, opacity: 0 }}
                  onClick={startConnection}
                  className="w-full h-full rounded-full flex flex-col items-center justify-center gap-3 hover:bg-white/5 transition-colors"
                >
                  <Sparkles className="w-8 h-8 text-orange-400" />
                  <span className="text-xs font-semibold uppercase tracking-widest">Awaken</span>
                </motion.button>
              ) : (
                <motion.div
                  key="active"
                  initial={{ scale: 0.8, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.8, opacity: 0 }}
                  className="flex flex-col items-center gap-2"
                >
                  <div className="flex gap-1 items-end h-8">
                    {[...Array(5)].map((_, i) => (
                      <motion.div
                        key={i}
                        animate={{ height: isRecording ? [8, 24 + Math.random() * 16, 8] : 8 }}
                        transition={{ duration: 0.5, repeat: Infinity, delay: i * 0.1 }}
                        className="w-1 bg-orange-400 rounded-full"
                      />
                    ))}
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-[0.3em] text-orange-400">Listening</span>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>

        {/* Transcription Display */}
        <AnimatePresence>
          {isConnected && (transcription.user || transcription.model) && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full glass rounded-3xl p-8 space-y-6 max-h-[40vh] overflow-y-auto custom-scrollbar"
            >
              {transcription.user && (
                <div className="flex gap-4">
                  <div className="w-8 h-8 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                    <MessageSquare className="w-4 h-4 text-white/60" />
                  </div>
                  <div className="text-white/80 font-light italic">
                    {transcription.user}
                  </div>
                </div>
              )}
              {transcription.model && (
                <div className="flex gap-4">
                  <div className="w-8 h-8 rounded-full bg-orange-500/20 flex items-center justify-center shrink-0">
                    <Sparkles className="w-4 h-4 text-orange-400" />
                  </div>
                  <div className="markdown-body text-white/90 font-serif text-lg leading-relaxed">
                    <Markdown>{transcription.model}</Markdown>
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Controls */}
        <AnimatePresence>
          {isConnected && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 20 }}
              className="flex items-center gap-4"
            >
              <button
                onClick={toggleMute}
                className={`p-4 rounded-full transition-all ${
                  isMuted ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-white/5 text-white/60 hover:bg-white/10 border border-white/10'
                }`}
              >
                {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
              </button>
              
              <button
                onClick={disconnect}
                className="px-8 py-4 rounded-full bg-white text-black font-semibold text-sm uppercase tracking-widest hover:bg-white/90 transition-all"
              >
                End Session
              </button>

              <div className="flex items-center gap-2 px-4 py-2 rounded-full bg-white/5 border border-white/10">
                <Heart className="w-4 h-4 text-orange-400" />
                <span className="text-[10px] font-bold uppercase tracking-widest text-white/60">Empathy Active</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Footer Info */}
        {!isConnected && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="grid grid-cols-3 gap-8 w-full border-t border-white/10 pt-12"
          >
            <div className="space-y-2">
              <Brain className="w-5 h-5 text-orange-400" />
              <h3 className="text-xs font-bold uppercase tracking-widest">Neural Analysis</h3>
              <p className="text-white/40 text-[11px] leading-relaxed">Real-time emotional processing and sentiment detection.</p>
            </div>
            <div className="space-y-2">
              <Heart className="w-5 h-5 text-orange-400" />
              <h3 className="text-xs font-bold uppercase tracking-widest">Empathetic Core</h3>
              <p className="text-white/40 text-[11px] leading-relaxed">Designed to provide comfort and understanding through voice.</p>
            </div>
            <div className="space-y-2">
              <Volume2 className="w-5 h-5 text-orange-400" />
              <h3 className="text-xs font-bold uppercase tracking-widest">Natural Voice</h3>
              <p className="text-white/40 text-[11px] leading-relaxed">Fluid, human-like conversation with low latency.</p>
            </div>
          </motion.div>
        )}
      </div>

      <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.1);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 255, 255, 0.2);
        }
      `}</style>
    </div>
  );
}
