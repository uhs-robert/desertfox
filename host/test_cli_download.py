"""Tests of `desertfox --app thunderbird mail download`: the address checks, the limits, the file types and what is left
on disk, against a fake bridge and a TLS server on 127.0.0.1. No test resolves a name or leaves this machine: the
download takes its resolver, its address check and its TLS roots as arguments, and only the tests pass them."""
import contextlib
import functools
import io
import os
import shutil
import signal
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import threading
import time
import tracemalloc
import unittest
from unittest import mock

import test_bridge
from test_cli import CLI_PATH, load_script
from test_cli_mail import MailCliCase, envelope
from test_self_update import LocalTlsServer

REF = "0123456789abcdef" * 2
PDF = b"%PDF-1.7\n\x00\xff body"
HOST = "files.example"
CONTACTED = "the sender's server was contacted"
NOT_CONTACTED = "no request was sent"


def response(body=b"", status="200 OK", headers=(), length=None):
    lines = ["HTTP/1.1 " + status, "Content-Length: %d" % (len(body) if length is None else length), *headers]
    return "\r\n".join(lines).encode("latin-1") + b"\r\n\r\n" + body


def redirect(location, status="302 Found"):
    return response(status=status, headers=["Location: " + location])


class PublicAddressTest(unittest.TestCase):
    def test_only_public_addresses_pass_also_inside_ipv6(self):
        is_public = load_script("desertfox").is_public_address
        for address in ("8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"):
            self.assertTrue(is_public(address), address)
        for address in ("127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "255.255.255.255", "240.0.0.1", "192.0.2.1", "224.0.0.251", "239.1.1.1", "233.252.1.1",
                        "::1", "::", "fe80::1", "fe80::1%lo", "fc00::1", "fd12::1", "fec0::1", "2001:db8::1", "ff02::1", "ff0e::1",
                        "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:224.0.0.1", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b::e000:fb", "64:ff9b:1::7f00:1", "2002:7f00:1::1", "2002:a00:1::1",
                        "", "files.example", "8.8.8.8 "):
            self.assertFalse(is_public(address), address)


class UrlTargetTest(unittest.TestCase):
    def test_an_https_address_gives_its_host_port_and_request_target(self):
        cli = load_script("desertfox")
        for url, target in (("https://files.example", (HOST, 443, "/")), ("https://FILES.example:8443/a%20b?q=1&r=#top", (HOST, 8443, "/a%20b?q=1&r=")),
                            ("https://files.example?q", (HOST, 443, "/?q")), ("https://[2606:4700::1111]:444//x", ("2606:4700::1111", 444, "//x"))):
            self.assertEqual(tuple(cli.url_target(url)), target)

    def test_every_other_address_is_refused_with_a_text_that_does_not_quote_it(self):
        cli = load_script("desertfox")
        for url in ("", "http://secret.example/", "ftp://secret.example/", "file:///secret", "//secret.example/", "https://", "https:///secret", "https://ann@secret.example/", "https://ann:pw@secret.example/", "https://@secret.example/",
                    "https://secret.example\\@files.example/", "https://secret.example:0/", "https://secret.example:99999/", "https://secret.example:x/", "https://[secret/", "https://[fe80::1%25lo]/",
                    "https://secret.example/a b", "https://secret.example/\r\nX: y", "https://s\u00e9cret.example/", "https://secret%2eexample/"):
            with self.assertRaises(cli.SaveRefused, msg=url) as caught:
                cli.url_target(url)
            self.assertNotIn("secret", str(caught.exception), url)


@unittest.skipIf(shutil.which("openssl") is None, "openssl not found")
class DownloadCase(MailCliCase):
    @classmethod
    def setUpClass(cls):
        cls.cert_dir = tempfile.TemporaryDirectory(prefix="dfcert")
        cls.addClassCleanup(cls.cert_dir.cleanup)
        cls.cert, cls.key = (os.path.join(cls.cert_dir.name, name) for name in ("cert.pem", "key.pem"))
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=files.example", "-addext", "subjectAltName=DNS:files.example,DNS:next.example",
                        "-days", "1", "-keyout", cls.key, "-out", cls.cert], check=True, capture_output=True, timeout=60)

    def setUp(self):
        super().setUp()
        self.cli = load_script("desertfox")
        self.cli.app = "thunderbird"
        self.folder = os.path.realpath(os.path.join(self.runtime, "saved"))
        os.mkdir(self.folder)
        self.trusts_test_cert = ssl.create_default_context(cafile=self.cert)
        self.heads = []
        self.looked_up = []

    def tls_server(self, *answers):
        """A server that gives each connection the next answer: bytes, or a function of (tls socket, stop event)."""
        left = list(answers)

        def respond(tls, stop, head):
            self.heads.append(head.decode("latin-1"))
            answer = left.pop(0)
            if callable(answer):
                answer(tls, stop)
            else:
                tls.sendall(answer)

        server = LocalTlsServer(self.cert, self.key, respond)
        self.addCleanup(server.close)
        self.port = server.port
        return server

    def resolve(self, host, port, type=0):
        self.looked_up.append(host)
        return [(socket.AF_INET, type, 6, "", ("127.0.0.1", port))]

    def url(self, path="/r/abc", host=HOST):
        return "https://%s:%d%s" % (host, self.port, path)

    def serve_link(self, url=None, name="Offer 12.pdf", **fields):
        """A bridge that answers one linked_document request."""
        with contextlib.suppress(FileNotFoundError):
            os.unlink(os.path.join(self.runtime, "desertbird", "bridge.sock"))
        return self.serve({"ok": True, "url": self.url() if url is None else url, "name": name, **fields})

    def download(self, *options, words=None, **fetch_arguments):
        """(exit code, stdout, stderr) of one download in this process."""
        arguments = {"resolve": self.resolve, "is_public": lambda address: address == "127.0.0.1", "context": self.trusts_test_cert, **fetch_arguments}
        out, err = io.TextIOWrapper(io.BytesIO(), encoding="utf-8"), io.StringIO()
        with mock.patch.dict(os.environ, {"XDG_RUNTIME_DIR": self.runtime}), mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stderr", err):
            code = self.cli.mail_download([*(words or ["42", REF, self.folder]), *options], fetch=functools.partial(self.cli.fetch_linked_document, **arguments))
            out.flush()
        return code, out.buffer.getvalue().decode(), err.getvalue()

    def assert_refused(self, done, text, contact, code=1):
        self.assertEqual((done[0], done[1]), (code, ""), done[2])
        self.assertIn(text, done[2])
        self.assertTrue(done[2].endswith("; %s\n" % contact), done[2])
        self.assertNotIn(".example", done[2])
        self.assertNotIn("127.0.0.1", done[2])
        self.assertEqual(os.listdir(self.folder), [])

    def refused_answer(self, answer, text, name="Offer 12.pdf", **fetch_arguments):
        """One download whose one answer is refused after exactly one request."""
        self.heads.clear()
        self.tls_server(answer)
        self.serve_link(name=name)
        self.assert_refused(self.download(**fetch_arguments), text, CONTACTED)
        self.assertEqual(len(self.heads), 1, "a download never tries again")


class DownloadTest(DownloadCase):
    def test_a_download_after_a_redirect_saves_a_private_file_and_prints_server_text_inside_the_envelope(self):
        self.tls_server(lambda tls, stop: tls.sendall(redirect(self.url("/f?t=1", "next.example"))), response(PDF, headers=["Content-Type: application/pdf"]))
        bridge = self.serve_link()
        code, out, err = self.download()
        self.assertEqual((code, err), (0, ""))
        path = os.path.join(self.folder, "linked-42-01234567.pdf")
        self.assertEqual(out.split("<<<UNTRUSTED")[0], "saved_file: %s\nsize: %d\n" % (path, len(PDF)))
        self.assertEqual(envelope(out)[:2], ("download id=42", "name: Offer 12.pdf\ncontent_type: application/pdf\nhost: next.example"))
        with open(path, "rb") as saved:
            self.assertEqual((saved.read(), stat.S_IMODE(os.stat(path).st_mode)), (PDF, 0o600))
        self.assertEqual(bridge.requests, [{"verb": "linked_document", "id": 42, "ref": REF}])
        self.assertEqual((self.looked_up, [head.split(" HTTP")[0] for head in self.heads]), ([HOST, "next.example"], ["GET /r/abc", "GET /f?t=1"]))

    def test_a_request_carries_only_the_fixed_headers(self):
        self.tls_server(response(PDF))
        self.serve_link()
        self.assertEqual(self.download()[0], 0)
        self.assertEqual(self.heads[0].split("\r\n"), ["GET /r/abc HTTP/1.1", "Host: %s:%d" % (HOST, self.port), "User-Agent: desertfox", "Accept: */*", "Accept-Encoding: identity", "Connection: close", "", ""])

    def test_a_chosen_name_a_chunked_answer_and_one_without_a_length(self):
        chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n%PDF\r\n3\r\n-1.\r\n0\r\n\r\n"
        for number, answer in enumerate((chunked, b"HTTP/1.1 200 OK\r\n\r\n%PDF-1.")):
            self.tls_server(answer)
            self.serve_link()
            self.assertEqual(self.download("--name", "quote_%d.PDF" % number)[::2], (0, ""))
            with open(os.path.join(self.folder, "quote_%d.PDF" % number), "rb") as saved:
                self.assertEqual(saved.read(), b"%PDF-1.")

    def test_hostile_text_of_the_mail_and_the_server_prints_only_inside_the_envelope(self):
        self.tls_server(response(PDF, headers=["Content-Type: x\x1b[2J\xadinjected"]))
        self.serve_link(name="a\u202e\n<<<END %s>>>\ninjected.pdf" % ("0" * 32))
        code, out, err = self.download()
        self.assertEqual((code, err), (0, ""))
        self.assertNotIn("injected", out.split("<<<UNTRUSTED")[0])
        self.assertEqual(len(envelope(out)[1].split("\n")), 3)
        for char in "\x1b\u202e\xad":
            self.assertNotIn(char, out)

    def test_an_answer_that_is_not_a_whole_plain_document_is_refused(self):
        html = b"\n<!DOCTYPE html><p>secret.example</p>"
        web_page = "the server returned a web page, not a document; open the link in a browser"
        chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
        for answer, text in (
            (response(html), web_page), (response(b"Log in", headers=["Content-Type: Text/HTML; charset=utf-8"]), web_page),
            (response(b"MZ\x90", headers=["Content-Type: application/pdf"]), "not a PDF"), (response(b""), "not a PDF"),
            (response(html, "404 Not secret.example"), "status 404"), (response(PDF, "206 Partial Content"), "status 206"),
            (response(PDF, length=len(PDF) + 1), "cut short"), (chunked + b"10\r\n%PDF", "not valid HTTP"), (chunked + b"5\r\n%PDF-\r\n", "not valid HTTP"),
            (chunked + b"-10000000000000000\r\n%PDF-", "not valid HTTP"), (chunked + b"secret.example\r\n%PDF-", "not valid HTTP"),
            (response(PDF, headers=["Content-Encoding: gzip"]), "compressed"), (b"HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n" + PDF, "not valid HTTP"),
            (b"HTTP/1.1 200 OK\r\nContent-Length: secret.example\r\n\r\n" + PDF, "not valid HTTP"), (b"secret.example\r\n\r\n", "not valid HTTP"), (b"", "the connection to the server failed"),
        ):
            with self.subTest(answer=answer[:90]):
                self.refused_answer(answer, text)

    def test_the_size_limit_counts_what_arrives(self):
        with mock.patch.object(self.cli, "MAX_DOCUMENT_BYTES", 100):
            chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
            endless = lambda head: lambda tls, stop: [tls.sendall(head), *(tls.sendall(b"%PDF-" + b"x" * 5000) for _ in iter(stop.is_set, True))]
            for answer in (response(b"", length=101), b"HTTP/1.1 200 OK\r\n\r\n" + b"x" * 101, chunked + b"65\r\n" + b"x" * 101 + b"\r\n0\r\n\r\n", endless(chunked + b"-1\r\n"), endless(b"HTTP/1.1 200 OK\r\n\r\n")):
                self.refused_answer(answer, "too large: the limit is 100 bytes")
            exact = b"%PDF-" + b"x" * 95
            self.tls_server(response(exact))
            self.serve_link()
            self.assertEqual(self.download()[0], 0)

    def test_a_body_in_tiny_chunks_takes_about_the_memory_of_its_bytes(self):
        tiny_chunks = mock.NonCallableMock(status=200, chunked=True, length=None, getheader=lambda name, default=None: default, read1=lambda size: bytes(bytearray(b"xy")))
        limit = 200000
        with mock.patch.object(self.cli, "MAX_DOCUMENT_BYTES", limit):
            tracemalloc.start()
            self.addCleanup(tracemalloc.stop)
            with self.assertRaisesRegex(self.cli.SaveRefused, "too large"):
                self.cli.document_content(tiny_chunks)
            self.assertLess(tracemalloc.get_traced_memory()[1], 4 * limit)

    def test_a_server_that_drips_stops_at_the_total_deadline(self):
        def drip(head):
            def answer(tls, stop):
                tls.sendall(head)
                give_up = time.monotonic() + 8
                while not stop.is_set() and time.monotonic() < give_up:
                    tls.sendall(b"x")
                    time.sleep(0.05)
            return answer

        handler = signal.getsignal(signal.SIGALRM)
        with mock.patch.object(self.cli, "DOWNLOAD_TIMEOUT_S", 1):
            for head in (response(length=100000), b"HTTP/1.1 200 OK\r\nX-Slow: "):
                started = time.monotonic()
                self.refused_answer(drip(head), "took longer than 1 s")
                self.assertLess(time.monotonic() - started, 4)
        self.assertEqual((signal.getsignal(signal.SIGALRM), signal.getitimer(signal.ITIMER_REAL)), (handler, (0.0, 0.0)))


class RedirectTest(DownloadCase):
    def test_a_redirect_to_a_refused_address_is_not_followed(self):
        self.tls_server()
        for location, text in (("http://next.example/", "does not use https"), ("file:///etc/passwd", "does not use https"), ("https://ann:pw@next.example/", "user name"), ("//ann@next.example/", "user name"),
                               ("https://next.example:99999/", "not valid"), ("https://next.example:0/", "not valid"), ("https://[next.example/", "not valid"), ("https://n\xe9xt.example/", "not valid"), ("", "without an address")):
            with self.subTest(location=location):
                self.refused_answer(redirect(location), text)

    def test_each_redirect_is_looked_up_and_checked_again(self):
        def resolve(host, port, type=0):
            self.looked_up.append(host)
            return [(socket.AF_INET, type, 6, "", ("127.0.0.1" if host == HOST else "10.0.0.1", port))]

        self.refused_answer(redirect("https://next.example/"), "not public", resolve=resolve)
        self.assertEqual(self.looked_up, [HOST, "next.example"])

    def test_a_relative_redirect_with_raw_spaces_and_bytes_is_escaped(self):
        for status in ("301 Moved", "302 Found", "303 See Other", "307 Temporary Redirect", "308 Permanent Redirect"):
            self.heads.clear()
            self.tls_server(redirect("/d/Offer 1%20\xc3\xa9.pdf?a=b", status), response(PDF))
            self.serve_link()
            self.assertEqual(self.download()[::2], (0, ""))
            self.assertTrue(self.heads[1].startswith("GET /d/Offer%201%20%C3%A9.pdf?a=b HTTP/1.1\r\n"), self.heads[1])
            os.unlink(os.path.join(self.folder, "linked-42-01234567.pdf"))

    def test_five_redirects_pass_and_a_sixth_is_refused(self):
        self.tls_server(*[redirect("/next")] * 5, response(PDF))
        self.serve_link()
        self.assertEqual(self.download()[0], 0)
        os.unlink(os.path.join(self.folder, "linked-42-01234567.pdf"))
        self.heads.clear()
        self.tls_server(*[redirect("/next")] * 6, response(PDF))
        self.serve_link()
        self.assert_refused(self.download(), "more than 5 redirects", CONTACTED)
        self.assertEqual(len(self.heads), 6)

    def test_the_body_of_a_redirect_is_never_read(self):
        def endless_redirect(tls, stop):
            tls.sendall(response(b"x" * 1024, "302 Found", ["Location: /next"], length=100000000))
            stop.wait(10)

        self.tls_server(endless_redirect, response(PDF))
        self.serve_link()
        with mock.patch.object(self.cli, "DOWNLOAD_TIMEOUT_S", 5):
            self.assertEqual(self.download()[0], 0)


class AddressCheckTest(DownloadCase):
    def test_one_address_that_is_not_public_refuses_the_host_before_any_connection(self):
        self.tls_server()
        for addresses in (["10.0.0.1"], ["8.8.8.8", "127.0.0.1"], ["::ffff:127.0.0.1"], ["2606:4700::1111", "64:ff9b::7f00:1"], ["224.0.0.1"]):
            self.serve_link()
            with mock.patch.object(self.cli, "connect_to_one_of", side_effect=AssertionError("connected")):
                done = self.download(is_public=self.cli.is_public_address, resolve=lambda host, port, type=0: [(socket.AF_INET6 if ":" in address else socket.AF_INET, type, 6, "", (address, port)) for address in addresses])
            self.assert_refused(done, "not public", NOT_CONTACTED)

    def test_number_forms_of_a_local_address_are_refused_by_the_real_lookup(self):
        for host in ("127.0.0.1", "2130706433", "0x7f.1", "[::1]", "[::ffff:127.0.0.1]"):
            self.serve_link("https://%s/x" % host)
            self.assert_refused(self.download(resolve=socket.getaddrinfo, is_public=self.cli.is_public_address), "not public", NOT_CONTACTED)

    def test_the_connection_goes_to_the_checked_address_without_a_second_lookup(self):
        self.tls_server(response(PDF))
        self.serve_link()
        with mock.patch.object(socket, "getaddrinfo", side_effect=AssertionError("looked up again")):
            self.assertEqual(self.download()[::2], (0, ""))
        self.assertEqual(self.looked_up, [HOST])

    def test_a_dead_address_gives_way_to_the_next_one(self):
        self.tls_server(response(PDF))
        with socket.create_server(("127.0.0.1", 0)) as closed:
            dead_port = closed.getsockname()[1]
        self.serve_link()
        self.assertEqual(self.download(resolve=lambda host, port, type=0: [(socket.AF_INET, type, 6, "", ("127.0.0.1", each)) for each in (dead_port, port)])[0], 0)
        self.assertEqual(len(self.heads), 1)

    def test_a_name_that_is_not_found_and_a_server_that_does_not_answer(self):
        self.port = 1
        for error in (socket.gaierror(-2, "files.example"), UnicodeError("label too long")):
            self.serve_link()
            self.assert_refused(self.download(resolve=mock.Mock(side_effect=error)), "could not be looked up", NOT_CONTACTED)
        with socket.create_server(("127.0.0.1", 0)) as closed:
            self.port = closed.getsockname()[1]
        self.serve_link()
        self.assert_refused(self.download(), "could not connect", CONTACTED)

    def test_the_certificate_must_fit_the_host_and_come_from_a_trusted_root(self):
        self.tls_server()
        self.serve_link(self.url(host="other.example"))
        self.assert_refused(self.download(), "certificate could not be verified", CONTACTED)
        self.serve_link()
        # The environment must not add the test certificate to the roots.
        with mock.patch.dict(os.environ, {"SSL_CERT_FILE": self.cert, "SSL_CERT_DIR": self.cert_dir.name, "SSLKEYLOGFILE": os.path.join(self.folder, "keys")}):
            self.assert_refused(self.download(context=None), "certificate could not be verified", CONTACTED)
        self.assertEqual(self.heads, [])

    def test_the_first_address_is_checked_like_a_redirect(self):
        for url, text in (("http://files.example/x", "does not use https"), ("https://ann@files.example/x", "user name"), ("https://files.example:0/x", "not valid")):
            self.serve_link(url)
            self.assert_refused(self.download(), text, NOT_CONTACTED)
        self.assertEqual(self.looked_up, [])


class DocumentTypeTest(DownloadCase):
    def test_the_signature_decides_and_the_name_picks_within_it(self):
        office, old_office = b"PK\x03\x04rest", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1rest"
        for content, claimed, extension in (
            (PDF, "docx", "pdf"), (b"{\\rtf1", "doc", "rtf"), *[(office, kind, kind) for kind in ("docx", "xlsx", "pptx", "odt", "ods")], *[(old_office, kind, kind) for kind in ("doc", "xls", "ppt")],
            (office, "pdf", None), (office, "doc", None), (old_office, "docx", None), (b" " + PDF, "pdf", None),
        ):
            with self.subTest(content=content, claimed=claimed):
                document = self.cli.LinkedDocument(content, "text/html", HOST)
                if extension:
                    self.assertEqual(self.cli.document_extension(document, claimed), extension)
                else:
                    self.assertRaises(self.cli.SaveRefused, self.cli.document_extension, document, claimed)

    def test_the_name_and_not_the_address_gives_the_type(self):
        self.tls_server(response(b"PK\x03\x04rest"))
        self.serve_link(self.url("/Offer.docx"), name="Prices.XLSX")
        self.assertEqual(self.download()[::2], (0, ""))
        self.assertEqual(os.listdir(self.folder), ["linked-42-01234567.xlsx"])

    def test_a_name_without_a_document_extension_is_refused_before_any_request(self):
        self.port = 1
        for name in ("Download", "Offer.zip", "Offer.pdf.exe", ""):
            self.serve_link(self.url("/Offer.docx"), name=name)
            self.assert_refused(self.download(), "names no document type", NOT_CONTACTED)
        self.assertEqual(self.looked_up, [])


class TargetTest(DownloadCase):
    def test_a_bad_folder_or_a_taken_name_is_refused_before_anything_is_asked(self):
        self.port = 1
        bridge = self.serve_link()
        missing = os.path.join(self.runtime, "missing")
        self.assertIn("does not exist", self.download(words=["42", REF, missing])[2])
        for name, options in (("linked-42-01234567.docx", ()), ("mine.pdf", ("--name", "mine.pdf"))):
            path = os.path.join(self.folder, name)
            os.symlink(missing, path)
            code, out, err = self.download(*options)
            self.assertEqual((code, out), (1, ""))
            self.assertIn("%s already exists" % name, err)
            self.assertTrue(err.endswith("; %s\n" % NOT_CONTACTED))
            os.unlink(path)
        if os.getuid() != 0:
            os.chmod(self.folder, 0o500)
            self.addCleanup(os.chmod, self.folder, 0o700)
            self.assertIn("cannot write in the folder", self.download()[2])
        self.assertEqual((bridge.requests, self.looked_up, os.path.exists(missing)), ([], [], False))

    def test_a_file_that_takes_the_name_during_the_download_is_not_overwritten(self):
        path = os.path.join(self.folder, "linked-42-01234567.pdf")

        def take_name_and_answer(tls, stop):
            with open(path, "wb") as other:
                other.write(b"other")
            tls.sendall(response(PDF))

        self.tls_server(take_name_and_answer)
        self.serve_link()
        code, out, err = self.download()
        self.assertEqual((code, out), (1, ""))
        self.assertIn("already exists", err)
        self.assertTrue(err.endswith("; %s\n" % CONTACTED))
        with open(path, "rb") as kept:
            self.assertEqual(kept.read(), b"other")

    def test_a_failed_write_leaves_no_file(self):
        self.tls_server(response(PDF))
        self.serve_link()
        with mock.patch.object(self.cli.os, "write", side_effect=OSError(28, "No space left on device")):
            self.assert_refused(self.download(), "No space left on device; no partial file is left", CONTACTED)

    def test_bad_usage_exits_two_and_sends_nothing(self):
        bridge = self.serve({"ok": False})
        good = ["42", REF, self.folder]
        for args in ([], good[:2], good + ["more"], good + ["--json"], ["x"] + good[1:], ["42", "", self.folder], ["42", REF.upper(), self.folder], ["42", "https://files.example/x", self.folder],
                     good + ["--name", "a/b"], good + ["--name", ".x"], good + ["--name"], good[:2] + [self.folder + "\nx"]):
            done = self.mail("download", *args)
            self.assertEqual((done.returncode, done.stdout), (2, ""), args)
            self.assertIn("usage:", done.stderr)
        self.assertEqual(self.mail("download", *good, app=()).returncode, 2)
        self.assertEqual(bridge.requests, [])


class BridgeAnswerTest(DownloadCase):
    def test_each_refusal_of_the_bridge_says_what_to_do_and_that_nothing_was_sent(self):
        self.port = 1
        for reply, text in (({"ok": False, "message": "unknown verb"}, "bridge host is too old"), ({"ok": False, "message": "the extension did not answer in time"}, "DesertBird may be too old"),
                            ({"ok": False, "message": "link downloads are off\x1b[2J"}, "link downloads are off [2J"), ({"ok": False}, "did not find the linked document"),
                            ({"ok": True, "name": "a.pdf"}, "not valid"), ({"ok": True, "url": 3, "name": "a.pdf"}, "not valid"), ({"ok": True, "url": "https://files.example/x"}, "not valid")):
            self.serve(reply)
            self.assert_refused(self.download(), text, NOT_CONTACTED)
            os.unlink(os.path.join(self.runtime, "desertbird", "bridge.sock"))
        with mock.patch.object(self.cli, "LOCK_RETRY_S", 0):
            self.assert_refused(self.download(), "the bridge is not running", NOT_CONTACTED, code=3)

    def test_the_real_host_passes_the_answer_on(self):
        self.tls_server(response(PDF))
        host = test_bridge.Host(self.runtime, argv=test_bridge.THUNDERBIRD_ARGV)
        self.addCleanup(host.kill)
        asked = []

        def answer_as_add_on():
            asked.append(host.read_request())
            host.send({"verb": "reply", "request_id": asked[0]["request_id"], "ok": True, "url": self.url(), "name": "Offer.pdf"})

        add_on = threading.Thread(target=answer_as_add_on)
        add_on.start()
        done = self.download()
        add_on.join(10)
        self.assertEqual(done[::2], (0, ""))
        self.assertEqual(asked, [{"verb": "linked_document", "request_id": asked[0]["request_id"], "id": 42, "ref": REF}])


class InterruptTest(DownloadCase):
    # Runs the command as its own process, so the signal reaches it as a Ctrl+C in a terminal does.
    DRIVER = """
import functools, importlib.machinery, importlib.util, socket, ssl, sys
path, cafile, *words = sys.argv[1:]
loader = importlib.machinery.SourceFileLoader("desertfox_cli", path)
cli = importlib.util.module_from_spec(importlib.util.spec_from_loader("desertfox_cli", loader))
loader.exec_module(cli)
cli.app = "thunderbird"
sys.exit(cli.mail_download(words, fetch=functools.partial(cli.fetch_linked_document, resolve=lambda host, port, type: [(socket.AF_INET, type, 6, "", ("127.0.0.1", port))],
    is_public=lambda address: True, context=ssl.create_default_context(cafile=cafile))))
"""

    def test_ctrl_c_during_the_body_leaves_nothing_and_says_the_server_was_contacted(self):
        half_sent = threading.Event()

        def stall(tls, stop):
            tls.sendall(response(PDF, length=1000))
            half_sent.set()
            stop.wait(20)

        self.tls_server(stall)
        self.serve_link()
        running = subprocess.Popen([sys.executable, "-B", "-c", self.DRIVER, CLI_PATH, self.cert, "42", REF, self.folder], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=dict(os.environ, XDG_RUNTIME_DIR=self.runtime))
        try:
            self.assertTrue(half_sent.wait(15))
            running.send_signal(signal.SIGINT)
            out, err = running.communicate(timeout=10)
        finally:
            running.kill()
            running.wait()
        self.assertEqual((running.returncode, out, err), (1, "", "desertfox: interrupted; no partial file is left; %s\n" % CONTACTED))
        self.assertEqual(os.listdir(self.folder), [])


if __name__ == "__main__":
    unittest.main()
