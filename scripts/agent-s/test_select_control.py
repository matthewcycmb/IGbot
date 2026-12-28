"""Offline protocol tests. Run with python3 -I -S -B scripts/agent-s/test_select_control.py."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

SELECT = Path(__file__).resolve().with_name("select_control.py")
CMD = [sys.executable, "-I", "-S", "-B", str(SELECT)]


def record(**kwargs):
    return json.dumps(kwargs).encode() + b"\n"


class SelectorTests(unittest.TestCase):
    def run_worker(self, data):
        out = subprocess.run(CMD, input=data, capture_output=True, timeout=5, env={})
        self.assertEqual(out.returncode, 0)
        self.assertEqual(out.stderr, b"")
        return [json.loads(line) for line in out.stdout.splitlines()]

    def response(self, expression, count=3):
        records = self.run_worker(record(goal="Pick Search", count=count) + record(response=expression))
        self.assertEqual(len(records), 2)
        self.assertEqual(list(records[0]), ["prompt"])
        return records[1]

    def test_one_turn_flush_and_valid_choice(self):
        with subprocess.Popen(
            CMD, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={}
        ) as proc:
            proc.stdin.write(record(goal="Pick the Search control", count=4))
            proc.stdin.flush()
            prompt = json.loads(proc.stdout.readline())["prompt"]
            self.assertIn("Pick the Search control", prompt)
            self.assertIn("1 to 4 inclusive", prompt)
            self.assertIn("agent.abstain()", prompt)
            self.assertIn("def choose(self, index: int)", prompt)
            for disallowed in ("code_agent", "sudo", "shell", "pyautogui", "agent.click", "agent.type"):
                self.assertNotIn(disallowed, prompt)
            proc.stdin.write(record(response="agent.choose(3)"))
            proc.stdin.flush()
            self.assertEqual(proc.wait(timeout=3), 0)
            self.assertEqual(proc.stdout.read(), b'{"index":3}\n')
            self.assertEqual(proc.stderr.read(), b"")

    def test_boundaries(self):
        self.assertEqual(self.response("agent.choose(1)", 1), {"index": 1})
        self.assertEqual(self.response("agent.choose(40)", 40), {"index": 40})

    def test_abstention(self):
        self.assertEqual(self.response("agent.abstain()"), {"index": None})

    def test_ambiguous_or_unsafe_choices_abstain(self):
        for expr in (
            "agent.choose(0)",
            "agent.choose(4)",
            "agent.choose(-1)",
            "agent.choose(True)",
            "agent.choose('2')",
            "agent.choose(2.0)",
            "agent.choose(01)",
            "agent.choose(２)",
            "agent.choose(1+1)",
            "agent.choose(index=1)",
            "agent.choose(1,2)",
            "agent.choose(2)\nagent.choose(1)",
            "agent.choose(1);agent.abstain()",
            "agent.choose(1) # extra",
            "agent.choose(2)\n",
            "agent.choose(agent.abstain())",
            "agent.__class__()",
            "agent.call_code_agent()",
            "agent.click(1)",
            "agent.assign_screenshot(1)",
            "agent.wait(1)",
            "I choose agent.choose(1)",
            ["agent.choose(1)"],
            None,
        ):
            with self.subTest(expr=expr):
                self.assertEqual(self.response(expr), {"index": None})

    def test_bad_requests_never_issue_prompts(self):
        for data in (
            b"",
            b"{}\n",
            b'{"goal":"Search","count":1,"count":2}\n',
            b'{"goal":"Search","count":1}',
            b"\xff\n",
            b" " * 9000 + b"{}\n",
            record(goal="Search", count=0),
            record(goal="Search", count=True),
            record(goal="Search", count=41),
            record(goal="Search", count=1, key="extra"),
            record(goal=" ", count=1),
            record(goal="hidden\u202etext", count=1),
            record(goal="a" * 501, count=1),
            record(goal="Search\nagent.choose(1)", count=1),
        ):
            with self.subTest(data=data[:80]):
                self.assertEqual(self.run_worker(data), [{"index": None}])

    def test_bad_responses_never_retry(self):
        for answer in (
            b"",
            b'{"response":"agent.choose(1)","response":"agent.choose(2)"}\n',
            b"{}\n" + record(response="agent.choose(1)"),
            b'{"response":"agent.choose(1)"}',
            record(index=1),
            record(response="agent.choose(1)", extra=1),
            record(response="a" * 9000),
        ):
            with self.subTest(answer=answer[:80]):
                results = self.run_worker(record(goal="Pick Search", count=2) + answer)
                self.assertEqual(len(results), 2)
                self.assertEqual(results[1], {"index": None})


if __name__ == "__main__":
    unittest.main()
