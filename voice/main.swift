import Foundation
import AVFoundation
import Speech

// On-device dictation for the panel. A line on stdin finishes; the final text
// is printed to stdout. macOS 26+ uses SpeechAnalyzer, which handles long
// dictation better; older systems use SFSpeechRecognizer.
//
// The two differ in what macOS wants to know first. SFSpeechRecognizer needs the
// speech recognition permission, and macOS looks for its description in the app
// that started this program: VS Code has none, so asking for it ends the program
// on the spot. SpeechAnalyzer needs the microphone alone. The permission is
// therefore asked only where there is no SpeechAnalyzer.
//
// A line on stderr that starts with "@" says how far the start is: @download,
// @listening. `--file <audio>` reads a file in place of the microphone.

func say(_ step: String) { FileHandle.standardError.write(Data(("@" + step + "\n").utf8)) }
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
let recording = CommandLine.arguments.firstIndex(of: "--file").flatMap { CommandLine.arguments.dropFirst($0 + 1).first }
let locale = Locale(identifier: italian ? "it-IT" : "en-US")
let unavailable = italian
    ? "Riconoscimento vocale italiano sul dispositivo non disponibile. Controlla le impostazioni di macOS."
    : "On-device English speech recognition is unavailable. Check the speech and dictation settings in macOS."
let notDownloaded = italian
    ? "macOS non è riuscito a scaricare il modello vocale italiano. Controlla la connessione e riprova."
    : "macOS could not download the English speech model. Check the connection and try again."

func end() {
    if finishing { return }
    finishing = true
    if engine.isRunning {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
    } else if finishModern == nil { exit(0) }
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
    say("listening")
    DispatchQueue.main.asyncAfter(deadline: .now() + maxSeconds) { end() }
}

// SpeechAnalyzer needs the macOS 26 SDK (Swift 6.2). Older toolchains build
// the legacy path only.
#if compiler(>=6.2)
@available(macOS 26.0, *)
func listenModern() async -> Bool {
    guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { return false }
    let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [],
                                        reportingOptions: [.volatileResults], attributeOptions: [])
    do {
        // Once for each language.
        if let install = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            say("download")
            try await install.downloadAndInstall()
        }
    } catch { fail(notDownloaded) }
    guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return false }
    let audio = recording.flatMap { try? AVAudioFile(forReading: URL(fileURLWithPath: $0)) }
    if recording != nil && audio == nil { fail("The audio file cannot be read.") }
    let source = audio?.processingFormat ?? microphoneFormat()
    guard let converter = AVAudioConverter(from: source, to: target) else { return false }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let (input, feed) = AsyncStream<AnalyzerInput>.makeStream()
    let take = { (buffer: AVAudioPCMBuffer) in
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
    if audio == nil { engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: source) { buffer, _ in take(buffer) } }
    do {
        try await analyzer.start(inputSequence: input)
        if audio == nil { try engine.start() }
    } catch {
        if audio == nil { engine.inputNode.removeTap(onBus: 0) }
        return false
    }
    say("listening")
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
    if let audio {
        while let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: 4096),
              (try? audio.read(into: buffer)) != nil, buffer.frameLength > 0 { take(buffer) }
        end()
    }
    return true
}

#endif

func withMicrophone(_ then: @escaping () -> Void) {
    if recording != nil { return then() }
    AVCaptureDevice.requestAccess(for: .audio) { allowed in
        guard allowed else { fail("Allow microphone access in macOS Privacy & Security settings.") }
        DispatchQueue.main.async { if finishing { exit(0) }; then() }
    }
}

if CommandLine.arguments.contains("--check") { print("Proxima voice"); exit(0) }
DispatchQueue.global().async { _ = readLine(); DispatchQueue.main.async { end() } }
func start() {
#if compiler(>=6.2)
    if #available(macOS 26.0, *) {
        withMicrophone { Task { @MainActor in if !(await listenModern()) { fail(unavailable) } } }
        return
    }
#endif
    SFSpeechRecognizer.requestAuthorization { status in
        guard status == .authorized else { fail("Allow speech recognition in macOS Privacy & Security settings.") }
        withMicrophone(listenLegacy)
    }
}
start()
RunLoop.main.run()
