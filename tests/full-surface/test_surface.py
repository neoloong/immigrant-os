"""Offline checks. No production requests or secrets."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import run_surface as s


class SurfaceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for p in (
            patch.object(s, "OUT", Path(tmp.name)),
            patch.object(s, "results", {}),
        ):
            p.start()
            self.addCleanup(p.stop)

    def test_resume_and_redaction(self):
        k = s.register("web", "fixture")

        def fail():
            raise RuntimeError("private response")

        s.attempt(k, fail)
        s.attempt(k, lambda: self.fail("replayed"))
        raw = (s.OUT / "results.json").read_text()
        self.assertNotIn("private response", raw)
        self.assertIn("repro", json.loads(raw)[k])
        self.assertEqual(json.loads(raw)[k]["status"], "FAIL")
        self.assertIn("1/1", (s.OUT / "RESULTS.md").read_text())

    def test_cap_propagates(self):
        def cap():
            raise s.Cap()

        key = s.register("api", "fixture")
        with self.assertRaises(s.Cap):
            s.attempt(key, cap)
        self.assertTrue(s.pending(key))

    def test_private_fixture(self):
        f = s.OUT / "fixture"
        f.write_text("placeholder")
        f.chmod(0o644)
        with self.assertRaises(s.Pending):
            s.secret(f)

    def test_uploads(self):
        for kind, header in (
            ("jpg", b"\xff\xd8\xff"),
            ("png", b"\x89PNG"),
            ("pdf", b"%PDF-"),
        ):
            self.assertTrue(s.sample(kind)["buffer"].startswith(header))
        self.assertEqual(len(s.sample("limit")["buffer"]), 10485760)
        self.assertFalse(s.sample("fake")["buffer"].startswith(b"\xff\xd8\xff"))

    def test_reject_other_recipient(self):
        with self.assertRaises(AssertionError):
            s.mail(None, "other@example.invalid", 0, "login")
        with self.assertRaises(AssertionError):
            s.login(None, None, s.A)

    def test_case_cleanup_after_error(self):
        rows = []

        def invoke(token, tool, **args):
            if tool == "get_profile":
                return {"profile": {"id": "p"}}
            if tool == "list_cases":
                return {"cases": list(rows)}
            if tool == "add_case":
                rows.append(args)
                return {"case": args}
            if tool == "update_case_status":
                raise RuntimeError()
            if tool == "delete_case":
                self.assertEqual(args["receiptNumber"], rows.pop()["receiptNumber"])
                return {"removed": True}
            self.fail(tool)

        with (
            patch.object(s, "verify_c", return_value="stub"),
            patch.object(s, "call", side_effect=invoke),
        ):
            with self.assertRaises(RuntimeError):
                s.mcp_write("update_case_status")
        self.assertFalse(rows)

    def test_profile_restore(self):
        state = {"id": "p", "passportExpirationDate": None}
        changes = []

        def invoke(token, tool, **args):
            if tool == "get_profile":
                return {"profile": state.copy()}
            if tool == "get_action_plan":
                return {"actions": []}
            if tool == "update_profile_dates":
                state["passportExpirationDate"] = args["passportExpirationDate"]
                changes.append(state["passportExpirationDate"])
                return {}
            self.fail(tool)

        with (
            patch.object(s, "verify_c", return_value="stub"),
            patch.object(s, "call", side_effect=invoke),
        ):
            s.mcp_write("update_profile_dates")
        self.assertEqual(len(changes), 2)
        self.assertIsNone(changes[-1])


if __name__ == "__main__":
    unittest.main()
