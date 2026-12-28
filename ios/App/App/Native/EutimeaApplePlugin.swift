import AuthenticationServices
import Capacitor
import Foundation

/**
 * Sign in with Apple through the system sheet. The page sends the SHA-256 of a one-time nonce; the
 * identity token carries it back and the Worker checks it against the raw nonce it receives
 * (POST /api/auth/apple). Nothing here is stored.
 */
@objc(EutimeaApplePlugin)
public class EutimeaApplePlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "EutimeaApplePlugin"
    public let jsName = "EutimeaApple"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
    ]

    private var pendingCall: CAPPluginCall?

    @objc func signIn(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty else { return call.reject("invalid_nonce") }
        DispatchQueue.main.async {
            self.pendingCall?.reject("superseded")
            self.pendingCall = call
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        defer { pendingCall = nil }
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken, let token = String(data: tokenData, encoding: .utf8) else {
            pendingCall?.reject("apple_failed")
            return
        }
        var result: JSObject = ["identityToken": token, "user": credential.user]
        if let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) }) { result["authorizationCode"] = code }
        // Apple sends the name only the first time the person signs in to this app.
        let name = [credential.fullName?.givenName, credential.fullName?.familyName].compactMap { $0 }.joined(separator: " ")
        if !name.isEmpty { result["name"] = name }
        pendingCall?.resolve(result)
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        defer { pendingCall = nil }
        let canceled = (error as? ASAuthorizationError)?.code == .canceled
        pendingCall?.reject(canceled ? "canceled" : "apple_failed")
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
