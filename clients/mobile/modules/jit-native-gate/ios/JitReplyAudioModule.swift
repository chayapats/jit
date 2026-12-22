import AVFoundation
import ExpoModulesCore

private struct AudioFailure: Error { let code = "mobile_playback_failed" }

/** One explicitly selected, in-memory reply. No URL, microphone, persistent buffer or background session. */
@MainActor
final class JitReplyAudio {
  static let shared = JitReplyAudio()
  private var player: AVAudioPlayer?
  private var lease: String?
  private var observers: [NSObjectProtocol] = []
  private var stopTimer: DispatchWorkItem?

  func play(_ epoch: Double, _ id: String, _ wav: String) throws {
    stop()
    guard JitNativeGateRuntime.shared.acceptsCapture(epoch), !id.isEmpty, wav.utf8.count <= 5_592_408,
      let data = Data(base64Encoded: wav), data.count >= 44, data.count <= 4 * 1024 * 1024,
      data.prefix(4) == Data("RIFF".utf8), data[8..<12] == Data("WAVE".utf8) else { throw AudioFailure() }
    let next = try AVAudioPlayer(data: data, fileTypeHint: AVFileType.wav.rawValue)
    guard next.duration.isFinite, next.duration > 0, next.duration <= 60 else { throw AudioFailure() }
    let session = AVAudioSession.sharedInstance()
    player = next
    lease = id
    do {
      try session.setCategory(.ambient, mode: .default)
      try session.setActive(true)
      for name in [AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification] {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
          if note.name == AVAudioSession.routeChangeNotification,
             (note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt) != AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { return }
          MainActor.assumeIsolated { JitReplyAudio.shared.stop(id) }
        })
      }
      guard next.play() else { throw AudioFailure() }
      let timer = DispatchWorkItem { JitReplyAudio.shared.stop(id) }
      stopTimer = timer
      DispatchQueue.main.asyncAfter(deadline: .now() + next.duration, execute: timer)
    } catch { stop(); throw AudioFailure() }
  }

  func stop(_ id: String? = nil) {
    guard let audio = player, id == nil || id == lease else { return }
    stopTimer?.cancel(); stopTimer = nil
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
    audio.stop(); player = nil; lease = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}

/** Native output accepts only one checked WAV response and a live lifecycle epoch. */
public final class JitReplyAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JitReplyAudio")
    AsyncFunction("play") { (epoch: Double, id: String, wav: String) throws in
      try MainActor.assumeIsolated { try JitReplyAudio.shared.play(epoch, id, wav) }
    }.runOnQueue(.main)
    AsyncFunction("stop") { (id: String) in
      MainActor.assumeIsolated { JitReplyAudio.shared.stop(id) }
    }.runOnQueue(.main)
    OnDestroy { DispatchQueue.main.async { JitReplyAudio.shared.stop() } }
  }
}
