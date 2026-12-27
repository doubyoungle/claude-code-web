import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1])
for points in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let size = points * scale
        let pixels = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
                                       bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                       colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: pixels)
        let k = CGFloat(size) / 64
        NSColor(red: 0.12, green: 0.16, blue: 0.22, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 5*k, y: 5*k, width: 54*k, height: 54*k), xRadius: 12*k, yRadius: 12*k).fill()
        NSColor(white: 0.94, alpha: 1).setStroke()
        for y: CGFloat in [22,32,42] {
            let line = NSBezierPath()
            line.lineWidth = 4*k
            line.lineCapStyle = .round
            line.move(to: NSPoint(x: 18*k, y: y*k))
            line.line(to: NSPoint(x: (y == 32 ? 36 : 46)*k, y: y*k))
            line.stroke()
        }
        NSColor(red: 0.96, green: 0.62, blue: 0.04, alpha: 1).setFill()
        NSBezierPath(ovalIn: NSRect(x: 43*k, y: 18*k, width: 8*k, height: 8*k)).fill()
        NSGraphicsContext.restoreGraphicsState()
        let filename = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
        try pixels.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(filename))
    }
}
