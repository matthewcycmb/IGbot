#!/usr/bin/env python3
"""Local Safari compatibility build. No signing identity, provisioning or installation."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit
import zipfile

SOURCE = Path(__file__).resolve().parent
OUT = SOURCE.parent / '.local' / 'iphone-study'
VENDOR_SHA256 = 'ea2f01b5c9ae20bbd99e7bc5ba1eed70950f68765f5dda6129b2234b9f588a69'
NAME = 'IGbotApproval'
IDENTIFIER = 'app.igbot.IGbotApproval'
ENV = {k: os.environ[k] for k in ['HOME', 'PATH', 'LANG', 'TMPDIR', 'DEVELOPER_DIR'] if k in os.environ}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def origin(value):
    url = urlsplit(value)
    require(url.scheme == 'https' and url.hostname and len(url.hostname) <= 253 and
            all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label)
                for label in url.hostname.split('.')) and
            value in ('https://' + url.hostname, 'https://' + url.hostname + '/'),
            'Supply only an HTTPS site origin without credentials, invites or paths.')
    return 'https://' + url.hostname


def unpack(archive, directory):
    require(hashlib.sha256(archive.read_bytes()).hexdigest() == VENDOR_SHA256,
            'Unexpected Safari ZIP. Verify the source and review the release before updating the pin.')
    with zipfile.ZipFile(archive) as z:
        for path in z.namelist():
            require(not path.startswith('/') and '..' not in Path(path).parts, 'Invalid ZIP entry')
        z.extractall(directory)
    manifest = json.loads((directory / 'manifest.json').read_text())
    require(manifest['version'] == '0.5.19' and manifest['manifest_version'] == 3,
            'Unknown Safari extension')
    return manifest


def prepare(work, site):
    root = work / 'project' / NAME
    subprocess.run(['xcrun', 'safari-web-extension-packager', '--ios-only', '--no-prompt',
                    '--no-open', '--copy-resources', '--swift', '--app-name', NAME,
                    '--project-location', str(root.parent), '--bundle-identifier', IDENTIFIER,
                    str(work / 'vendor')], check=True, env=ENV)
    app, extension = root / NAME, root / (NAME + ' Extension')
    # Replace Apple's sample container and message logger. The native app
    # contains no WebView, input fields, or programmatic website access.
    shutil.copyfile(SOURCE / 'IGbotApproval.swift', app / 'AppDelegate.swift')
    for name in ('SceneDelegate.swift', 'ViewController.swift'):
        (app / name).write_text('// The containing app uses the SwiftUI lifecycle.\n')
    shutil.copyfile(SOURCE / 'SafariWebExtensionHandler.swift', extension / 'SafariWebExtensionHandler.swift')
    info = app / 'Info.plist'
    plist = plistlib.loads(info.read_bytes())
    plist.pop('UIApplicationSceneManifest', None)
    plist['UILaunchScreen'] = {}
    if site:
        plist['IGbotSite'] = origin(site)
    info.write_bytes(plistlib.dumps(plist))
    project = root / (NAME + '.xcodeproj')
    settings = project / 'project.pbxproj'
    pbx = settings.read_text()
    pbx = re.sub(r'IPHONEOS_DEPLOYMENT_TARGET = [0-9.]+;', 'IPHONEOS_DEPLOYMENT_TARGET = 17.0;', pbx)
    pbx = pbx.replace('INFOPLIST_KEY_CFBundleDisplayName = IGbotApproval;',
                      'INFOPLIST_KEY_CFBundleDisplayName = "IGbot Approval";')
    pbx = pbx.replace('INFOPLIST_KEY_CFBundleDisplayName = "IGbotApproval Extension";',
                      'INFOPLIST_KEY_CFBundleDisplayName = "UniLogin";')
    # This local prototype needs no template web page, icon catalog or
    # storyboards. Build against the SDK even when no Simulator is installed.
    skip = ('INFOPLIST_KEY_UILaunchStoryboardName', 'INFOPLIST_KEY_UIMainStoryboardFile',
            'ASSETCATALOG_COMPILER_APPICON_NAME', 'ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME',
            'Assets.xcassets in Resources', 'Main.storyboard in Resources',
            'LaunchScreen.storyboard in Resources', 'Main.html in Resources',
            'Style.css in Resources', 'Icon.png in Resources')
    pbx = ''.join(line for line in pbx.splitlines(True) if not any(x in line for x in skip))
    for target in [IDENTIFIER, IDENTIFIER + '.Extension']:
        require('PRODUCT_BUNDLE_IDENTIFIER = ' + target + ';' in pbx, 'Unexpected bundle identifier')
    settings.write_text(pbx)
    return project


def resources(directory):
    return {p.relative_to(directory): p.read_bytes() for p in directory.rglob('*') if p.is_file()}


def verify(vendor, app, sdk):
    require(Path('manifest.json') in vendor, 'Missing vendor manifest')
    plugins = list((app / 'PlugIns').glob('*.appex'))
    require(len(plugins) == 1, 'Expected one embedded extension')
    ext = plugins[0]
    for target, suffix in [(app, ''), (ext, '.Extension')]:
        meta = plistlib.loads((target / 'Info.plist').read_bytes())
        require(meta['CFBundleIdentifier'] == IDENTIFIER + suffix, 'Bundle ID mismatch')
        require(meta['DTPlatformName'] == sdk, 'Unexpected build platform')
        executable = NAME + (' Extension' if suffix else '')
        require(meta['CFBundleExecutable'] == executable and (target / executable).is_file(),
                'Missing or unexpected executable')
        require(meta['MinimumOSVersion'] == '17.0', 'Wrong deployment target')
        require(not (target / '_CodeSignature').exists(), 'Expected an unsigned build')
        if suffix:
            require(meta['NSExtension']['NSExtensionPointIdentifier'] == 'com.apple.Safari.web-extension',
                    'Invalid extension type')
    actual = resources(ext)
    for path in (Path('Info.plist'), Path(NAME + ' Extension')):
        actual.pop(path)
    require(actual == vendor, 'Unexpected, missing or changed extension resources')
    print('Verified', len(vendor), 'unchanged vendor files and both local bundles.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, default=OUT / 'vendor.zip')
    parser.add_argument('--site', type=origin, help='Optional public HTTPS origin, never an invite URL.')
    parser.add_argument('--simulator', action='store_true', help='Compile for generic Simulator instead.')
    args = parser.parse_args()
    os.umask(0o077)
    OUT.mkdir(parents=True, exist_ok=True)
    require(shutil.disk_usage(OUT).free > 800 * 1024**2, 'Low disk space, skipping Xcode build.')
    work = Path(tempfile.mkdtemp(dir=OUT, prefix='build-'))
    print('Local build:', work, flush=True)
    unpack(args.zip, work / 'vendor')
    vendor = resources(work / 'vendor')
    project = prepare(work, args.site)
    sdk = 'iphonesimulator' if args.simulator else 'iphoneos'
    log = work / 'xcodebuild.log'
    with log.open('w') as output:
        result = subprocess.run(['xcodebuild', '-project', str(project), '-target', NAME,
                                 '-configuration', 'Debug', '-sdk', sdk, 'ARCHS=arm64',
                                 'SYMROOT=' + str(work / 'Products'), 'OBJROOT=' + str(work / 'Objects'),
                                 '-jobs', '2', 'CODE_SIGNING_ALLOWED=NO', 'CODE_SIGNING_REQUIRED=NO',
                                 'COMPILER_INDEX_STORE_ENABLE=NO', 'ENABLE_USER_SCRIPT_SANDBOXING=YES',
                                 'ONLY_ACTIVE_ARCH=NO', 'build'], stdout=output, stderr=subprocess.STDOUT, env=ENV)
    if result.returncode:
        raise SystemExit('Build failed. Review ' + str(log))
    app = work / 'Products' / ('Debug-' + sdk) / (NAME + '.app')
    verify(vendor, app, sdk)
    print('Project:', project)
    print('Local product:', app)


if __name__ == '__main__':
    main()
