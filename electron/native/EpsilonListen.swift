//
//  EpsilonListen — "Hey Epsilon", listening all the time, costing nothing.
//
//  Speaks NDJSON on stdout, reads one-word commands on stdin.
//
//  ── Why NSSpeechRecognizer ────────────────────────────────────────────────
//
//  This started on SFSpeechRecognizer — the dictation engine — and every
//  problem came from that choice, all of them measured on this machine:
//
//    • it refuses to run unless macOS Dictation is switched on
//      ("Siri and Dictation are disabled", kLSRErrorDomain 201)
//    • asking it for permission ABORTS the process: TCC kills us demanding an
//      NSSpeechRecognitionUsageDescription key that is present in both the
//      bundle Info.plist and an embedded __info_plist section
//    • transcribing continuously cost ~75% of a CPU core, forever
//    • it held the audio input device, so Chromium saw zero microphones and
//      the recorder that captures the actual command could not open one
//
//  NSSpeechRecognizer is the old Speakable Items engine: command-and-control
//  over a FIXED vocabulary rather than open dictation. It is the right shape
//  for a wake word, and measured here it needs no Dictation, survives with no
//  TCC abort, and sits at 0.0% CPU while listening. It also owns its own audio
//  path, so there is no engine of ours to tear down before recording.
//
//  It only ever detects the wake phrase. The command that follows is captured
//  by the existing push-to-talk chain; this just presses the button.
//
//  Protocol
//    stdout  {"type":"ready"|"command"|"status"|"error", ...}
//    stdin   pause | resume | quit
//

import Foundation
import AppKit

// MARK: - output

let stdoutQueue = DispatchQueue(label: "epsilon.listen.out")

func emit(_ obj: [String: Any]) {
    stdoutQueue.async {
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              var line = String(data: data, encoding: .utf8) else { return }
        line += "\n"
        FileHandle.standardOutput.write(line.data(using: .utf8)!)
    }
}

// MARK: - listener

/// Every spelling the engine might land on. NSSpeechRecognizer matches against
/// this list exactly, so near-misses have to be enumerated rather than fuzzily
/// matched afterwards — "epsilon" is mis-heard as "upsilon" and "absalon"
/// constantly, and a wake word that only answers to a perfect utterance is a
/// wake word nobody uses.
let WAKE_COMMANDS = [
    "Hey Epsilon",
    "Epsilon",
    "Hey Upsilon",
    "Hey Absalon",
    "Okay Epsilon",
    "Hi Epsilon",
    "Agent Epsilon",
]

final class Listener: NSObject, NSSpeechRecognizerDelegate {
    private var recognizer: NSSpeechRecognizer?
    private var paused = false
    /// Ignore repeats for a moment: one spoken phrase can be delivered more
    /// than once, and each delivery would start another recording.
    private var lastFire = Date.distantPast
    private let cooldown: TimeInterval = 2.0

    func start() {
        guard let r = NSSpeechRecognizer() else {
            emit(["type": "error", "code": "no-recognizer",
                  "message": "This Mac's speech recognizer could not be created."])
            return
        }
        r.delegate = self
        r.commands = WAKE_COMMANDS
        // The whole point: it must hear us while Epsilon is in the background,
        // or behind a closed window.
        r.listensInForegroundOnly = false
        // Other apps' speech features keep working; we are a guest here.
        r.blocksOtherRecognizers = false
        recognizer = r
        r.startListening()
        emit(["type": "ready", "engine": "NSSpeechRecognizer",
              "commands": WAKE_COMMANDS, "onDevice": true])
    }

    func speechRecognizer(_ sender: NSSpeechRecognizer, didRecognizeCommand command: String) {
        guard !paused else { return }
        guard Date().timeIntervalSince(lastFire) > cooldown else { return }
        lastFire = Date()
        emit(["type": "command", "text": String(describing: command)])
    }

    /// Stop listening while Epsilon records or speaks — otherwise it hears the
    /// wake word inside its own reply, or competes for the phrase with the
    /// recorder that is capturing the actual command.
    func pause() {
        if !paused { paused = true; recognizer?.stopListening() }
        emit(["type": "status", "message": "paused"])
    }

    func resume() {
        if paused { paused = false; recognizer?.startListening() }
        emit(["type": "status", "message": "listening"])
    }

    func stop() {
        recognizer?.stopListening()
        recognizer = nil
    }
}

// MARK: - main

// NSSpeechRecognizer is AppKit, and it needs a real application run loop to
// deliver its delegate callbacks. A bare `RunLoop.main.run()` returns
// immediately when nothing has attached an input source, which made this
// process start, report ready, and exit(0) about a millisecond later.
//
// `.accessory` keeps it out of the Dock and the app switcher — it is a
// background helper, not something to alt-tab to.
let nsApp = NSApplication.shared
nsApp.setActivationPolicy(.accessory)

let listener = Listener()
listener.start()

DispatchQueue.global(qos: .utility).async {
    while let line = readLine(strippingNewline: true) {
        switch line.trimmingCharacters(in: .whitespaces).lowercased() {
        case "pause":  DispatchQueue.main.async { listener.pause() }
        case "resume": DispatchQueue.main.async { listener.resume() }
        case "quit":   DispatchQueue.main.async { listener.stop(); exit(0) }
        default:       break
        }
    }
    // stdin closed: the parent is gone, so there is nobody left to listen for.
    DispatchQueue.main.async { listener.stop(); exit(0) }
}

signal(SIGTERM) { _ in exit(0) }
signal(SIGINT) { _ in exit(0) }

nsApp.run()
