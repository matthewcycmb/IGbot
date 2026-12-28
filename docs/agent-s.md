# Simular Agent S in Hugo

Hugo uses the [Agent S3 prediction path](https://github.com/simular-ai/Agent-S/blob/2398522ca3d4f321da241a9f67781d63587283b1/gui_agents/s3/agents/agent_s.py) for a single decision at a time. The [Node bridge](../src/server/agent-s.ts) supplies a screenshot of a numbered choice panel and a short goal to Hugo’s configured model. The model can suggest one of the available controls or decline. The server must independently verify the choice, destination, current page state, and any required approval before acting.

For example, a browser workflow might show three buttons for opening a menu, viewing hours and checking availability. If the goal is to check availability, the worker can return the position of the third button. That selection alone gives no permission to reserve a table or charge a card.

## Runtime boundaries

* The [vendored Python subset](../scripts/agent-s/agent_s3.py) includes the S3 agent, the single-turn portion of its [Worker](https://github.com/simular-ai/Agent-S/blob/2398522ca3d4f321da241a9f67781d63587283b1/gui_agents/s3/agents/worker.py), action discovery, formatters and literal action parser. [Hugo’s control interface](../scripts/agent-s/select_control.py) exposes only `choose(index)` and `abstain()`. The upstream desktop application, benchmark prompts, shell and code agents, OS input methods, retries, reflection and model clients are excluded.
* The Python process uses the standard library. The Node bridge keeps the model credential and panel image in its own process. It launches Python with an environment containing only the executable search path and a fixed production mode. The goal and the sanitized image are shared with the model. Callers must keep personal details, desktop content, raw page text and secrets out of both.
* Each direction uses one JSON object per line. The request contains a printable goal of up to 500 characters and a control count from 1 to 40. The worker builds a prompt, accepts one canonical response and returns a 1-based index or `null`. Invalid input, conflicting actions or an unavailable process must stop the selection. The bridge rejects extra output.
* Output is treated as data. The transport first checks a narrow action grammar. S3 then checks the syntax tree, decorated method and action signature. The only dispatch targets return a number or `None`. The worker has no desktop, login, message, booking or payment tools.
* Python’s isolated mode limits import paths and package startup. It does not provide OS sandboxing. Run the service under an account that has only the permissions required for its workflows.

## Offline checks

Run from the repository root using Python 3.12, the runtime used in the Mac pilot. No packages, downloads, API keys or desktop permissions are needed for these checks.

```sh
python3 -I -S -B scripts/agent-s/test_select_control.py
python3 -I -S -B scripts/agent-s/select_control.py <<'INPUT'
{"goal":"Pick the Check availability control","count":3}
{"response":"agent.choose(3)"}
INPUT
```

The second command uses a simulated model response. The first output line carries the worker prompt. The last line should be `{"index":3}`. This exercises the actual S3 prediction and validation code without opening a browser.

## Reproduce the vendored files

The repository includes the [Apache 2.0 license](../scripts/agent-s/LICENSE). The [bootstrap script](../scripts/agent-s/bootstrap.py) verifies all seven upstream files by SHA-256 before selecting the required sections. It runs only during maintenance. To verify the bundle against the pinned upstream commit, use a temporary checkout.

```sh
source_dir="$(mktemp -d)"
git -C "$source_dir" init -q
git -C "$source_dir" remote add origin https://github.com/simular-ai/Agent-S.git
git -C "$source_dir" fetch --depth=1 --filter=blob:none origin 2398522ca3d4f321da241a9f67781d63587283b1
git -C "$source_dir" checkout FETCH_HEAD -- LICENSE gui_agents/utils.py gui_agents/s3/agents/grounding.py gui_agents/s3/agents/agent_s.py gui_agents/s3/agents/worker.py gui_agents/s3/memory/procedural_memory.py gui_agents/s3/utils/formatters.py
python3 -I -S -B scripts/agent-s/bootstrap.py --check "$source_dir"
```

Omit `--check` to regenerate the two vendored files from the verified source. When upgrading upstream, review all extracted sections and their imports, update the pinned commit, digests and line ranges, and rerun the offline checks before enabling the change.
