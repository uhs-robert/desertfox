"""Tests of the bridge host's mail writes, `draft`, `compose_set`, `act`, `draft_show` and `send`: the field checks, the
Firefox refusal, the reply cuts, the one pending send and act and their long waits, against a real Thunderbird host and, where a clock must be short, in process."""
import io
import json
import os
import socket
import struct
import tempfile
import threading
import time
import unittest

from host_under_test import load_host
from test_bridge import FIREFOX_ARGV, THUNDERBIRD_ARGV, BridgeTestCase, Client, liveness_s

DRAFT = {"verb": "draft", "to": ["ann@example.org"], "subject": "Lunch", "body": "Hi,\nlunch at noon?"}
ACT = {"verb": "act", "action": "archive", "ids": [4, 5]}
RATE_LIMITED = {"ok": False, "message": "rate limit: too many requests, slow down"}
REVISION = "0123456789abcdef" * 2
DRAFT_SHOW = {"verb": "draft_show", "id": 1840}
SEND = {"verb": "send", "id": 1840, "revision": REVISION}
SHOWN = {
    "id": 1840, "revision": REVISION, "from": "Me <me@example.org>", "to": ["dana@example.org"], "cc": [], "bcc": ["audit@example.org"],
    "reply_to": [], "subject": "Meeting", "attachments": [{"name": "agenda.pdf", "size": 49152}], "body": "See you.",
    "truncated": False, "untrusted": True,
}


def not_sent(message):
    return {"ok": False, "outcome": "not_sent", "message": message}


def unknown(message):
    return {"ok": False, "outcome": "unknown", "message": message}


class WriteTestCase(BridgeTestCase):
    def setUp(self):
        super().setUp()
        self.bird_socket = os.path.join(self.runtime, "desertbird", "bridge.sock")

    def start_bird(self):
        return self.start(argv=THUNDERBIRD_ARGV)

    def ask_bird(self, request):
        return self.ask(request, socket_path=self.bird_socket)

    def answer(self, host, request, reply):
        """Sends one request, answers it as the add-on with `reply`, and returns (what the add-on got, what the client got)."""
        client = Client(self.bird_socket, request)
        sent = host.read_request(what=request["verb"])
        host.send(dict(reply, verb="reply", request_id=sent["request_id"]))
        return sent, client.result()

    def assert_nothing_sent(self, host):
        with self.assertRaises(AssertionError):
            host.read_request(timeout=0.3)


class DraftTest(WriteTestCase):
    def test_a_draft_goes_to_the_add_on_with_only_its_fields_and_the_reply_keeps_no_other_field(self):
        host = self.start_bird()
        request = dict(DRAFT, cc=["bob@example.org"], to=["Ann <ann@example.org>", "cy@example.org"], extra="x", account="a2")
        request["from"] = "me@example.org"
        sent, result = self.answer(host, request, {"ok": True, "draft_id": 99, "message": "saved", "body": "leak"})
        fields = {name: request[name] for name in ("to", "cc", "from", "subject", "body")}
        self.assertEqual(sent, dict(fields, verb="draft", request_id=sent["request_id"]))
        self.assertEqual(result, {"ok": True, "message": "saved"})

    def test_the_saved_draft_id_and_revision_pass_together_and_only_in_their_shape(self):
        host = self.start_bird()
        _, result = self.answer(host, DRAFT, {"ok": True, "id": 1840, "revision": REVISION, "message_id": "leak"})
        self.assertEqual(result, {"ok": True, "id": 1840, "revision": REVISION})
        for reply in ({"id": 1840}, {"revision": REVISION}, {"id": True, "revision": REVISION}, {"id": "1840", "revision": REVISION}, {"id": 1840, "revision": "A" * 32}):
            with self.subTest(reply=reply):
                self.assertEqual(self.answer(host, DRAFT, dict(reply, ok=True))[1], {"ok": True})
        self.assertEqual(self.answer(host, DRAFT, {"ok": False, "id": 1, "revision": REVISION, "message": "no"})[1], {"ok": False, "message": "no"})

    def test_a_markdown_format_is_forwarded_and_without_it_the_frame_has_no_format(self):
        host = self.start_bird()
        sent, _ = self.answer(host, dict(DRAFT, format="markdown"), {"ok": True})
        self.assertEqual(sent["format"], "markdown")
        sent, _ = self.answer(host, dict(DRAFT), {"ok": True})
        self.assertNotIn("format", sent)

    def test_a_reply_draft_may_leave_out_to_and_a_refusal_keeps_its_message(self):
        host = self.start_bird()
        sent, result = self.answer(host, dict(DRAFT, to=[], reply_to_id=7), {"ok": False, "message": "no such identity"})
        self.assertEqual((sent["to"], sent["reply_to_id"]), ([], 7))
        self.assertNotIn("cc", sent)
        self.assertEqual(result, {"ok": False, "message": "no such identity"})

    def test_a_draft_of_the_wrong_shape_is_refused_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        for change in (
            {"to": []}, {"to": "ann@example.org"}, {"to": ["a@b"] * 11}, {"to": [3]}, {"to": [""]}, {"to": ["a" * 321]},
            {"to": ["ann@example.org\r\nBcc: eve@example.org"]}, {"to": ["a\x00@b"]}, {"to": ["a\x85@b"]},
            {"cc": ["a@b"] * 11}, {"cc": "a@b"}, {"cc": ["a\n@b"]},
            {"from": 5}, {"from": ""}, {"from": "me@example.org\n"},
            {"subject": None}, {"subject": "s" * 999}, {"subject": "Hi\nBcc: eve@example.org"}, {"subject": "\ud800"},
            {"body": None}, {"body": 5}, {"body": "b" * (64 * 1024 + 1)}, {"body": "\ud800"},
            {"body": "colour \x1b[31mred"}, {"body": "a\x00b"}, {"body": "form\x0cfeed"}, {"body": "del\x7f"},
            {"format": "html"}, {"format": ["markdown"]}, {"format": "Markdown"},
            {"reply_to_id": "7"}, {"reply_to_id": True}, {"reply_to_id": 1.5},
        ):
            with self.subTest(change=change):
                request = dict(DRAFT, **change)
                for name in [name for name, value in change.items() if value is None]:
                    del request[name]
                reply = self.ask_bird(request)
                self.assertIs(reply["ok"], False)
                self.assertNotEqual(reply["message"], "request too large")
        self.assert_nothing_sent(host)

    def test_a_null_format_is_refused_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        reply = self.ask_bird(dict(DRAFT, format=None))
        self.assertIs(reply["ok"], False)
        self.assert_nothing_sent(host)

    def test_the_caps_themselves_pass(self):
        host = self.start_bird()
        request = dict(DRAFT, to=["a" * 320] * 10, cc=["c@d"] * 10, subject="s" * 998, body="b" * (64 * 1024))
        sent, result = self.answer(host, request, {"ok": True})
        self.assertEqual((sent["body"], result), (request["body"], {"ok": True}))

    def test_a_64_kib_body_of_the_longest_allowed_escapes_fits_the_request_cap(self):
        host = self.start_bird()
        for body in ("\n" * (64 * 1024), '"\\\t\r' * (16 * 1024)):
            request = dict(DRAFT, body=body)
            self.assertGreater(len(json.dumps(request)), 128 * 1024)
            sent, result = self.answer(host, request, {"ok": True})
            self.assertEqual((sent["body"], result), (body, {"ok": True}))

    def test_a_64_kib_body_fits_the_request_cap_even_as_json_escapes(self):
        host = self.start_bird()
        # Three UTF-8 bytes each, six bytes each as a JSON escape: about 128 KiB on the wire, under the 192 KiB cap.
        body = "€" * (64 * 1024 // 3)
        client_request = dict(DRAFT, body=body)
        self.assertGreater(len(json.dumps(client_request)), 128 * 1024)
        sent, result = self.answer(host, client_request, {"ok": True})
        self.assertEqual((sent["body"], result), (body, {"ok": True}))


COMPOSE_SET = {"verb": "compose_set", "revision": "0123456789abcdef" * 2, "body": "New text\n"}
COMPOSE_SET_OK = {"ok": True, "revision": "fedcba9876543210" * 2, "previous_own_text": "Old text  \n"}


class ComposeSetTest(WriteTestCase):
    def test_the_frame_holds_only_the_given_fields_and_the_reply_keeps_the_revision_and_the_previous_text(self):
        host = self.start_bird()
        sent, result = self.answer(host, COMPOSE_SET, dict(COMPOSE_SET_OK, extra="leak", message=5))
        self.assertEqual(sent, dict(COMPOSE_SET, request_id=sent["request_id"]))
        self.assertEqual(result, {"ok": True, "revision": COMPOSE_SET_OK["revision"], "previous_own_text": COMPOSE_SET_OK["previous_own_text"]})
        full = dict(COMPOSE_SET, to=["a@b"], cc=[], subject="s", format="markdown")
        sent, _ = self.answer(host, full, COMPOSE_SET_OK)
        self.assertEqual(sent, dict(full, request_id=sent["request_id"]))

    def test_an_empty_body_and_empty_lists_pass(self):
        host = self.start_bird()
        sent, _ = self.answer(host, dict(COMPOSE_SET, body="", to=[], cc=[], subject=""), COMPOSE_SET_OK)
        self.assertEqual((sent["body"], sent["to"], sent["cc"], sent["subject"]), ("", [], [], ""))

    def test_a_refusal_keeps_its_message_and_a_malformed_success_loses_its_bad_fields(self):
        host = self.start_bird()
        _, result = self.answer(host, COMPOSE_SET, {"ok": False, "message": "the draft changed since it was read", "revision": "x", "previous_own_text": "leak"})
        self.assertEqual(result, {"ok": False, "message": "the draft changed since it was read"})
        _, result = self.answer(host, COMPOSE_SET, {"ok": True, "revision": "nope", "previous_own_text": 5})
        self.assertEqual(result, {"ok": True})

    def test_a_request_of_the_wrong_shape_is_refused_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        for change in (
            {"revision": None}, {"revision": 5}, {"revision": "abc"}, {"revision": "0123456789ABCDEF" * 2}, {"revision": "0" * 33},
            {"body": None}, {"body": 5}, {"body": "b" * (64 * 1024 + 1)}, {"body": "\ud800"}, {"body": "a\x00b"}, {"body": "esc\x1b"},
            {"to": "a@b"}, {"to": ["a@b"] * 11}, {"to": [""]}, {"to": [3]}, {"to": ["a\nb@c"]}, {"to": None},
            {"cc": ["a@b"] * 11}, {"cc": "a@b"}, {"cc": None},
            {"subject": "s" * 999}, {"subject": "Hi\nBcc: x@y"}, {"subject": 5}, {"subject": None},
            {"format": "html"}, {"format": "Markdown"}, {"format": None}, {"format": ["markdown"]},
            {"from": "me@example.org"}, {"reply_to_id": 7}, {"account": "a1"}, {"extra": "x"},
        ):
            with self.subTest(change=change):
                request = dict(COMPOSE_SET, **change)
                if "body" in change and change["body"] is None or "revision" in change and change["revision"] is None:
                    request.pop("body" if "body" in change else "revision")
                reply = self.ask_bird(request)
                self.assertIs(reply["ok"], False)
                self.assertNotEqual(reply["message"], "request too large")
        self.assert_nothing_sent(host)

    def test_the_caps_themselves_pass_and_a_64_kib_body_of_escapes_fits_the_request_cap(self):
        host = self.start_bird()
        request = dict(COMPOSE_SET, to=["a" * 320] * 10, cc=["c@d"] * 10, subject="s" * 998, body="b" * (64 * 1024))
        sent, result = self.answer(host, request, COMPOSE_SET_OK)
        self.assertEqual((sent["body"], result["ok"]), (request["body"], True))
        for body in ("\n" * (64 * 1024), "\"\\\t\r" * (16 * 1024), "\u20ac" * (64 * 1024 // 3)):
            sent, result = self.answer(host, dict(COMPOSE_SET, body=body), COMPOSE_SET_OK)
            self.assertEqual((sent["body"], result["ok"]), (body, True))

    def test_the_firefox_socket_refuses_it(self):
        host = self.start(argv=FIREFOX_ARGV)
        self.assertEqual(self.ask(COMPOSE_SET), {"ok": False, "message": "mail writes need --app thunderbird"})
        self.assert_nothing_sent(host)

    def test_it_shares_the_host_rate_limit_with_the_other_writes(self):
        host = self.start_bird()
        for _ in range(5):
            self.answer(host, COMPOSE_SET, COMPOSE_SET_OK)
            self.answer(host, DRAFT, {"ok": True})
        self.assertEqual(self.ask_bird(COMPOSE_SET), RATE_LIMITED)
        self.assertEqual(self.ask_bird(DRAFT), RATE_LIMITED)
        self.assert_nothing_sent(host)


class ActTest(WriteTestCase):
    def test_each_action_goes_to_the_add_on_with_only_its_fields_and_the_reply_is_cut_to_the_count(self):
        host = self.start_bird()
        for request, fields in (
            (dict(ACT, folder_name="x"), {"action": "archive", "ids": [4, 5]}),
            ({"verb": "act", "action": "trash", "ids": [4]}, {"action": "trash", "ids": [4]}),
            ({"verb": "act", "action": "move", "ids": list(range(50)), "folder": "f" * 1024}, {"action": "move", "ids": list(range(50)), "folder": "f" * 1024}),
        ):
            with self.subTest(action=request["action"]):
                sent, result = self.answer(host, request, {"ok": True, "count": len(fields["ids"]), "subjects": ["leak"]})
                self.assertEqual(sent, dict(fields, verb="act", request_id=sent["request_id"]))
                self.assertEqual(result, {"ok": True, "count": len(fields["ids"])})
        for refusal in ("denied", "timed out", "moved 1 of 2"):
            self.assertEqual(self.answer(host, ACT, {"ok": False, "message": refusal, "count": 1})[1], {"ok": False, "message": refusal})

    def test_an_act_of_the_wrong_shape_is_refused_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        for request in (
            {"verb": "act", "ids": [1]}, {"verb": "act", "action": "delete", "ids": [1]}, {"verb": "act", "action": "send", "ids": [1]},
            {"verb": "act", "action": "archive"}, {"verb": "act", "action": "archive", "ids": []}, {"verb": "act", "action": "archive", "ids": list(range(51))},
            {"verb": "act", "action": "archive", "ids": [1, 1]}, {"verb": "act", "action": "archive", "ids": ["1"]}, {"verb": "act", "action": "archive", "ids": [True]},
            {"verb": "act", "action": "archive", "ids": 1}, {"verb": "act", "action": "archive", "ids": [1], "folder": "f1"},
            {"verb": "act", "action": "trash", "ids": [1], "folder": "f1"}, {"verb": "act", "action": "move", "ids": [1]},
            {"verb": "act", "action": "move", "ids": [1], "folder": ""}, {"verb": "act", "action": "move", "ids": [1], "folder": "f" * 1025},
            {"verb": "act", "action": "move", "ids": [1], "folder": 3},
        ):
            with self.subTest(request=request):
                reply = self.ask_bird(request)
                self.assertIs(reply["ok"], False)
                self.assertNotEqual(reply["message"], "busy")
        self.assert_nothing_sent(host)

    def test_a_second_act_while_one_waits_is_busy_and_never_reaches_the_add_on_and_the_slot_frees_after_the_reply(self):
        host = self.start_bird()
        first = Client(self.bird_socket, ACT)
        asked = host.read_request(what="the first act")
        self.assertEqual(self.ask_bird(dict(ACT, action="trash")), {"ok": False, "message": "busy"})
        self.assert_nothing_sent(host)
        host.send({"verb": "reply", "request_id": asked["request_id"], "ok": True, "count": 2})
        self.assertEqual(first.result(), {"ok": True, "count": 2})
        self.assertEqual(self.answer(host, ACT, {"ok": False, "message": "denied"})[1], {"ok": False, "message": "denied"})

    def test_the_other_verbs_keep_working_while_an_act_waits(self):
        host = self.start_bird()
        waiting = Client(self.bird_socket, ACT)
        asked = host.read_request(what="the act")
        self.assertEqual(self.ask_bird({"verb": "ping"}), {"ok": True})
        for request, reply in (
            ({"verb": "run", "command": "msg.next"}, {"ok": True}),
            ({"verb": "list"}, {"ok": True, "commands": []}),
            ({"verb": "folders"}, {"ok": True, "folders": []}),
            (DRAFT, {"ok": True}),
        ):
            with self.subTest(verb=request["verb"]):
                self.assertEqual(self.answer(host, request, reply)[1], reply)
        host.send({"verb": "reply", "request_id": asked["request_id"], "ok": True, "count": 2})
        self.assertEqual(waiting.result(), {"ok": True, "count": 2})

    def test_a_client_that_leaves_frees_the_slot_for_the_next_act(self):
        host = self.start_bird()
        leaver = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        leaver.connect(self.bird_socket)
        leaver.sendall(json.dumps(ACT).encode() + b"\n")
        gone = host.read_request(what="the act that is left")
        leaver.close()
        deadline = time.monotonic() + liveness_s()
        while True:
            # A pause between tries keeps the busy answers under the rate limit.
            time.sleep(0.6)
            probe = Client(self.bird_socket, ACT)
            try:
                asked = host.read_request(timeout=0.5, what="an act after the client left")
            except AssertionError:
                self.assertEqual(probe.result(), {"ok": False, "message": "busy"})
                self.assertLess(time.monotonic(), deadline, "the slot never freed")
                continue
            self.assertNotEqual(asked["request_id"], gone["request_id"])
            host.send({"verb": "reply", "request_id": asked["request_id"], "ok": True, "count": 2})
            self.assertEqual(probe.result(), {"ok": True, "count": 2})
            return

    def test_the_firefox_socket_refuses_draft_and_act(self):
        host = self.start(argv=FIREFOX_ARGV)
        for request in (DRAFT, ACT, dict(ACT, action="move", folder="f1")):
            self.assertEqual(self.ask(request), {"ok": False, "message": "mail writes need --app thunderbird"})
        self.assert_nothing_sent(host)

    def test_writes_share_the_host_rate_limit(self):
        host = self.start_bird()
        for _ in range(5):
            self.answer(host, DRAFT, {"ok": True})
            self.answer(host, ACT, {"ok": True, "count": 2})
        self.assertEqual(self.ask_bird(DRAFT), RATE_LIMITED)
        self.assertEqual(self.ask_bird(ACT), RATE_LIMITED)
        self.assertEqual(self.ask_bird({"verb": "folders"}), RATE_LIMITED)
        self.assert_nothing_sent(host)


class DraftShowTest(WriteTestCase):
    def test_the_frame_holds_the_id_and_the_reply_keeps_only_the_contract_fields(self):
        host = self.start_bird()
        draft = dict(SHOWN, blocker="it is encrypted", message_id="<leak@x>", attachments=[dict(SHOWN["attachments"][0], path="/leak")])
        sent, result = self.answer(host, DRAFT_SHOW, {"ok": True, "draft": draft, "raw": "leak", "message": "leak"})
        self.assertEqual(sent, dict(DRAFT_SHOW, request_id=sent["request_id"]))
        self.assertEqual(result, {"ok": True, "draft": dict(SHOWN, blocker="it is encrypted")})

    def test_a_draft_with_a_missing_or_mistyped_field_is_refused_whole(self):
        host = self.start_bird()
        broken = [None, "draft"]
        broken += [{name: value for name, value in SHOWN.items() if name != missing} for missing in SHOWN]
        broken += [dict(SHOWN, **change) for change in (
            {"id": "1840"}, {"revision": "abc"}, {"from": None}, {"to": "dana@example.org"}, {"cc": [1]}, {"bcc": [None]},
            {"attachments": [{"name": "a"}]}, {"attachments": [{"name": "a", "size": -1}]}, {"attachments": [{"name": "a", "size": 1}, "b"]}, {"truncated": 0}, {"untrusted": False}, {"blocker": 1},
        )]
        refusal = {"ok": False, "message": "the extension sent a draft that is not valid"}
        for index, draft in enumerate(broken):
            with self.subTest(draft=draft):
                # A pause keeps the run under the rate limit.
                if index % 8 == 7:
                    time.sleep(1.1)
                self.assertEqual(self.answer(host, DRAFT_SHOW, {"ok": True, "draft": draft})[1], refusal)

    def test_a_refusal_keeps_its_message_and_no_draft(self):
        host = self.start_bird()
        _, result = self.answer(host, DRAFT_SHOW, {"ok": False, "message": "sending is off", "draft": SHOWN})
        self.assertEqual(result, {"ok": False, "message": "sending is off"})

    def test_a_request_of_the_wrong_shape_is_refused_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        for request in ({"verb": "draft_show"}, dict(DRAFT_SHOW, id="1840"), dict(DRAFT_SHOW, id=True), dict(DRAFT_SHOW, id=1.5), dict(DRAFT_SHOW, extra=1)):
            with self.subTest(request=request):
                self.assertIs(self.ask_bird(request)["ok"], False)
        self.assert_nothing_sent(host)


class SendTest(WriteTestCase):
    def test_the_frame_holds_the_id_and_revision_and_each_outcome_passes_with_only_its_fields(self):
        host = self.start_bird()
        for reply, expected in (
            ({"ok": True, "outcome": "sent", "message": "leak", "message_id": "leak"}, {"ok": True, "outcome": "sent"}),
            ({"ok": True, "outcome": "sent_no_copy"}, {"ok": True, "outcome": "sent_no_copy"}),
            ({"ok": False, "outcome": "not_sent", "message": "denied", "extra": "leak"}, not_sent("denied")),
            ({"ok": False, "outcome": "unknown", "message": "asking for a password"}, unknown("asking for a password")),
        ):
            with self.subTest(reply=reply):
                sent, result = self.answer(host, SEND, reply)
                self.assertEqual(sent, dict(SEND, request_id=sent["request_id"]))
                self.assertEqual(result, expected)

    def test_a_reply_that_is_not_clearly_sent_or_not_sent_is_unknown(self):
        host = self.start_bird()
        invalid = "the extension sent a reply that is not valid"
        for reply in ({"ok": True}, {"ok": False}, {"ok": True, "outcome": "not_sent"}, {"ok": False, "outcome": "sent"},
                      {"ok": "yes", "outcome": "sent"}, {"ok": 0, "outcome": "not_sent"}, {"ok": True, "outcome": ["sent"]}):
            with self.subTest(reply=reply):
                self.assertEqual(self.answer(host, SEND, reply)[1], unknown(invalid))
        self.assertEqual(self.answer(host, SEND, {"ok": False, "message": "boom"})[1], unknown("boom"))

    def test_a_request_of_the_wrong_shape_is_not_sent_and_never_reaches_the_add_on(self):
        host = self.start_bird()
        for request in ({"verb": "send", "id": 1}, {"verb": "send", "revision": REVISION}, dict(SEND, id="1"), dict(SEND, id=True),
                        dict(SEND, revision="A" * 32), dict(SEND, revision=REVISION + "0"), dict(SEND, revision=None), dict(SEND, to=["a@b"])):
            with self.subTest(request=request):
                reply = self.ask_bird(request)
                self.assertEqual((reply["ok"], reply["outcome"]), (False, "not_sent"))
        self.assert_nothing_sent(host)

    def test_a_second_send_is_busy_while_one_waits_and_an_act_does_not_hold_its_slot(self):
        host = self.start_bird()
        act = Client(self.bird_socket, ACT)
        asked_act = host.read_request(what="the act")
        first = Client(self.bird_socket, SEND)
        asked = host.read_request(what="the first send")
        self.assertEqual(self.ask_bird(dict(SEND, id=2)), not_sent("busy"))
        self.assert_nothing_sent(host)
        host.send({"verb": "reply", "request_id": asked["request_id"], "ok": True, "outcome": "sent"})
        self.assertEqual(first.result(), {"ok": True, "outcome": "sent"})
        self.assertEqual(self.answer(host, SEND, {"ok": True, "outcome": "sent"})[1], {"ok": True, "outcome": "sent"})
        host.send({"verb": "reply", "request_id": asked_act["request_id"], "ok": True, "count": 2})
        self.assertEqual(act.result(), {"ok": True, "count": 2})

    def test_the_firefox_socket_refuses_both_verbs(self):
        host = self.start(argv=FIREFOX_ARGV)
        self.assertEqual(self.ask(DRAFT_SHOW), {"ok": False, "message": "mail writes need --app thunderbird"})
        self.assertEqual(self.ask(SEND), not_sent("mail writes need --app thunderbird"))
        self.assert_nothing_sent(host)

    def test_both_share_the_host_rate_limit(self):
        host = self.start_bird()
        for _ in range(5):
            self.answer(host, DRAFT_SHOW, {"ok": True, "draft": SHOWN})
            self.answer(host, SEND, {"ok": True, "outcome": "sent"})
        self.assertEqual(self.ask_bird(DRAFT_SHOW), RATE_LIMITED)
        self.assertEqual(self.ask_bird(SEND), not_sent(RATE_LIMITED["message"]))
        self.assert_nothing_sent(host)


class FrameSink(io.RawIOBase):
    """The link's stdout in process: keeps each frame the host sends to the extension."""

    def __init__(self):
        self.data = b""
        self.arrived = threading.Condition()

    def writable(self):
        return True

    def write(self, data):
        with self.arrived:
            self.data += bytes(data)
            self.arrived.notify_all()
        return len(data)

    def frames(self):
        frames, data = [], self.data
        while len(data) >= 4:
            (length,) = struct.unpack("=I", data[:4])
            frames.append(json.loads(data[4:4 + length]))
            data = data[4 + length:]
        return frames

    def wait_for(self, count):
        """The first `count` frames after ready, once that many have arrived."""
        with self.arrived:
            if not self.arrived.wait_for(lambda: len(self.frames()) > count, liveness_s()):
                raise AssertionError("the host sent %d frames, not %d" % (len(self.frames()) - 1, count))
        return self.frames()[1:count + 1]


class ActLifecycleTest(unittest.TestCase):
    """The act slot and its wait, with short clocks, in process."""

    def setUp(self):
        self.module = load_host("desertfox-bridge")
        self.sink = FrameSink()
        self.link = self.module.ExtensionLink(self.sink, serves_tabs=False)
        self.link.say_ready()
        self.state = self.module.BridgeState("/nonexistent/state.json", os.getpid(), "1", "thunderbird")
        self.limiter = self.module.RateLimiter(100, 1.0)

    def act(self, results, client_left=None):
        thread = threading.Thread(target=lambda: results.append(self.module.answer(dict(ACT), self.state, self.link, self.limiter, client_left)), daemon=True)
        thread.start()
        return thread

    def test_the_timeout_frees_the_slot_and_a_late_reply_is_dropped(self):
        self.module.ACT_TIMEOUT_S = 0.3
        results = []
        self.act(results).join(liveness_s())
        self.assertEqual(results, [{"ok": False, "message": "the extension did not answer in time"}])
        self.assertFalse(self.link.act_slot.locked())
        self.assertEqual(self.link.pending, {})
        late = self.sink.wait_for(1)[0]
        self.link.answered({"verb": "reply", "request_id": late["request_id"], "ok": True, "count": 2})
        self.module.ACT_TIMEOUT_S = 5
        thread = self.act(results)
        again = self.sink.wait_for(2)[1]
        self.assertEqual((again["verb"], again["action"]), ("act", "archive"))
        self.link.answered({"verb": "reply", "request_id": again["request_id"], "ok": True, "count": 2})
        thread.join(liveness_s())
        self.assertEqual(results[1], {"ok": True, "count": 2})

    def test_a_draft_that_times_out_frees_its_pending_entry(self):
        self.module.DRAFT_TIMEOUT_S = 0.3
        reply = self.module.answer(dict(DRAFT), self.state, self.link, self.limiter)
        self.assertEqual(reply, {"ok": False, "message": "the extension did not answer in time"})
        self.assertEqual(self.link.pending, {})

    def test_a_closed_port_fails_the_waiting_act_and_frees_the_slot(self):
        results = []
        thread = self.act(results)
        self.sink.wait_for(1)
        self.link.close()
        thread.join(liveness_s())
        self.assertEqual(results, [{"ok": False, "message": "the extension disconnected"}])
        self.assertFalse(self.link.act_slot.locked())

    def test_a_client_that_left_ends_the_wait_within_a_peer_check(self):
        self.module.PEER_CHECK_S = 0.05
        left = threading.Event()
        results = []
        thread = self.act(results, left.is_set)
        self.sink.wait_for(1)
        left.set()
        thread.join(liveness_s())
        self.assertEqual(results, [{"ok": False, "message": "the client left"}])
        self.assertFalse(self.link.act_slot.locked())
        self.assertEqual(self.link.pending, {})

    def test_an_act_keeps_its_reply_while_the_other_requests_fill_the_pending_cap(self):
        results = []
        thread = self.act(results)
        act = self.sink.wait_for(1)[0]
        others = []
        for _ in range(self.module.MAX_PENDING - 1):
            others.append(threading.Thread(target=lambda: self.link.ask("list", {}, liveness_s()), daemon=True))
            others[-1].start()
        self.sink.wait_for(self.module.MAX_PENDING)
        self.assertEqual(self.link.ask("list", {}, 1), {"ok": False, "message": "too many requests are waiting"})
        self.link.answered({"verb": "reply", "request_id": act["request_id"], "ok": True, "count": 2})
        thread.join(liveness_s())
        self.assertEqual(results, [{"ok": True, "count": 2}])
        self.link.close()


class SendLifecycleTest(unittest.TestCase):
    """The send slot and its wait, with short clocks, in process."""

    def setUp(self):
        self.module = load_host("desertfox-bridge")
        self.sink = FrameSink()
        self.link = self.module.ExtensionLink(self.sink, serves_tabs=False)
        self.link.say_ready()
        self.state = self.module.BridgeState("/nonexistent/state.json", os.getpid(), "1", "thunderbird")
        self.limiter = self.module.RateLimiter(100, 1.0)

    def answer(self, client_left=None):
        return self.module.answer(dict(SEND), self.state, self.link, self.limiter, client_left)

    def send_in_thread(self):
        results = []
        thread = threading.Thread(target=lambda: results.append(self.answer()), daemon=True)
        thread.start()
        self.sink.wait_for(1)
        return thread, results

    def assert_slot_free(self):
        self.assertFalse(self.link.send_slot.locked())
        self.assertEqual(self.link.pending, {})

    def test_a_timeout_is_unknown_and_frees_the_slot(self):
        self.module.SEND_TIMEOUT_S = 0.3
        self.assertEqual(self.answer(), unknown("the extension did not answer in time"))
        self.assert_slot_free()

    def test_a_port_that_closes_after_the_request_left_is_unknown(self):
        thread, results = self.send_in_thread()
        self.link.close()
        thread.join(liveness_s())
        self.assertEqual(results, [unknown("the extension disconnected")])
        self.assert_slot_free()

    def test_a_client_that_left_ends_the_wait(self):
        self.module.PEER_CHECK_S = 0.05
        self.assertEqual(self.answer(lambda: True), unknown("the client left"))
        self.assert_slot_free()

    def test_a_request_that_never_went_out_is_not_sent(self):
        self.link.close()
        self.assertEqual(self.answer(), not_sent("the extension is not connected"))
        self.assertEqual(self.sink.frames()[1:], [])
        self.assert_slot_free()

    def test_a_draft_show_waits_as_long_as_an_attachment(self):
        self.module.REQUEST_TIMEOUT_S, self.module.ATTACHMENT_TIMEOUT_S = 0.05, 5
        results = []
        thread = threading.Thread(target=lambda: results.append(self.module.answer(dict(DRAFT_SHOW), self.state, self.link, self.limiter)), daemon=True)
        thread.start()
        asked = self.sink.wait_for(1)[0]
        time.sleep(0.3)
        self.link.answered({"verb": "reply", "request_id": asked["request_id"], "ok": True, "draft": SHOWN})
        thread.join(liveness_s())
        self.assertEqual(results, [{"ok": True, "draft": SHOWN}])

    def test_the_wait_outlasts_the_prompt_the_window_and_the_send(self):
        self.assertGreater(self.module.SEND_TIMEOUT_S, 30 + 10 + 60)


class ActConnectionTest(unittest.TestCase):
    """An act over a real socket in process, so the idle timeout can be short."""

    def setUp(self):
        self.module = load_host("desertfox-bridge")
        self.module.IDLE_TIMEOUT_S = 0.2
        self.module.PEER_CHECK_S = 0.05
        temp = self.make_temp_dir()
        self.socket_path = os.path.join(temp, "bridge.sock")
        self.listener = self.module.bind_socket(self.socket_path)
        self.addCleanup(self.listener.close)
        self.sink = FrameSink()
        self.link = self.module.ExtensionLink(self.sink, serves_tabs=False)
        self.link.say_ready()
        state = self.module.BridgeState(os.path.join(temp, "state.json"), os.getpid(), "1", "thunderbird")
        threading.Thread(target=self.module.accept_loop, args=(self.listener, state, self.link, self.module.EventHub()), daemon=True).start()

    def make_temp_dir(self):
        temp = tempfile.TemporaryDirectory(prefix="dfw")
        self.addCleanup(temp.cleanup)
        return temp.name

    def test_an_act_wait_longer_than_the_idle_timeout_keeps_the_connection_and_gets_its_answer(self):
        client = Client(self.socket_path, ACT)
        act = self.sink.wait_for(1)[0]
        time.sleep(10 * self.module.IDLE_TIMEOUT_S)
        self.link.answered({"verb": "reply", "request_id": act["request_id"], "ok": True, "count": 2})
        self.assertEqual(client.result(), {"ok": True, "count": 2})

    def test_a_client_that_closes_its_connection_frees_the_slot(self):
        leaver = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        leaver.connect(self.socket_path)
        leaver.sendall(json.dumps(ACT).encode() + b"\n")
        self.sink.wait_for(1)
        self.assertTrue(self.link.act_slot.locked())
        leaver.close()
        deadline = time.monotonic() + liveness_s()
        while self.link.act_slot.locked() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertFalse(self.link.act_slot.locked())
        self.assertEqual(self.link.pending, {})

    def test_a_client_that_only_closes_its_write_side_still_gets_its_answer(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(liveness_s())
            client.connect(self.socket_path)
            client.sendall(json.dumps(ACT).encode() + b"\n")
            client.shutdown(socket.SHUT_WR)
            act = self.sink.wait_for(1)[0]
            time.sleep(10 * self.module.PEER_CHECK_S)
            self.assertTrue(self.link.act_slot.locked())
            self.link.answered({"verb": "reply", "request_id": act["request_id"], "ok": True, "count": 2})
            self.assertEqual(json.loads(client.recv(4096)), {"ok": True, "count": 2})

    def test_a_request_sent_behind_an_act_is_answered_after_it(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(liveness_s())
            client.connect(self.socket_path)
            client.sendall(json.dumps(ACT).encode() + b"\n")
            act = self.sink.wait_for(1)[0]
            # Sent once the act waits, so the ping sits in the socket while the host checks whether the client left.
            client.sendall(b'{"verb":"ping"}\n')
            time.sleep(10 * self.module.PEER_CHECK_S)
            self.link.answered({"verb": "reply", "request_id": act["request_id"], "ok": True, "count": 2})
            data = b""
            while data.count(b"\n") < 2:
                chunk = client.recv(4096)
                if not chunk:
                    break
                data += chunk
        self.assertEqual([json.loads(line) for line in data.splitlines()], [{"ok": True, "count": 2}, {"ok": True}])

    def test_a_partial_request_near_the_raised_cap_still_meets_the_idle_timeout(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(liveness_s())
            client.connect(self.socket_path)
            client.sendall(b"x" * (190 * 1024))
            started = time.monotonic()
            self.assertEqual(client.recv(10), b"")
            self.assertLess(time.monotonic() - started, liveness_s())


if __name__ == "__main__":
    unittest.main()
