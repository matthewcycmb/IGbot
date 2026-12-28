"""Offline checks for the private build. Uses synthetic bundles and no account data."""
from pathlib import Path
import plistlib
import tempfile
import unittest

import build


class BuildTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.app = self.root / 'Approval.app'
        self.ext = self.app / 'PlugIns' / 'Approval.appex'
        self.ext.mkdir(parents=True)
        for target in (self.app, self.ext):
            extension = target == self.ext
            binary = build.NAME + (' Extension' if extension else '')
            meta = {
                'CFBundleIdentifier': build.IDENTIFIER + ('.Extension' if extension else ''),
                'CFBundleExecutable': binary, 'MinimumOSVersion': '17.0', 'DTPlatformName': 'iphoneos',
            }
            if extension:
                meta['NSExtension'] = {'NSExtensionPointIdentifier': 'com.apple.Safari.web-extension'}
            (target / 'Info.plist').write_bytes(plistlib.dumps(meta))
            (target / binary).write_bytes(b'test')
        self.vendor = {Path('manifest.json'): b'{}', Path('popup.js'): b'example'}
        for path, contents in self.vendor.items():
            (self.ext / path).write_bytes(contents)

    def test_site_is_only_an_origin(self):
        self.assertEqual(build.origin('https://app.example.org/'), 'https://app.example.org')
        for value in ('http://example.org', 'https://example.org/#invite=private',
                      'https://example.org?code=test', 'https://example.org/invite',
                      'https://user:secret@example.org', 'https://bad..org', 'https://example.org//'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                build.origin(value)

    def test_wrong_archive_never_extracts(self):
        archive = self.root / 'other.zip'
        archive.write_bytes(b'unverified archive')
        with self.assertRaisesRegex(ValueError, 'Unexpected Safari ZIP'):
            build.unpack(archive, self.root / 'vendor')
        self.assertFalse((self.root / 'vendor').exists())

    def test_expected_bundle(self):
        build.verify(self.vendor, self.app, 'iphoneos')

    def test_changed_resource(self):
        (self.ext / 'popup.js').write_bytes(b'edited')
        with self.assertRaisesRegex(ValueError, 'resources'):
            build.verify(self.vendor, self.app, 'iphoneos')

    def test_unexpected_resource(self):
        (self.ext / 'extra.js').write_bytes(b'extra')
        with self.assertRaisesRegex(ValueError, 'resources'):
            build.verify(self.vendor, self.app, 'iphoneos')

    def test_missing_extension(self):
        self.ext.rename(self.root / 'other')
        with self.assertRaisesRegex(ValueError, 'one embedded extension'):
            build.verify(self.vendor, self.app, 'iphoneos')

    def test_wrong_platform(self):
        with self.assertRaisesRegex(ValueError, 'build platform'):
            build.verify(self.vendor, self.app, 'iphonesimulator')

    def test_signed_output_rejected(self):
        (self.ext / '_CodeSignature').mkdir()
        with self.assertRaisesRegex(ValueError, 'unsigned'):
            build.verify(self.vendor, self.app, 'iphoneos')
