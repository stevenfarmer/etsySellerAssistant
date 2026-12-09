import AVFoundation
import AppKit
import Foundation

struct Sample: Encodable {
    let timestampSeconds: Double
    let data: String
}
struct Result: Encodable {
    let durationSeconds: Double
    let frames: [Sample]
}
enum SampleError: Error { case unsupported }

@main
struct EtsyVideoFrames {
    static func main() async throws {
        guard CommandLine.arguments.count == 2 else { throw SampleError.unsupported }
        let url = URL(fileURLWithPath: CommandLine.arguments[1])
        let asset = AVURLAsset(url: url)
        let duration = try await asset.load(.duration).seconds
        guard duration.isFinite && duration > 0 && duration <= 16 else { throw SampleError.unsupported }
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 400, height: 250)
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        var frames = [Sample]()
        for fraction in [0.10, 0.30, 0.50, 0.70, 0.90] {
            let time = CMTime(seconds: duration * fraction, preferredTimescale: 600)
            guard let sample = try? await generator.image(at: time),
                  let bytes = NSBitmapImageRep(cgImage: sample.image)
                    .representation(using: .jpeg, properties: [.compressionFactor: 0.7]),
                  bytes.count <= 90_000 else { continue }
            let timestamp = sample.actualTime.seconds
            if !timestamp.isFinite || timestamp < 0 || timestamp > duration ||
                timestamp <= (frames.last?.timestampSeconds ?? -1) { continue }
            frames.append(Sample(timestampSeconds: timestamp, data: bytes.base64EncodedString()))
        }
        guard frames.count >= 2 else { throw SampleError.unsupported }
        let result = Result(durationSeconds: duration, frames: frames)
        FileHandle.standardOutput.write(try JSONEncoder().encode(result))
    }
}
