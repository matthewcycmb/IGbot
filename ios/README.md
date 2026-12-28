# IGbot Approval for iPhone and iPad

**Private compatibility study.** A separate development-signed build of IGbot Approval 1.0 (1) was installed and launched on one authorized iPhone 16e. The app process remained running after launch. All 15 UniLogin resources matched the pinned archive in the signed extension. Safari permissions and Instagram approval remain unverified. Nothing has been published. The build script below remains local and does not install an app.

## What the user would do

The proposed flow assumes a signed app is already installed. There is no verified public iOS download. See the [connection guide](../docs/instagram-connection.md#iphone-and-ipad-approval) for the full steps.

The installed build includes an **Open IG bot** shortcut to the personal pilot website. The shortcut contains no invite or account credentials. An existing pilot page may still mention a computer. For this test, use the code from that page in UniLogin on the same iPhone. If the account is already connected, leave it connected.

1. Enable UniLogin under Safari settings. On iOS 26.2 and later the containing app can open extension settings and check the enabled state. Earlier systems show manual steps.
2. Use Safari to sign in directly at Instagram.com if necessary. A login in the Instagram app alone won’t supply a Safari session.
3. Open the private IGbot invite in the same Safari profile. Tap **Connect Instagram** and **Copy code**. The code is private and may remain on the system clipboard.
4. Open Safari’s page menu, choose **UniLogin → Link a profile**, paste only the code just requested, check the account and approve. Return to the original tab. If the extension cannot find the profile, stop and let the code expire.
5. IGbot waits for a signed provider event and verifies the account before showing **Open Instagram DMs**. The enabled state of the extension by itself grants no IGbot access.

Other iOS browsers prompt the user to reopen the original personal invite in Safari before exchanging it. An already approved account can reconnect after a server identity check. An expired grant in one of those browsers leaves any pending Safari approval intact.

## Build and verify locally

Use macOS, Python 3, full Xcode with the Safari web extension packager, and an SDK that includes the iOS 26.2 Safari settings APIs. This study used Xcode 26.6 and the iOS 26.5 SDK on Apple silicon. The deployment target is iOS 17.

The build accepts the vendor’s Safari ZIP for UniLogin 0.5.19, identified by the SHA-256 digest in [build.py](build.py). The ZIP stays in the ignored directory `.local/iphone-study/vendor.zip`. The build has no download step. To use your own authorized copy, add `--zip /path/to/vendor.zip`. Review future versions and their permissions before changing the expected digest.

Run from the repository root.

```sh
python3 -B -m unittest discover -s ios
python3 -B ios/build.py
python3 -B ios/build.py --simulator
```

Each run creates a private directory under `.local/iphone-study/build-*/` containing the Xcode project, build log and local product. The optional `--site https://app.example.org` adds a website shortcut. Use a public HTTPS origin only. Never embed a private invite, token, username, password or API key.

The build invokes [Apple’s packager](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari), replaces the sample app and native message logger, and disables Xcode signing. The iPhone product is unsigned. The arm64 Simulator linker adds its usual local ad hoc signature without a developer identity or provisioning profile. The script checks the platform, bundle identifiers, deployment targets, embedded extension type and resource bytes against the pinned archive. It never installs or launches the app.

## Privacy and release blockers

- [Unipile’s UniLogin flow](https://developer.unipile.com/v2.0/reference/startauthintent) connects an active browser session. The third-party extension can share sensitive Instagram session access with Unipile. Neither IGbot’s native app nor its website requests an Instagram password or copies browser cookies. Personal setup has no hosted password fallback.
- The vendor manifest requests cookies, scripting, storage, alarms and native messaging. Its site list includes Instagram, UniLogin and unrelated social networks. Optional access covers other websites. Review each permission, restrict access to required sites and stop if the extension demands unnecessarily broad access.
- Apple’s packager flagged `include_globs` on the vendor’s UniLogin website content script. Safari may match more pages on those domains than the vendor intended. The private build leaves the vendor files unchanged. The native handler returns an empty response and logs no messages. Confirm with the vendor whether this affects functionality or requires a supported iOS build.
- Before any distribution, obtain confirmation of iOS support, required permissions and redistribution rights from UniLogin or Unipile. Review the [UniLogin terms](https://www.unilogin.app/terms), [Apple’s requirements](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension) and Instagram’s permission requirements. Keep the ZIP, generated projects and products private.

## Test boundaries

The offline Python tests exercise archive rejection, URL validation and bundle checks. Playwright in [tests/web.spec.ts](../tests/web.spec.ts) checks the website with synthetic personal accounts, including a 320-pixel display, denied clipboard access, code expiration, revoked grants, reloads and an approval simulated by the server. [Route tests](../tests/routes.db.ts) exercise signed callbacks, identity checks and restoration using a test database and simulated provider.

WebKit browser tests do not run the extension. Device-only checks still include enabling the extension, limiting website access, recognizing the correct signed-in Instagram profile, explicit approval or denial, a real signed callback and verification of an actual personal inbox connection. These checks require a separately authorized test. No device action is part of the local build.
