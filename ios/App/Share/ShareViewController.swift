import UIKit
import UniformTypeIdentifiers

/**
 * "Compartilhar com o eutimea": the text or link becomes com.eutimea.app://share?text=…, the same
 * link the Android SEND intent becomes, and the app asks what to make of it. Nothing is saved here.
 * When iOS does not let the extension open the app, the text waits in the app group and the app
 * picks it up the next time it is opened (ShareHandoff).
 */
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    private static let maxLength = 5000

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Task { await handOver() }
    }

    private func handOver() async {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        var parts: [String] = []
        if let subject = items.first?.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines), !subject.isEmpty {
            parts.append(subject)
        }
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
               let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL {
                parts.append(url.absoluteString)
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                      let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
                parts.append(text)
            }
        }
        // The subject often repeats the start of the text (Android drops it the same way).
        var seen: [String] = []
        for part in parts.map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) }) where !part.isEmpty {
            if !seen.contains(where: { $0.hasPrefix(part) || part.hasPrefix($0) }) { seen.append(part) }
        }
        let text = String(seen.joined(separator: "\n").prefix(Self.maxLength))
        guard !text.isEmpty else { return finish() }

        var link = URLComponents()
        link.scheme = Eutimea.scheme
        link.host = "share"
        link.queryItems = [URLQueryItem(name: "text", value: text)]
        if let url = link.url, await open(url) { return finish() }
        Eutimea.defaults.set(text, forKey: "pendingShare")
        finish()
    }

    /// Extensions have no UIApplication.shared and may not call open(_:) directly; the responder
    /// chain still reaches the app object, and its method is called through the runtime.
    @MainActor
    private func open(_ url: URL) async -> Bool {
        typealias OpenURL = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, (@convention(block) (Bool) -> Void)?) -> Void
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if current.isKind(of: UIApplication.self), current.responds(to: selector) {
                let function = unsafeBitCast(current.method(for: selector), to: OpenURL.self)
                return await withCheckedContinuation { continuation in
                    function(current, selector, url as NSURL, NSDictionary(), { opened in continuation.resume(returning: opened) })
                }
            }
            responder = current.next
        }
        return false
    }

    private func finish() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}
