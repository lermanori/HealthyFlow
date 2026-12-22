import AVFAudio
import Capacitor
import Foundation
import UIKit
@preconcurrency import WhisperKit

/// #354: on-device Whisper behind the same contract as NativeSpeechPlugin.
/// Compiled only into the project made by scripts/build-whisper-test.sh.
/// Audio is held in memory for one dictation and never written or sent.
@objc(TestWhisperPlugin)
public final class TestWhisperPlugin: CAPPlugin, CAPBridgedPlugin, @unchecked Sendable {
    public let identifier = "TestWhisperPlugin"
    public let jsName = "TestNativeSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        "getAvailability", "start", "stop", "cancel", "getModel", "installModel", "cancelInstall", "removeModel"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private struct Failure: Error { let code: String; let message: String }
    private static let needs: [String: Int64] = ["small": 1_500_000_000, "base": 500_000_000]

    private let audioEngine = AVAudioEngine()
    private let samples = SampleBuffer()
    private var tapInstalled = false
    private var pipe: WhisperKit?
    private var install: Task<Void, Error>?
    private var generation = 0
    private var active = false
    private var busy = false
    private var language: String?
    private var loadMs = 0
    private var lastText = ""

    // MARK: Model

    private var root: URL {
        URL.applicationSupportDirectory.appending(path: "WhisperTest", directoryHint: .isDirectory)
    }
    /// Written last. A download that was cut short has no marker and counts as absent.
    private var marker: URL { root.appending(path: "installed.json") }

    private func installed() throws -> (variant: String, folder: URL)? {
        guard FileManager.default.fileExists(atPath: marker.path) else { return nil }
        let value = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: marker))
        guard let variant = value["variant"], let folder = value["folder"] else { return nil }
        // The container path changes between installs, so the folder is kept relative.
        return (variant, root.appending(path: folder, directoryHint: .isDirectory))
    }

    private func modelInfo() throws -> [String: Any] {
        let free = try URL.applicationSupportDirectory.deletingLastPathComponent()
            .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage
        return ["installed": try installed()?.variant ?? NSNull(), "freeBytes": free ?? 0]
    }

    @objc func getModel(_ call: CAPPluginCall) {
        Task { @MainActor in
            do { call.resolve(try self.modelInfo()) } catch {
                call.reject("The model could not be checked.", "whisper_check_failed", error)
            }
        }
    }

    @objc func installModel(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let variant = call.getString("variant"), let needs = Self.needs[variant], self.install == nil, !self.busy, !self.active else {
                return call.reject("The model cannot be installed now.", "whisper_busy")
            }
            let task = Task { @MainActor in try await self.performInstall(variant, needs: needs) }
            self.install = task
            defer { self.install = nil }
            do {
                try await task.value
                call.resolve(try self.modelInfo())
            } catch {
                self.pipe = nil
                try? FileManager.default.removeItem(at: self.root)
                let full = (error as NSError).code == NSFileWriteOutOfSpaceError
                let failure = task.isCancelled ? Failure(code: "whisper_cancelled", message: "Cancelled.")
                    : full ? Failure(code: "whisper_storage_full", message: "Not enough space.")
                    : error as? Failure ?? Failure(code: "whisper_download_failed", message: error.localizedDescription)
                call.reject(failure.message, failure.code, error)
            }
        }
    }

    @MainActor
    private func performInstall(_ variant: String, needs: Int64) async throws {
        guard (try modelInfo()["freeBytes"] as? Int64 ?? 0) >= needs else {
            throw Failure(code: "whisper_storage_full", message: "Not enough space.")
        }
        pipe = nil
        if FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var folder = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)

        let model = try await WhisperKit.download(variant: "openai_whisper-\(variant)", downloadBase: root) { [weak self] progress in
            self?.notifyListeners("modelProgress", data: ["fraction": min(progress.fractionCompleted, 0.999)])
        }
        try Task.checkCancellation()
        notifyListeners("modelProgress", data: ["fraction": 1])
        // Loading once also fetches the tokenizer, so later dictation needs no connection.
        do { pipe = try await load(model) } catch {
            throw Failure(code: "whisper_prepare_failed", message: error.localizedDescription)
        }
        try Task.checkCancellation()
        let relative = String(model.standardizedFileURL.path.dropFirst(root.standardizedFileURL.path.count + 1))
        try JSONEncoder().encode(["variant": variant, "folder": relative]).write(to: marker, options: .atomic)
    }

    @objc func cancelInstall(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.install?.cancel()
            call.resolve()
        }
    }

    @objc func removeModel(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.install == nil, !self.busy, !self.active else {
                return call.reject("The model is in use.", "whisper_remove_failed")
            }
            do {
                await self.pipe?.unloadModels()
                self.pipe = nil
                if FileManager.default.fileExists(atPath: self.root.path) { try FileManager.default.removeItem(at: self.root) }
                call.resolve(try self.modelInfo())
            } catch {
                call.reject("The model could not be removed.", "whisper_remove_failed", error)
            }
        }
    }

    @MainActor
    private func load(_ folder: URL) async throws -> WhisperKit {
        try await WhisperKit(WhisperKitConfig(
            modelFolder: folder.path, tokenizerFolder: root, verbose: false, prewarm: true, load: true, download: false))
    }

    // MARK: Dictation

    @objc func getAvailability(_ call: CAPPluginCall) {
        // A missing model is reported by start(), so installing one needs no restart.
        call.resolve(["available": true, "engine": "whisper"])
    }

    @objc func start(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard !self.active, !self.busy, self.install == nil else {
                return call.reject("Voice input is busy.", "speech_already_listening")
            }
            self.busy = true
            self.generation += 1
            let generation = self.generation
            defer { self.busy = false }
            self.emit("preparing", "Preparing Whisper…")
            do {
                guard await AVAudioApplication.requestRecordPermission() else {
                    throw Failure(code: "microphone_permission_denied", message: "Microphone access is off. Enable it in iOS Settings.")
                }
                guard let model = try self.installed() else {
                    throw Failure(code: "whisper_model_missing", message: "Download the Whisper model in Settings first.")
                }
                let began = Date()
                if self.pipe == nil { self.pipe = try await self.load(model.folder) }
                self.loadMs = Int(Date().timeIntervalSince(began) * 1000)
                guard generation == self.generation else { throw CancellationError() }
                let locale = Locale(identifier: call.getString("locale") ?? Locale.current.identifier)
                self.language = locale.language.languageCode?.identifier
                self.lastText = ""
                try self.startCapture()
                self.active = true
                self.emit("listening", "Listening. Words appear when you stop.")
                call.resolve(["locale": locale.identifier])
            } catch {
                self.stopCapture()
                self.samples.clear()
                if error is CancellationError {
                    self.emit("idle", nil)
                    return call.reject("Voice input was cancelled before listening started.", "speech_cancelled")
                }
                let failure = error as? Failure ?? Failure(code: "speech_start_failed", message: "Whisper could not start.")
                self.emit("error", failure.message)
                call.reject(failure.message, failure.code, error)
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.active, let pipe = self.pipe else { return call.resolve(["text": self.lastText]) }
            let generation = self.generation
            self.active = false
            self.busy = true
            defer { self.busy = false }
            self.stopCapture()
            let audio = self.samples.take()
            self.emit("preparing", "Writing down what you said…")
            let began = Date()
            do {
                let text = audio.count < WhisperKit.sampleRate / 4 ? "" : try await pipe.transcribe(
                    audioArray: audio,
                    decodeOptions: DecodingOptions(language: self.language, detectLanguage: self.language == nil,
                                                   skipSpecialTokens: true, withoutTimestamps: true)
                ).map(\.text).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
                guard generation == self.generation else {
                    return call.reject("Voice input was cancelled.", "speech_cancelled")
                }
                self.lastText = text
                self.notifyListeners("transcript", data: ["text": text, "finalized": text, "volatile": "", "isFinal": true])
                self.emit("idle", nil)
                // Numbers only, for the comparison in #355.
                call.resolve(["text": text, "metrics": [
                    "engine": "whisper", "audioMs": audio.count * 1000 / WhisperKit.sampleRate,
                    "finalMs": Int(Date().timeIntervalSince(began) * 1000), "loadMs": self.loadMs,
                    "memoryMB": Self.memoryMB(), "thermalState": ProcessInfo.processInfo.thermalState.rawValue
                ]])
            } catch {
                guard generation == self.generation else {
                    return call.reject("Voice input was cancelled.", "speech_cancelled")
                }
                self.emit("error", "Whisper could not finish. Try again.")
                call.reject("Whisper could not finish. Try again.", "speech_stop_failed", error)
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        Task { @MainActor in
            self.generation += 1
            self.active = false
            self.stopCapture()
            self.samples.clear()
            self.lastText = ""
            self.emit("idle", nil)
            call.resolve()
        }
    }

    @MainActor
    private func startCapture() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        let input = audioEngine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(WhisperKit.sampleRate), channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: format, to: target) else {
            throw Failure(code: "microphone_unavailable", message: "The microphone is not available.")
        }
        samples.clear()
        input.installTap(onBus: 0, bufferSize: 4096, format: format, block: Self.tap(samples, converter, target))
        tapInstalled = true
        audioEngine.prepare()
        try audioEngine.start()
    }

    /// Built outside the main actor: the audio thread runs it.
    private nonisolated static func tap(_ samples: SampleBuffer, _ converter: AVAudioConverter, _ target: AVAudioFormat) -> AVAudioNodeTapBlock {
        { buffer, _ in
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * target.sampleRate / buffer.format.sampleRate).rounded(.up)) + 1
            guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            var supplied = false
            converter.convert(to: output, error: nil) { _, status in
                status.pointee = supplied ? .noDataNow : .haveData
                defer { supplied = true }
                return supplied ? nil : buffer
            }
            if let data = output.floatChannelData?[0] {
                samples.append(UnsafeBufferPointer(start: data, count: Int(output.frameLength)))
            }
        }
    }

    @MainActor
    private func stopCapture() {
        if tapInstalled {
            audioEngine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        audioEngine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func emit(_ state: String, _ message: String?) {
        notifyListeners("stateChanged", data: message.map { ["state": state, "message": $0] } ?? ["state": state])
    }

    private static func memoryMB() -> Int {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS ? Int(info.phys_footprint / 1_048_576) : -1
    }
}

/// One dictation's audio, shared between the audio thread and the main actor.
private final class SampleBuffer: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Float] = []
    func append(_ next: UnsafeBufferPointer<Float>) { lock.withLock { values.append(contentsOf: next) } }
    func clear() { lock.withLock { values = [] } }
    func take() -> [Float] { lock.withLock { defer { values = [] }; return values } }
}
