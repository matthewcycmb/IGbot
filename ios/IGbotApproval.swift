import SafariServices
import SwiftUI

// The containing app manages Safari settings only. The provider's extension
// owns its approval interface. Only IGbot's server can verify a connection.
@main
struct IGbotApprovalApp: App {
    var body: some Scene {
        WindowGroup { ApprovalGuide() }
    }
}

private struct ApprovalGuide: View {
    @Environment(\.scenePhase) private var phase
    @State private var enabled: Bool?
    @State private var manual = false
    @State private var checking = false
    private var extensionID: String { Bundle.main.bundleIdentifier! + ".Extension" }
    private var settingsPath: String {
        if #available(iOS 18, *) { return "Settings → Apps → Safari → Extensions" }
        return "Settings → Safari → Extensions"
    }
    private var site: URL? {
        guard let address = Bundle.main.object(forInfoDictionaryKey: "IGbotSite") as? String,
              let url = URL(string: address), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil
        else { return nil }
        return url
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    HStack {
                        Text("IG bot").font(.system(.title2, design: .serif, weight: .bold))
                        Spacer()
                        Text("PRIVATE TEST").font(.caption2.weight(.semibold)).tracking(1)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.bottom, 20)
                    Image(systemName: "safari").font(.system(size: 40, weight: .light))
                        .accessibilityHidden(true)
                    Text("Approve on your iPhone").font(.system(.largeTitle, design: .serif, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Keep your Instagram password on Instagram. Use UniLogin in Safari to approve your personal account.")
                        .foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 20) {
                        step(1, enabled == true ? "Extension enabled" : "Enable UniLogin",
                             enabled == true ? "Safari is ready. Approve your account separately below." :
                                "Open \(settingsPath) → UniLogin. Review which websites it can access.")
                        step(2, "Open your invite in Safari",
                             "Use the same Safari profile where you’re signed in at Instagram.com. In your private IG bot invite, tap Connect Instagram → Copy code.")
                        step(3, "Check the username",
                             "In Safari’s page menu, open UniLogin → Link a profile. Paste the code and approve only your account. Return to IG bot to check the result.")
                    }
                    if #available(iOS 26.2, *), enabled != true && !manual {
                        Button {
                            Task {
                                do {
                                    try await SFSafariSettings.openExtensionsSettings(forIdentifiers: [extensionID])
                                } catch {
                                    manual = true
                                }
                            }
                        } label: {
                            Label("Open Safari settings", systemImage: "gearshape")
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                        }
                        .buttonStyle(.borderedProminent).tint(.indigo)
                        .disabled(checking)
                    }
                    if let site {
                        Link(destination: site) {
                            Label("Open IG bot", systemImage: "arrow.up.right")
                                .frame(maxWidth: .infinity).padding(.vertical, 8)
                        }
                        .buttonStyle(.bordered)
                        Text("Already opened your invite? Use this shortcut if Safari is your default browser. Otherwise return to the invite tab.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Divider()
                    Text("Before you approve").font(.headline)
                    Text("UniLogin is a third-party extension with access to sensitive browser data. Restrict access to the sites needed for this connection. Approval shares your Instagram session with Unipile. IG bot can then read new messages and send confirmations and reminders in enabled chats.").font(.footnote).foregroundStyle(.secondary)
                    Text("Only approve a code you requested yourself. If Safari can’t complete approval, stop and let the code expire.").font(.footnote).foregroundStyle(.secondary)
                }
                .frame(maxWidth: 520, alignment: .leading).padding(24)
            }
            .task(id: phase) {
                guard phase == .active else { return }
                if #available(iOS 26.2, *) {
                    checking = true
                    defer { checking = false }
                    let state = try? await SFSafariExtensionManager.stateOfExtension(withIdentifier: extensionID)
                    if !Task.isCancelled { enabled = state?.isEnabled }
                }
            }
        }
    }

    private func step(_ n: Int, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text(String(n)).font(.subheadline.weight(.semibold))
                .frame(width: 30, height: 30).background(.indigo.opacity(0.11), in: Circle())
                .foregroundStyle(.indigo)
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.headline)
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
