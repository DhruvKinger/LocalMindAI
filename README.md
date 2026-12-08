# LocalMind AI

**Your AI. Your Device. Your Data.**

LocalMind AI is a local chatbot by **The Dhruv Stack**. Flask serves the interface and streams responses from Ollama. After Python dependencies and model files are downloaded, chat and comparison work offline without an API key, cloud AI service, or paid API.

## Features

- Progressive chat responses, follow-up context, Stop, Copy, suggested prompts, and basic Markdown with code blocks.
- Automatic discovery of downloaded and loaded Ollama models, with model sizes and estimated CPU/GPU allocation when available.
- Browser-local conversations, automatic titles, per-chat models and system instructions, four instruction presets, and dark and light appearance.
- Inference metrics from Ollama and first visible token timing from the browser.
- Side-by-side comparisons with identical prompts and generation settings where supported. Models run sequentially and cold starts can be forced.

## Architecture

```mermaid
flowchart LR
    B["Browser · HTML, CSS, JavaScript"]
    S[("Browser localStorage")]
    F["Flask · Jinja2 and local API"]
    O["Ollama · loopback REST API"]
    M[("Downloaded model files")]
    B <-->|Chat history and preferences| S
    B -->|JSON requests| F
    F -->|Streaming NDJSON| B
    F -->|REST requests| O
    O -->|Streaming NDJSON| F
    O <-->|Local inference| M
```

## Setup

Install Python 3.11 or newer and check it with `python3 --version` on macOS/Linux or `py --version` on Windows. Download and install Ollama from the [official Ollama download page](https://ollama.com/download). Open the Ollama app, or run `ollama serve` in a separate terminal if the service is stopped.

Download both models while online:

```sh
ollama pull gemma3:1b
ollama pull qwen3:1.7b
ollama list
```

In the LocalMindAI directory on macOS or Linux:

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

On Windows PowerShell:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python app.py
```

If PowerShell blocks activation, use `.\.venv\Scripts\python.exe` directly for the last two commands. Open [LocalMind AI](http://127.0.0.1:5050). Flask binds to loopback with debug mode disabled. Keep Ollama on loopback. Stop Flask with Ctrl+C.

### Configuration

Set environment variables before starting Flask.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama HTTP origin on loopback |
| `OLLAMA_CONNECT_TIMEOUT` | `3` | Connection timeout in seconds |
| `OLLAMA_READ_TIMEOUT` | `120` | Read inactivity timeout in seconds |
| `OLLAMA_CONTEXT` | `4096` | Maximum configured model context, in tokens |

## Verify offline operation

With the dependencies and models installed, disconnect Wi-Fi and any wired internet connection. Keep Ollama and Flask running. Reload LocalMind AI, send a prompt, ask a follow-up, and compare the downloaded models. The browser Network panel should show only requests to Flask at `127.0.0.1:5050`. Its Ollama status reports reachability of the local model service.

Conversation history and settings are stored in the current browser profile at this app’s origin. Clearing site data or changing origin can make previous conversations unavailable. Each request passes recent conversation turns and the system instructions to Ollama. When the estimated context budget is reached, older turns are omitted from the request while remaining in browser history. The app has no separate long-term AI memory.

## Inference metrics

| Metric | Meaning |
| --- | --- |
| Ollama total | Ollama's reported total request duration |
| Model load | Time Ollama spent loading or preparing the model |
| Prompt processing | Time spent evaluating input |
| Token generation | Time spent generating output |
| Input / output tokens | Ollama counts for prompt evaluation and generation |
| Tokens per second | Output tokens divided by generation duration in seconds |
| First visible token | Browser time from request start to inserting the first non-whitespace output into the interface |
| Cloud API charges | ₹0 for local inference |

Ollama durations are reported in nanoseconds and displayed in seconds. Missing measurements and throughput with zero generation duration appear as a dash. See the [Ollama chat API](https://docs.ollama.com/api/chat).

Cold and warm labels refer to Ollama model residency immediately before inference. A forced cold comparison unloads a resident target before running it. The operating system can still cache model files. Measurements vary with memory pressure, temperature, and cached prompts. A single comparison is not a comprehensive benchmark. Throughput measures speed.

## Hardware and limitations

Gemma 3 1B and Qwen3 1.7B are suitable starting points for an Apple M1 with 8 GB unified memory. LocalMind AI allows one active generation per process, unloads its previously used model when switching if it is still resident, and disables Qwen3 thinking by default. Models loaded by other apps can still use memory. Responses are capped at 768 output tokens, and the context budget uses an estimate because actual tokenization varies by model.

Small models can make factual mistakes, miss instructions, and produce incorrect code. Verify important output. The Markdown renderer supports headings, lists, emphasis, inline code and fenced code. HTML renders as text.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Ollama unavailable | Open Ollama or run `ollama serve`, verify the port, then refresh model status. |
| No models / unavailable model | Run `ollama list`. Download a chat model while online and refresh. |
| Insufficient memory / load failure | Close memory-heavy apps or stop unused models with `ollama stop MODEL`. Select a smaller model or lower the context setting. |
| Timeout or interrupted stream | Check Ollama and available memory, then retry with a shorter prompt or adjust the read timeout. |
| Busy after stopping | Wait briefly for the local inference connection to close before retrying. |
| History missing | Use the same browser profile and `http://127.0.0.1:5050`. Check browser storage limits and permissions. |

## Project layout

- `app.py` and `config.py` configure the Flask app.
- `routes/` exposes model discovery, chat streaming, and cancellation.
- `services/` integrates with Ollama and calculates inference metrics.
- `templates/` and `static/` contain the interface, comparison, and browser storage code.
- `tests/` contains automated tests that do not need Ollama.

Run tests with `python -m unittest discover -s tests -v`.

Built by **The Dhruv Stack**.
