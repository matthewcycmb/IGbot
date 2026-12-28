"""Map one reviewed browser control to a number. Never acts on the desktop."""
import json
from pathlib import Path
import signal
import sys

# With isolated mode, the script's own directory is absent from sys.path.
sys.path.append(str(Path(__file__).resolve().parent))
from agent_s3 import ACI, AgentS3, agent_action
from hugo_transport import read_record, send_record


class Controls(ACI):
    def __init__(self, count):
        super().__init__()
        self.count = count

    def assign_screenshot(self, obs):
        if obs != {"screenshot": None}:
            raise ValueError

    def set_task_instruction(self, instruction):
        if not instruction:
            raise ValueError

    @agent_action
    def choose(self, index: int):
        """Choose one precisely matching control by its visible number."""
        if type(index) is int and 1 <= index <= self.count:
            return index
        return None

    @agent_action
    def abstain(self):
        """Decline if the requested control is ambiguous or unavailable."""
        return None


def select():
    request = read_record("goal", "count")
    goal = request["goal"]
    count = request["count"]
    if type(count) is not int or not 1 <= count <= 40:
        return None
    if not isinstance(goal, str) or not goal.strip() or len(goal) > 500 or not goal.isprintable():
        return None
    agent = AgentS3({}, Controls(count), platform="browser", max_trajectory_length=1, enable_reflection=False)
    task = json.dumps({"goal": goal}, ensure_ascii=True)
    task += f"\nValid numbers are all integers from 1 to {count} inclusive."
    _, actions = agent.predict(task, {"screenshot": None})
    if len(actions) == 1 and type(actions[0]) is int and 1 <= actions[0] <= count:
        return actions[0]
    return None


if __name__ == "__main__":
    if hasattr(signal, "alarm"):
        signal.alarm(40)
    try:
        selected = select()
    except (ValueError, TypeError, RecursionError, BrokenPipeError, SyntaxError):
        selected = None
    send_record(index=selected)
