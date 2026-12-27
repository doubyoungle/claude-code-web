import AppKit
import ServiceManagement

private let address = URL(string: "http://127.0.0.1:30142/")!
private let home = FileManager.default.homeDirectoryForCurrentUser
private let logURL = home.appendingPathComponent("Library/Logs/ClaudeCodeWeb/server.log")

final class App: NSObject, NSApplicationDelegate {
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private var child: Process?
    private var quitting = false
    private var stopping = false
    private var ready = false
    private var detail = "服务已停止"

    func applicationDidFinishLaunching(_ notification: Notification) {
        status.button?.image = NSImage(systemSymbolName: "terminal", accessibilityDescription: "Claude Code Web")
        start()
    }

    private func updateMenu() {
        let menu = NSMenu()
        func item(_ name: String, _ action: Selector?) -> NSMenuItem {
            let entry = NSMenuItem(title: name, action: action, keyEquivalent: "")
            entry.target = self
            menu.addItem(entry)
            return entry
        }
        _ = item("Claude Code Web · " + detail, nil)
        _ = item("打开工作区", ready ? #selector(open) : nil)
        _ = item("复制本机地址", #selector(copyURL))
        _ = item("查看日志", FileManager.default.fileExists(atPath: logURL.path) ? #selector(logs) : nil)
        menu.addItem(.separator())
        _ = item(child == nil ? "启动服务" : "停止服务", stopping ? nil : (child == nil ? #selector(start) : #selector(stop)))
        let login = item("登录时启动", #selector(toggleLogin))
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(.separator())
        _ = item("退出 Claude Code Web", #selector(quit))
        status.menu = menu
        status.button?.toolTip = "Claude Code Web · " + detail
    }

    private func portAvailable() -> Bool {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        var endpoint = sockaddr_in()
        endpoint.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        endpoint.sin_family = sa_family_t(AF_INET)
        endpoint.sin_port = UInt16(30142).bigEndian
        endpoint.sin_addr.s_addr = inet_addr("127.0.0.1")
        // Check for both wildcard and explicit listeners before probing bind.
        let probe = socket(AF_INET, SOCK_STREAM, 0)
        guard probe >= 0 else { return false }
        defer { close(probe) }
        return withUnsafePointer(to: &endpoint) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                let length = socklen_t(MemoryLayout<sockaddr_in>.size)
                guard Darwin.connect(probe, $0, length) != 0 else { return false }
                return Darwin.bind(descriptor, $0, length) == 0
            }
        }
    }

    @objc private func start() {
        guard child == nil, let resources = Bundle.main.resourceURL else { return }
        do {
            guard portAvailable() else {
                detail = "端口 30142 不可用"
                updateMenu()
                alert("无法启动服务。请先关闭占用本机 30142 端口的服务，再从菜单中启动。")
                return
            }
            let runtime = resources.appendingPathComponent("runtime")
            let process = Process()
            process.executableURL = resources.appendingPathComponent("bin/node")
            process.arguments = ["server.js"]
            process.currentDirectoryURL = runtime
            var environment = ProcessInfo.processInfo.environment
            for key in ["NEXT_MANUAL_SIG_HANDLE", "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "KEEP_ALIVE_TIMEOUT", "__NEXT_PRIVATE_STANDALONE_CONFIG"] {
                environment.removeValue(forKey: key)
            }
            environment["HOSTNAME"] = "127.0.0.1"
            environment["PORT"] = "30142"
            environment["CLAUDE_WEB_DESKTOP"] = "1"
            environment["NEXT_TELEMETRY_DISABLED"] = "1"
            environment["PATH"] = [resources.appendingPathComponent("bin").path, home.appendingPathComponent(".local/bin").path, "/opt/homebrew/bin", "/usr/local/bin", environment["PATH"] ?? "/usr/bin:/bin"].joined(separator: ":")
            process.environment = environment
            let files = FileManager.default
            try files.createDirectory(at: logURL.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            if !files.fileExists(atPath: logURL.path) {
                files.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
            }
            let log = try FileHandle(forWritingTo: logURL)
            try log.seekToEnd()
            process.standardError = log
            process.standardOutput = log
            process.standardInput = FileHandle.nullDevice
            process.terminationHandler = { [weak self] ended in
                DispatchQueue.main.async { self?.finished(ended) }
            }
            try process.run()
            child = process
            detail = "正在启动…"
            updateMenu()
            check(process, attempts: 90)
        } catch {
            detail = "启动失败"
            updateMenu()
            alert(error.localizedDescription)
        }
    }

    private func check(_ process: Process, attempts: Int) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self = self, self.child === process, !self.stopping, process.isRunning else { return }
            var request = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1)
            request.httpMethod = "HEAD"
            URLSession.shared.dataTask(with: request) { _, response, _ in
                DispatchQueue.main.async {
                    guard self.child === process, !self.stopping, process.isRunning else { return }
                    if (response as? HTTPURLResponse)?.statusCode == 200 {
                        self.ready = true
                        self.detail = "运行中"
                        self.updateMenu()
                        self.open()
                    } else if attempts > 1 {
                        self.check(process, attempts: attempts - 1)
                    } else {
                        self.detail = "启动超时，请查看日志"
                        self.updateMenu()
                    }
                }
            }.resume()
        }
    }

    private func finished(_ process: Process) {
        guard child === process else { return }
        child = nil
        ready = false
        detail = stopping ? "服务已停止" : "启动失败或服务已退出，请检查端口和日志"
        stopping = false
        if quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
        updateMenu()
    }

    @objc private func open() { NSWorkspace.shared.open(address) }
    @objc private func logs() { NSWorkspace.shared.open(logURL) }
    @objc private func copyURL() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(address.absoluteString, forType: .string)
    }
    @objc private func toggleLogin() {
        do {
            let service = SMAppService.mainApp
            if service.status == .enabled { try service.unregister() }
            else {
                try service.register()
                if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
            }
        } catch { alert(error.localizedDescription) }
        updateMenu()
    }
    private func alert(_ message: String) {
        let dialog = NSAlert()
        dialog.messageText = "Claude Code Web"
        dialog.informativeText = message
        dialog.runModal()
    }
    private func confirm() -> Bool {
        let dialog = NSAlert()
        dialog.messageText = "停止本机服务？"
        dialog.informativeText = "正在进行的对话、审批和内置终端将中断。"
        dialog.addButton(withTitle: "取消")
        dialog.addButton(withTitle: "停止")
        return dialog.runModal() == .alertSecondButtonReturn
    }
    @objc private func stop() {
        guard let process = child, process.isRunning, confirm(), process.isRunning else { return }
        terminateService(process)
    }
    private func terminateService(_ process: Process) {
        stopping = true
        ready = false
        detail = "正在停止…"
        updateMenu()
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, self.child === process, self.stopping, process.isRunning else { return }
            Darwin.kill(process.processIdentifier, SIGKILL)
        }
    }
    @objc private func quit() { NSApp.terminate(nil) }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let process = child, process.isRunning else { return .terminateNow }
        if !stopping && !confirm() { return .terminateCancel }
        guard child === process, process.isRunning else { return .terminateNow }
        quitting = true
        if !stopping { terminateService(process) }
        return .terminateLater
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
