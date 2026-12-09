import http.client
import json
from pathlib import Path
import re
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

from server import GalleryConfig, GalleryFileIndex, GalleryRequestHandler


class RequestSecurityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        for name in ('Downloads', 'Documents', 'Projects'):
            (root / name).mkdir()
        self.source = root / 'Downloads' / 'part.scad'
        self.source.write_text('cube(1);')
        config = GalleryConfig(root / 'Downloads', root / 'Documents', root / 'Projects')

        class Handler(GalleryRequestHandler):
            def log_message(self, *args):
                pass

        Handler.config = config
        Handler.file_index = GalleryFileIndex(config)
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.host = '127.0.0.1:' + str(self.http.server_port)
        status, html = self.request('GET', '/')
        self.assertEqual(status, 200)
        self.token = re.search(r'name="gallery-request-token" content="([^"]+)"', html).group(1)
        self.assertNotEqual(self.token, '__GALLERY_REQUEST_TOKEN__')
        self.headers = {'Origin': 'http://' + self.host, 'X-Gallery-Token': self.token,
                        'Content-Type': 'application/json'}
        self.body = json.dumps({'id': 'downloads:part.scad', 'text': 'sphere(2);'})

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, method, path, headers=None, body=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=3)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.read().decode()
        finally:
            connection.close()

    def test_same_origin_page_can_save_source(self):
        status, _ = self.request('POST', '/api/save-scad-source', self.headers, self.body)
        self.assertEqual(status, 200)
        self.assertEqual(self.source.read_text(), 'sphere(2);')

    def test_missing_or_wrong_token_cannot_change_files(self):
        for token in ('', 'wrong'):
            with self.subTest(token=token):
                headers = {**self.headers, 'X-Gallery-Token': token}
                self.assertEqual(self.request('POST', '/api/save-scad-source', headers, self.body)[0], 403)
        self.assertEqual(self.source.read_text(), 'cube(1);')

    def test_foreign_origin_rejected_even_with_correct_token(self):
        for origin in ('https://example.com', 'null', 'http://127.0.0.1:1'):
            headers = {**self.headers, 'Origin': origin}
            self.assertEqual(self.request('POST', '/api/save-scad-source', headers, self.body)[0], 403)
        self.assertEqual(self.source.read_text(), 'cube(1);')

    def test_rebinding_host_cannot_read_page_or_files(self):
        for path in ('/', '/api/files'):
            self.assertEqual(self.request('GET', path, {'Host': 'example.com'})[0], 403)

    def test_cross_site_read_rejected(self):
        self.assertEqual(self.request('GET', '/api/files', {'Sec-Fetch-Site': 'cross-site'})[0], 403)

    def test_simple_form_content_type_rejected(self):
        headers = {**self.headers, 'Content-Type': 'text/plain'}
        self.assertEqual(self.request('POST', '/api/save-scad-source', headers, self.body)[0], 415)
        self.assertEqual(self.source.read_text(), 'cube(1);')

    def test_invalid_json_shapes_rejected(self):
        for body in ('{', '[]', 'null', '"text"'):
            self.assertEqual(self.request('POST', '/api/save-scad-source', self.headers, body)[0], 400)
        self.assertEqual(self.source.read_text(), 'cube(1);')

    def test_invalid_length_rejected_before_body_read(self):
        for length in ('-1', '999999999', 'invalid'):
            headers = {**self.headers, 'Content-Length': length}
            self.assertEqual(self.request('POST', '/api/save-scad-source', headers, '')[0], 400)

    def test_head_does_not_expose_working_directory(self):
        self.assertEqual(self.request('HEAD', '/server.py')[0], 405)

    def test_static_traversal_cannot_read_server_source(self):
        self.assertEqual(self.request('GET', '/%2e%2e/server.py')[0], 404)


if __name__ == '__main__':
    unittest.main()
