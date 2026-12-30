// Compiled only by lifecycle.mjs. Exercise the real service without displaying a menu.
import Foundation

func runLifecycleTest() {
    let resources = URL(fileURLWithPath: CommandLine.arguments[1])
    let port = UInt16(CommandLine.arguments[2])!
    let service = DesktopService(
        resources: resources, logURL: resources.appendingPathComponent("test.log"),
        address: URL(string: "http://127.0.0.1:\(port)/")!
    )
    func send(_ value: String) {
        FileHandle.standardOutput.write(Data((value + "\n").utf8))
    }
    var running: Process?
    service.started = {
        running = service.child
        send("ready \(service.child!.processIdentifier)")
    }
    service.failed = { _ in send("refused") }
    var leaving = false
    service.changed = {
        if service.child == nil {
            if leaving { exit(0) }
            if service.detail == "服务已停止" {
                if let process = running, process.terminationReason == .uncaughtSignal {
                    send("killed \(process.terminationStatus)")
                } else {
                    send("stopped")
                }
                running = nil
            }
        }
    }
    DispatchQueue.global().async {
        while let line = readLine() {
            DispatchQueue.main.async {
                switch line {
                case "start": service.start()
                case "stop": service.stop()
                default: fatalError("Unknown test instruction")
                }
            }
        }
        DispatchQueue.main.async {
            if service.child == nil { exit(0) }
            leaving = true
            service.stop()
        }
    }
    RunLoop.main.run()
}
