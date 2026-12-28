# Which model should Hugo use?

December 27, 2026 · [Inspect every synthetic reply offline](./hugo-benchmark.html)

**Deployment update** — Hugo now uses Kimi for eligible standalone replies and keeps Astra for complex decisions. See [how Hugo chooses a model](./hugo-cloud.md#how-hugo-chooses-a-model) for the live configuration and privacy limits. The results below describe the earlier benchmark.

**Keep GPT-6.3 Astra Low for consequential decisions. Kimi K3.2 Flash Low is the strongest Chinese candidate for routine replies.** In the larger planning test, Kimi came closest to Astra and returned its complete response about 49% sooner at the median. The gap still matters when Hugo might interrupt a group, collect a phone number or schedule a reminder. For short, low-risk answers, GPT-6 Luna deserves a trial alongside Kimi. Qwen had the fastest median and the lowest cost. It also gave wrong answers in plain English even when it chose the right response type.

## What Hugo actually got back

I ran 359 paid API calls on synthetic conversations through OpenRouter. Their reported usage cost totaled **US$0.3313**. All calls returned HTTP 200. No private chat, phone number or Instagram account data went to the comparison models. These runs used one request per model per scenario. The reported times include network, routing, generation and parsing. They exclude Instagram transit, web search and booking websites.

### 30 planning and form scenarios

The same short prompt and structured output schema went to each model. Each input includes an explicit group or DM flag. A pass needs the expected action, exact time, weekday, place and missing fields where applicable, plus basic response checks. An expected silence must have no reply. Plan prompts need a heart, private routing needs a DM instruction and replies have a 120-character ceiling. Two of Kimi's misses were sensible questions that would interrupt a group that hadn't called Hugo. The third created a new confirmation when an existing lunch acquired a venue.

| Model and requested effort | Passed | Right action | Median | p90 | Observed US$ per 1,000 calls |
|---|---:|---:|---:|---:|---:|
| GPT-6.3 Astra low | 30/30 | 30 | 1,785 ms | 2,324 ms | 4.833 |
| Kimi K3.2 Flash low | 27/30 | 27 | 918 ms | 1,084 ms | 0.165 |
| DeepSeek V4 Pro 0813 off | 25/30 | 26 | 548 ms | 954 ms | 0.531 |
| GPT-6 Luna off | 24/30 | 26 | 640 ms | 767 ms | 0.059 |
| Qwen4 35B A3B off | 24/30 | 26 | 474 ms | 625 ms | 0.020 |
| MiniMax M4 low | 24/30 | 25 | 977 ms | 1,680 ms | 0.341 |
| DeepSeek V4.1 Flash 1214 off | 23/30 | 23 | 501 ms | 717 ms | 0.031 |

In an earlier 13-case screening with the channel written into the chat text, Astra scored 13, Kimi 11, and Qwen, MiniMax and DeepSeek Flash 9 each. All four challengers asked for a phone number in the group. We reused those cases in the expanded round and made both channel and rules more explicit. DeepSeek Flash and MiniMax still asked for the phone number in public on one of those cases. This is why Hugo routes contact collection in application code.

### 12 cases using Hugo’s own chat decision prompt

Each model received the same production instructions, synthetic message history and JSON schema through an adapter for Chat Completions. The result passed through Hugo’s local decision validator. This test checked type and specified reminder times, including a custom lead time. It measured conversational decisions separately from the proposed form and plan classification above. All 84 cases reached the model. The adapter used a common 430-token limit. Production uses the OpenAI Responses API directly.

| Model | Decision and timing | Median | p90 | Observed US$ per 1,000 calls |
|---|---:|---:|---:|---:|
| GPT-6.3 Astra | 12/12 | 1,621 ms | 2,775 ms | 5.027 |
| Kimi K3.2 Flash | 12/12 | 953 ms | 1,399 ms | 0.273 |
| GPT-6 Luna | 12/12 | 632 ms | 909 ms | 0.067 |
| DeepSeek V4.1 Flash | 12/12 | 652 ms | 882 ms | 0.123 |
| Qwen4 35B A3B | 11/12 | 531 ms | 674 ms | 0.049 |
| DeepSeek V4 Pro | 10/12 | 579 ms | 891 ms | 1.344 |
| MiniMax M4 | 10/12 | 704 ms | 1,957 ms | 0.740 |

**Read the wording too.** When asked to choose dinner for four on a $36 budget with one vegetarian, Astra picked the veggie tacos and said four would cost $32 with $4 left. Kimi picked the same meal and mentioned both constraints. Qwen asked for a city. Qwen also said Friday was one day away on a Monday. DeepSeek Pro and MiniMax invented different times for a piano lesson that was missing a start time. The other models asked for the time. DeepSeek Flash suggested a phone timer despite a request for a game with no gear. These errors show why matching the decision score alone cannot establish equal quality.

The p90 uses the nearest rank. The median averages the middle pair on even samples. Costs scale the returned usage charge by sample size, including any routing discounts or cache effects. Providers varied per request, including 14 providers for Flash in the 30-case run. The Kimi and Astra samples each used one provider. The small sample, reuse of the first 13 examples and one run per input limit what we can infer. No tool-calling reliability, browsing accuracy, sustained load or human preference score was measured.

## Pricing and model size

Published rates below are US dollars per million text tokens. The right column applies those rates to 2,058 uncached input and 50 output tokens per call, close to the recent aggregate for seven Hugo chat decisions. A live service also pays for cache writes, reasoning where applicable, web tools, retries and delivery infrastructure. The 12-case run was shorter and benefited from repeated prompt prefixes.

| Model | Input / output | Published architecture | US$ per 1,000 illustrative calls |
|---|---:|---|---:|
| [Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | 8 / 40 | Parameter count unverified | 18.46 |
| [Kimi Flash](https://platform.kimi.ai/docs/pricing/chat) | 0.30 / 1.20 | [Parameter count unverified](https://platform.kimi.ai/docs/guide/kimi-k3-2-flash-quickstart) | 0.68 |
| [DeepSeek Flash](https://api-docs.deepseek.com/quick_start/pricing/) | 0.15 / 0.60 off-peak to 0.30 / 1.20 peak | [552B backbone plus 196B lookup memory, 8B/16B active](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash) | 0.34–0.68 |
| [DeepSeek Pro](https://api-docs.deepseek.com/quick_start/pricing/) | 0.66 / 1.98 off-peak to 1.32 / 3.96 peak | [1.6T total, 49B active](https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro) | 1.46–2.91 |
| [MiniMax M4](https://platform.minimax.io/docs/pricing/overview) | 0.80 / 3.10 | [2.74T total, 66B active](https://platform.minimax.io/docs/guides/text-generation) | 1.80 |
| [Qwen4](https://openrouter.ai/qwen/qwen4-35b-a3b) | [Illustrative 0.06 / 0.36](https://artificialanalysis.ai/models/qwen4-35b-a3b) | [35B backbone, 3B active plus 20B embedding and 2B prediction modules](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/README.md) | 0.14 |
| [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) | 0.10 / 0.50 | Parameter count unverified | 0.23 |

Qwen has the smallest documented active parameter count in this comparison. Active parameters describe compute per token. Hosting must also account for the rest of the weights and context memory. There is no reliable way to certify that Kimi is physically smaller than Astra from the public specifications.

## How to use this result

1. Keep clear plan changes, private form intake, hearts, cancellation, reminders and duplicate checks in code. Skip generation on those paths. An earlier Coquitlam event took 23 seconds to reach Hugo and just 38 ms to prepare once received. Switching models would have saved essentially nothing on that turn.
2. If choosing a single Chinese model for further evaluation, trial Kimi on ordinary answers and short clarification questions. Keep Astra for ambiguous multi-turn decisions. A fallback should use a validated rule, such as a missing date or a change to an existing plan. Asking both models on every turn would waste money.
3. Before routing real conversations to another service, restrict the provider and verify its [retention policy](https://openrouter.ai/docs/guides/features/zdr). Start with de-identified, held-out scenarios. Grade naturalness blind, verify all important details, and separately track unwanted messages, contact disclosure, false booking claims, missed cancellations and end-to-end latency. For real-world actions, keep the existing approval and receipt checks.
4. At the illustrative rates, shifting 80% of ordinary chat calls to Kimi with 20% staying on Astra would cost about **$4.23 per 1,000** instead of $18.46, roughly 77% lower. This assumes one model call per request and excludes search. Actual savings depend on how many requests qualify and how often Hugo falls back to Astra.

## What outside benchmarks add

At the highest effort shown for each model, Artificial Analysis reports [Astra Max at 61](https://artificialanalysis.ai/models/gpt-6-3-astra), [Kimi Flash Max at 44](https://artificialanalysis.ai/models/kimi-k3-2-flash), [MiniMax M4 Max at 43](https://artificialanalysis.ai/models/minimax-m4), [DeepSeek Flash Max at 40](https://artificialanalysis.ai/models/deepseek-v4-1-flash) and [Qwen Xhigh at 24](https://artificialanalysis.ai/models/qwen4-35b-a3b) on its Intelligence Index. These scores cover broader tasks with different reasoning settings. They reinforce the need to test difficult actions separately. Hugo uses Astra Low. The two decision tables above come from our own timed calls. The time before the first generated token can be especially misleading for Instagram, where Hugo must finish and validate the whole reply before sending it.
