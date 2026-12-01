import Foundation
import AVFoundation
import Speech

// On-device dictation for the panel. A line on stdin finishes; the final text
// is printed to stdout. macOS 26+ uses SpeechAnalyzer, which handles long
// dictation better; older systems use SFSpeechRecognizer.

func fail(_ text: String) -> Never {
    FileHandle.standardError.write(Data((text + "\n").utf8))
    exit(1)
}
let engine = AVAudioEngine()
let request = SFSpeechAudioBufferRecognitionRequest()
var task: SFSpeechRecognitionTask?
var latest = ""
var finishing = false
var finishModern: (() -> Void)?
let maxSeconds = 300.0
let italian = CommandLine.arguments.contains("it")
let locale = Locale(identifier: italian ? "it-IT" : "en-US")
let unavailable = italian
    ? "Riconoscimento vocale italiano sul dispositivo non disponibile. Controlla le impostazioni di macOS."
    : "On-device English speech recognition is unavailable. Check the speech and dictation settings in macOS."

func end() {
    if finishing { return }
    finishing = true
    guard engine.isRunning else { exit(0) }
    engine.stop()
    engine.inputNode.removeTap(onBus: 0)
    if let finish = finishModern { finish(); return }
    request.endAudio()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { print(latest); exit(0) }
}

func microphoneFormat() -> AVAudioFormat {
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0 && format.channelCount > 0 else { fail("Microphone unavailable.") }
    return format
}

func listenLegacy() {
    guard !finishing, let recognizer = SFSpeechRecognizer(locale: locale),
          recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else { fail(unavailable) }
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    let format = microphoneFormat()
    engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
    task = recognizer.recognitionTask(with: request) { result, error in
        DispatchQueue.main.async {
            if let result = result { latest = result.bestTranscription.formattedString }
            if result?.isFinal == true { print(latest); exit(0) }
            if let error = error {
                if finishing && !latest.isEmpty { print(latest); exit(0) }
                fail(error.localizedDescription)
            }
        }
    }
    do { try engine.start() } catch { fail(error.localizedDescription) }
    DispatchQueue.main.asyncAfter(deadline: .now() + maxSeconds) { end() }
}

// SpeechAnalyzer needs the macOS 26 SDK (Swift 6.2). Older toolchains build
// the legacy path only.
#if compiler(>=6.2)
@available(macOS 26.0, *)
func listenModern() async -> Bool {
    // Any setup failure before audio starts falls back to the legacy path.
    guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { return false }
    let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [],
                                        reportingOptions: [.volatileResults], attributeOptions: [])
    do {
        if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            try await install.downloadAndInstall()
        }
    } catch { return false }
    guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return false }
    let source = microphoneFormat()
    guard let converter = AVAudioConverter(from: source, to: target) else { return false }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (input, feed) = AsyncStream<AnalyzerInput>.makeStream()
    engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: source) { buffer, _ in
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * target.sampleRate / source.sampleRate) + 1
        guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
        var supplied = false
        var error: NSError?
        converter.convert(to: converted, error: &error) { _, status in
            if supplied { status.pointee = .noDataNow; return nil }
            supplied = true
            status.pointee = .haveData
            return buffer
        }
        if error == nil && converted.frameLength > 0 { feed.yield(AnalyzerInput(buffer: converted)) }
    }
    do {
        try await analyzer.start(inputSequence: input)
        try engine.start()
    } catch {
        engine.inputNode.removeTap(onBus: 0)
        return false
    }
    finishModern = {
        feed.finish()
        Task { try? await analyzer.finalizeAndFinishThroughEndOfInput() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { print(latest); exit(0) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + maxSeconds) { end() }
    Task {
        var committed = ""
        do {
            for try await result in transcriber.results {
                let text = String(result.text.characters)
                if result.isFinal { committed += text }
                let snapshot = result.isFinal ? committed : committed + text
                DispatchQueue.main.async { latest = snapshot.trimmingCharacters(in: .whitespaces) }
            }
            DispatchQueue.main.async { print(latest); exit(0) }
        } catch {
            DispatchQueue.main.async {
                if !latest.isEmpty { print(latest); exit(0) }
                fail(error.localizedDescription)
            }
        }
    }
    return true
}

#endif

func listen() {
    guard !finishing else { exit(0) }
#if compiler(>=6.2)
    if #available(macOS 26.0, *) {
        Task { @MainActor in
            if !(await listenModern()) { listenLegacy() }
        }
        return
    }
#endif
    listenLegacy()
}

if CommandLine.arguments.contains("--check") { print("Proxima voice"); exit(0) }
DispatchQueue.global().async { _ = readLine(); DispatchQueue.main.async { end() } }
SFSpeechRecognizer.requestAuthorization { status in
    guard status == .authorized else { fail("Allow speech recognition in macOS Privacy & Security settings.") }
    AVCaptureDevice.requestAccess(for: .audio) { allowed in
        guard allowed else { fail("Allow microphone access in macOS Privacy & Security settings.") }
        DispatchQueue.main.async { listen() }
    }
}
RunLoop.main.run()
