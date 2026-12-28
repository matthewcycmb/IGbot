import Foundation

// Deliberately omit the packager's sample message logger and echo.
// IGbot does not ask the extension for any account data.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        context.completeRequest(returningItems: [], completionHandler: nil)
    }
}
