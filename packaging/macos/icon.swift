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
        NSColor(srgbRed: 21/255, green: 43/255, blue: 49/255, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 5*k, y: 5*k, width: 54*k, height: 54*k), xRadius: 12*k, yRadius: 12*k).fill()
        // Match the two nested D shapes in public/icon.svg, inside the macOS margin.
        func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
            NSPoint(x: (5 + x * 54/64)*k, y: (5 + y * 54/64)*k)
        }
        let outer = NSBezierPath()
        outer.move(to: point(18, 15))
        outer.line(to: point(30, 15))
        outer.curve(to: point(48, 32), controlPoint1: point(41, 15), controlPoint2: point(48, 22))
        outer.curve(to: point(30, 49), controlPoint1: point(48, 42), controlPoint2: point(41, 49))
        outer.line(to: point(18, 49))
        outer.close()
        outer.lineWidth = 5*k*54/64
        outer.lineJoinStyle = .round
        NSColor(srgbRed: 101/255, green: 230/255, blue: 187/255, alpha: 1).setStroke()
        outer.stroke()
        let inner = NSBezierPath()
        inner.move(to: point(26, 24))
        inner.line(to: point(30, 24))
        inner.curve(to: point(39, 32), controlPoint1: point(36, 24), controlPoint2: point(39, 27))
        inner.curve(to: point(30, 40), controlPoint1: point(39, 37), controlPoint2: point(36, 40))
        inner.line(to: point(26, 40))
        inner.close()
        NSColor(srgbRed: 209/255, green: 1, blue: 238/255, alpha: 1).setFill()
        inner.fill()
        NSGraphicsContext.restoreGraphicsState()
        let filename = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
        try pixels.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(filename))
    }
}
