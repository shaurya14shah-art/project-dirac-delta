import Foundation
import AVFoundation
import Speech

/**
 * Agent Epsilon - Sovereign Wake Core (v44.18)
 * Simplified Native macOS Speech-Only Listener
 */

class WakeEngine: NSObject, SFSpeechRecognizerDelegate {
    private let audioEngine = AVAudioEngine()
    private let speechRecognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    
    private let appName = "Agent Epsilon"
    private let triggerPhrase = "activate agent epsilon"

    func start() {
        print("[NeuralWake] Initializing Simplified Sensory Core...")
        
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                switch status {
                case .authorized:
                    print("[NeuralWake] Speech Integration: AUTHORIZED")
                    self.startListening()
                case .denied:
                    print("[NeuralWake] FATAL: Speech Access Denied.")
                default:
                    print("[NeuralWake] Speech Access Pending.")
                }
            }
        }
    }

    private func startListening() {
        // v44.18: Always-on speech monitoring
        do {
            try setupRecognition()
            print("[NeuralWake] Listening for: \"\(triggerPhrase)\"")
        } catch {
            print("[NeuralWake] Recognition Setup Failed: \(error.localizedDescription)")
        }
    }

    private func setupRecognition() throws {
        recognitionTask?.cancel()
        recognitionTask = nil
        
        let node = audioEngine.inputNode
        let recordingFormat = node.outputFormat(forBus: 0)
        
        node.removeTap(onBus: 0)
        node.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { buffer, _ in
            self.recognitionRequest?.append(buffer)
        }
        
        audioEngine.prepare()
        try audioEngine.start()
        
        recognitionRequest = SFSpeechAudioBufferRecognitionRequest()
        guard let recognitionRequest = recognitionRequest else { return }
        recognitionRequest.shouldReportPartialResults = true
        
        recognitionTask = speechRecognizer?.recognitionTask(with: recognitionRequest) { result, error in
            if let result = result {
                let text = result.bestTranscription.formattedString.lowercased()
                if text.contains(self.triggerPhrase) {
                    self.launchEpsilon()
                    // Restart recognition after a brief pause
                    self.restartAfterTrigger()
                }
            }
            
            if error != nil {
                self.restartAfterTrigger()
            }
        }
    }

    private func restartAfterTrigger() {
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        recognitionRequest?.endAudio()
        
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            try? self.setupRecognition()
        }
    }

    private func launchEpsilon() {
        print("[NeuralWake] TRIGGER CAPTURED: \"\(triggerPhrase)\". Launching Epsilon...")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        process.arguments = ["-a", appName]
        try? process.run()
    }
}

let engine = WakeEngine()
engine.start()

RunLoop.main.run()
