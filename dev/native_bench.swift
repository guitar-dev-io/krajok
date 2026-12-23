// What it costs macOS itself to decode and show the picture: AVSampleBufferDisplayLayer in a plain window, without a WebView.
// Only to be compared with measure.js: the same 864x1920 H.264, in a window of the same size. usage: native_bench <file.h264> <pictures a second> <seconds>
import AVFoundation
import Cocoa
let a = CommandLine.arguments, data = [UInt8](try! Data(contentsOf: URL(fileURLWithPath: a[1]))), rate = Double(a[2])!, secs = Double(a[3])!
var nals: [ArraySlice<UInt8>] = [], s = -1, i = 0
while i + 3 < data.count {
    if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 { if s >= 0 { nals.append(data[s..<(data[i - 1] == 0 ? i - 1 : i)]) }; s = i + 3; i += 3 } else { i += 1 }
}
nals.append(data[s...])
let sps = Array(nals.first { $0.first! & 31 == 7 }!), pps = Array(nals.first { $0.first! & 31 == 8 }!)
var format: CMFormatDescription?
sps.withUnsafeBufferPointer { x in pps.withUnsafeBufferPointer { y in
    _ = CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator: nil, parameterSetCount: 2, parameterSetPointers: [x.baseAddress!, y.baseAddress!], parameterSetSizes: [x.count, y.count], nalUnitHeaderLength: 4, formatDescriptionOut: &format)
} }
var pictures: [[UInt8]] = []
for n in nals where [1, 5].contains(n.first! & 31) { // first_mb_in_slice == 0 begins a picture
    let b = withUnsafeBytes(of: UInt32(n.count).bigEndian, Array.init) + n
    if n[n.startIndex + 1] & 0x80 != 0 || pictures.isEmpty { pictures.append(b) } else { pictures[pictures.count - 1] += b }
}
let app = NSApplication.shared; app.setActivationPolicy(.regular)
let w = NSWindow(contentRect: NSRect(x: 100, y: 60, width: 354, height: 787), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
let layer = AVSampleBufferDisplayLayer(); layer.videoGravity = .resizeAspect
w.title = "native_bench"; w.contentView!.wantsLayer = true; w.contentView!.layer = layer; w.orderFront(nil)
var at = 0, shown = 0, failed = 0
let t = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
t.schedule(deadline: .now(), repeating: 1 / rate)
t.setEventHandler {
    if at == pictures.count { at = 0; layer.sampleBufferRenderer.flush() }
    var b = pictures[at], block: CMBlockBuffer?, sample: CMSampleBuffer?, size = b.count; at += 1
    CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: size, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: size, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block)
    CMBlockBufferReplaceDataBytes(with: &b, blockBuffer: block!, offsetIntoDestination: 0, dataLength: size)
    CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample)
    let d = unsafeBitCast(CFArrayGetValueAtIndex(CMSampleBufferGetSampleAttachmentsArray(sample!, createIfNecessary: true)!, 0), to: CFMutableDictionary.self)
    CFDictionarySetValue(d, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(), Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
    layer.sampleBufferRenderer.enqueue(sample!); shown += 1
    if layer.sampleBufferRenderer.status == .failed { failed += 1; layer.sampleBufferRenderer.flush() }
}
t.resume()
DispatchQueue.main.asyncAfter(deadline: .now() + secs) { print("given \(Double(shown) / secs) a second, failed \(failed), pictures \(pictures.count), on this Space \(w.isOnActiveSpace), in sight \(w.occlusionState.contains(.visible))"); exit(0) }
app.run()
