// Invoked only by claude-preview-assets-check.mjs. An isolated WebKit content
// world inspects the opaque child frame without granting page scripts access.
import AppKit
import WebKit

final class AssetProbe: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let result = message.body as? String else { exit(1) }
        print(result)
        exit(0)
    }
}

_ = NSApplication.shared
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
configuration.mediaTypesRequiringUserActionForPlayback = []
let content = configuration.userContentController
let probe = AssetProbe()
content.add(probe, contentWorld: .defaultClient, name: "assets")
let source = """
if (window !== top && location.pathname.startsWith('/api/html-preview/')) {
  window.addEventListener('load', () => setTimeout(async () => {
    const result = await (\(CommandLine.arguments[2]))()
    window.webkit.messageHandlers.assets.postMessage(JSON.stringify(result))
  }, 500))
}
"""
content.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                  forMainFrameOnly: false, in: .defaultClient))
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 960, height: 720), configuration: configuration)
let window = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 960, height: 720), styleMask: [], backing: .buffered, defer: false)
window.contentView = view
window.orderBack(nil)
view.loadHTMLString(CommandLine.arguments[1], baseURL: URL(string: "http://127.0.0.1:30142/"))
DispatchQueue.main.asyncAfter(deadline: .now() + 15) { exit(1) }
RunLoop.main.run()
