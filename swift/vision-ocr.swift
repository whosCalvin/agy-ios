import Foundation
import Vision
import AppKit

struct OcrItem: Codable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let centerX: Double
    let centerY: Double
}

struct OcrResponse: Codable {
    let imageWidth: Double
    let imageHeight: Double
    let logicalWidth: Double
    let logicalHeight: Double
    let scale: Double
    let items: [OcrItem]
}

func fail(_ message: String) -> Never {
    let err = ["error": message]
    if let data = try? JSONSerialization.data(withJSONObject: err),
       let text = String(data: data, encoding: .utf8) {
        fputs(text + "\n", stderr)
    } else {
        fputs("{\"error\":\"\(message)\"}\n", stderr)
    }
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 2 else {
    fail("Usage: vision-ocr <image-path> [logical-width] [logical-height]")
}

let imagePath = args[1]
let requestedLogicalW = args.count >= 3 ? Double(args[2]) : nil
let requestedLogicalH = args.count >= 4 ? Double(args[3]) : nil

guard let nsImage = NSImage(contentsOfFile: imagePath) else {
    fail("Failed to load image at \(imagePath)")
}

var proposedRect = NSRect(origin: .zero, size: nsImage.size)
guard let cgImage = nsImage.cgImage(forProposedRect: &proposedRect, context: nil, hints: nil) else {
    fail("Failed to convert NSImage to CGImage")
}

let imgW = Double(cgImage.width)
let imgH = Double(cgImage.height)
let logicalW = (requestedLogicalW != nil && requestedLogicalW! > 0) ? requestedLogicalW! : imgW
let logicalH = (requestedLogicalH != nil && requestedLogicalH! > 0) ? requestedLogicalH! : imgH
let scale = logicalW > 0 ? (imgW / logicalW) : 1.0

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    fail("Vision OCR failed: \(error.localizedDescription)")
}

let observations = request.results ?? []
var items: [OcrItem] = []

for obs in observations {
    guard let top = obs.topCandidates(1).first else { continue }
    let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { continue }

    // Vision boundingBox uses normalized bottom-left origin.
    // Convert to iOS top-left logical coordinates.
    let box = obs.boundingBox
    let x = Double(box.origin.x) * logicalW
    let y = (1.0 - Double(box.origin.y + box.size.height)) * logicalH
    let w = Double(box.size.width) * logicalW
    let h = Double(box.size.height) * logicalH

    items.append(OcrItem(
        text: text,
        confidence: top.confidence,
        x: (x * 10).rounded() / 10,
        y: (y * 10).rounded() / 10,
        width: (w * 10).rounded() / 10,
        height: (h * 10).rounded() / 10,
        centerX: ((x + w / 2.0) * 10).rounded() / 10,
        centerY: ((y + h / 2.0) * 10).rounded() / 10
    ))
}

// Sort top-to-bottom, then left-to-right for deterministic reading order
items.sort { a, b in
    if abs(a.y - b.y) > 8.0 {
        return a.y < b.y
    }
    return a.x < b.x
}

let response = OcrResponse(
    imageWidth: imgW,
    imageHeight: imgH,
    logicalWidth: logicalW,
    logicalHeight: logicalH,
    scale: (scale * 100).rounded() / 100,
    items: items
)

let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
do {
    let data = try encoder.encode(response)
    if let json = String(data: data, encoding: .utf8) {
        print(json)
    }
} catch {
    fail("JSON encoding failed: \(error.localizedDescription)")
}
