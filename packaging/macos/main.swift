import AppKit
import ServiceManagement

private let address = URL(string: "http://127.0.0.1:30142/")!
private let home = FileManager.default.homeDirectoryForCurrentUser
private let logURL = home.appendingPathComponent("Library/Logs/ClaudeCodeWeb/server.log")

// A successful HTTP request alone could have reached a different application
// that won the bind race. Confirm the listening descriptor belongs to our child.
func isListening(pid: Int32, port: UInt16) -> Bool {
    let size = MemoryLayout<proc_fdinfo>.stride
    let required = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
    guard required > 0 else { return false }
    var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(required) / size + 16)
    let used = fds.withUnsafeMutableBytes { proc_pidinfo(pid, PROC_PIDLISTFDS, 0, $0.baseAddress, Int32($0.count)) }
    guard used > 0 else { return false }
    for fd in fds.prefix(Int(used) / size) where fd.proc_fdtype == PROX_FDTYPE_SOCKET {
        var socket = socket_fdinfo()
        let length = Int32(MemoryLayout<socket_fdinfo>.size)
        guard proc_pidfdinfo(pid, fd.proc_fd, PROC_PIDFDSOCKETINFO, &socket, length) == length,
              socket.psi.soi_family == AF_INET, socket.psi.soi_kind == SOCKINFO_TCP else { continue }
        let tcp = socket.psi.soi_proto.pri_tcp
        if tcp.tcpsi_state == TSI_S_LISTEN,
           tcp.tcpsi_ini.insi_laddr.ina_46.i46a_addr4.s_addr == inet_addr("127.0.0.1"),
           tcp.tcpsi_ini.insi_lport == Int32(port.bigEndian) { return true }
    }
    return false
}

final class DesktopService {
    private let port: UInt16
    private let address: URL
    private let resources: URL
    private let logURL: URL
    private(set) var child: Process?
    private(set) var stopping = false
    private(set) var ready = false
    private(set) var detail = "服务已停止"
    var changed: () -> Void = {}
    var started: () -> Void = {}
    var failed: (String) -> Void = { _ in }

    init(resources: URL, logURL: URL, address: URL) {
        self.resources = resources
        self.logURL = logURL
        self.address = address
        port = UInt16(address.port!)
    }

    func portAvailable() -> Bool {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return false }
        defer { close(descriptor) }
        // Match Node's bind semantics for recently closed TCP connections.
        // SO_REUSEPORT stays off. A live wildcard listener is still rejected below.
        var reuse: Int32 = 1
        guard setsockopt(descriptor, SOL_SOCKET, SO_REUSEADDR, &reuse,
                         socklen_t(MemoryLayout.size(ofValue: reuse))) == 0 else { return false }
        var endpoint = sockaddr_in()
        endpoint.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        endpoint.sin_family = sa_family_t(AF_INET)
        endpoint.sin_port = port.bigEndian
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

    func start() {
        guard child == nil else { return }
        do {
            guard portAvailable() else {
                detail = "端口 \(port) 不可用"
                changed()
                failed("无法启动服务。请先关闭占用本机 \(port) 端口的服务，再从菜单中启动。")
                return
            }
            let runtime = resources.appendingPathComponent("runtime")
            let process = Process()
            process.executableURL = resources.appendingPathComponent("bin/node")
            process.arguments = ["desktop-lifetime.mjs"]
            process.currentDirectoryURL = runtime
            var environment = ProcessInfo.processInfo.environment
            for key in ["NEXT_MANUAL_SIG_HANDLE", "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "KEEP_ALIVE_TIMEOUT", "__NEXT_PRIVATE_STANDALONE_CONFIG"] {
                environment.removeValue(forKey: key)
            }
            environment["HOSTNAME"] = "127.0.0.1"
            environment["PORT"] = String(port)
            environment["CLAUDE_WEB_DESKTOP"] = "1"
            environment["CLAUDE_WEB_APP_PID"] = String(getpid())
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
            changed()
            check(process, attempts: 90)
        } catch {
            detail = "启动失败"
            changed()
            failed(error.localizedDescription)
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
                    if let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == self.address,
                       isListening(pid: process.processIdentifier, port: self.port) {
                        self.ready = true
                        self.detail = "运行中"
                        self.changed()
                        self.started()
                    } else if attempts > 1 {
                        self.check(process, attempts: attempts - 1)
                    } else {
                        self.detail = "启动超时，请查看日志"
                        self.changed()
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
        changed()
    }

    func stop() {
        guard let process = child, process.isRunning, !stopping else { return }
        stopping = true
        ready = false
        detail = "正在停止…"
        changed()
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, self.child === process, self.stopping, process.isRunning else { return }
            Darwin.kill(process.processIdentifier, SIGKILL)
        }
    }
}

final class App: NSObject, NSApplicationDelegate {
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let service = DesktopService(resources: Bundle.main.resourceURL!, logURL: logURL, address: address)
    private var quitting = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        status.button?.image = NSImage(systemSymbolName: "terminal", accessibilityDescription: "Claude Code Web")
        service.changed = { [weak self] in
            guard let self else { return }
            if self.quitting, self.service.child == nil { NSApp.reply(toApplicationShouldTerminate: true) }
            else { self.updateMenu() }
        }
        service.started = { [weak self] in self?.open() }
        service.failed = { [weak self] message in self?.alert(message) }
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
        _ = item("Claude Code Web · " + service.detail, nil)
        _ = item("打开工作区", service.ready ? #selector(open) : nil)
        _ = item("复制本机地址", #selector(copyURL))
        _ = item("查看日志", FileManager.default.fileExists(atPath: logURL.path) ? #selector(logs) : nil)
        menu.addItem(.separator())
        _ = item(service.child == nil ? "启动服务" : "停止服务", service.stopping ? nil : (service.child == nil ? #selector(start) : #selector(stop)))
        let login = item("登录时启动", #selector(toggleLogin))
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(.separator())
        _ = item("退出 Claude Code Web", #selector(quit))
        status.menu = menu
        status.button?.toolTip = "Claude Code Web · " + service.detail
    }

    @objc private func start() { service.start() }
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
        guard let process = service.child, process.isRunning, confirm(), process.isRunning else { return }
        if service.child === process { service.stop() }
    }
    @objc private func quit() { NSApp.terminate(nil) }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let process = service.child, process.isRunning else { return .terminateNow }
        if !service.stopping && !confirm() { return .terminateCancel }
        guard service.child === process, process.isRunning else { return .terminateNow }
        quitting = true
        if !service.stopping { service.stop() }
        return .terminateLater
    }
}

#if LIFECYCLE_TEST
runLifecycleTest()
#else
let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
#endif
