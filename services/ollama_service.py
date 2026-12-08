import json

import requests


class OllamaError(Exception):
    pass


def inference_metrics(event):
    fields = ("total_duration", "load_duration", "prompt_eval_duration", "eval_duration",
              "prompt_eval_count", "eval_count")
    result = {}
    for field in fields:
        value = event.get(field)
        result[field] = value if type(value) is int and 0 <= value <= 2**53 - 1 else None
    count, duration = result["eval_count"], result["eval_duration"]
    result["tokens_per_second"] = count * 1e9 / duration if count is not None and duration else None
    return result


class OllamaService:
    def __init__(self, config):
        self.url = config["OLLAMA_URL"]
        self.timeout = config["OLLAMA_CONNECT_TIMEOUT"], config["OLLAMA_READ_TIMEOUT"]
        self.context = config["OLLAMA_CONTEXT"]
        self.active_model = None

    def request(self, method, path, *, payload=None, stream=False):
        with requests.Session() as session:
            session.trust_env = False
            try:
                response = session.request(method, self.url + path, json=payload,
                                           timeout=self.timeout, stream=stream, allow_redirects=False)
                if not 200 <= response.status_code < 300:
                    try:
                        detail = response.json().get("error", "")
                    except (ValueError, AttributeError):
                        detail = ""
                    response.close()
                    message = detail[:350] if isinstance(detail, str) else ""
                    raise OllamaError(message or f"Ollama returned HTTP {response.status_code}.")
                return response
            except requests.Timeout as exc:
                raise OllamaError("Ollama timed out. Try a shorter prompt or increase the timeout.") from exc
            except requests.RequestException as exc:
                raise OllamaError("Could not reach Ollama. Check that it is running on this device.") from exc

    def model_list(self, path):
        with self.request("GET", path) as response:
            try:
                models = response.json()["models"]
                if not isinstance(models, list):
                    raise ValueError
            except (ValueError, KeyError, TypeError) as exc:
                raise OllamaError("Ollama returned an invalid model list.") from exc
        return [model for model in models if isinstance(model, dict)
                and isinstance(model.get("name"), str)]

    def installed(self):
        return [model for model in self.model_list("/api/tags")
                if "completion" in (model.get("capabilities") or ["completion"])
                and not model.get("remote_host") and not model.get("remote_model")
                and not model["name"].lower().endswith((":cloud", "-cloud"))]

    def loaded(self):
        return self.model_list("/api/ps")

    def unload(self, model):
        with self.request("POST", "/api/generate",
                          payload={"model": model, "keep_alive": 0, "stream": False}):
            pass

    def stream(self, model, messages, *, cold=False, started=None):
        loaded = {item["name"] for item in self.loaded()}
        if self.active_model and self.active_model != model and self.active_model in loaded:
            self.unload(self.active_model)
        if cold and model in loaded:
            self.unload(model)
        startup = "cold" if cold or model not in loaded else "warm"
        self.active_model = model
        payload = {"model": model, "messages": messages, "stream": True,
                   "keep_alive": "5m", "options": {"num_ctx": self.context, "num_predict": 768,
                                                   "temperature": 0.4, "seed": 42}}
        if model.rsplit("/", 1)[-1].lower().startswith("qwen3"):
            payload["think"] = False
        reasoning = False
        pending = ""
        with self.request("POST", "/api/chat", payload=payload, stream=True) as response:
            if started:
                started(response.close)
            try:
                for line in response.iter_lines(chunk_size=128):
                    if not line:
                        continue
                    try:
                        event = json.loads(line)
                        if not isinstance(event, dict):
                            raise ValueError
                    except (ValueError, UnicodeError) as exc:
                        raise OllamaError("Ollama returned malformed streaming data.") from exc
                    if event.get("error"):
                        raise OllamaError(str(event["error"])[:350])
                    message = event.get("message", {})
                    content = message.get("content", "") if isinstance(message, dict) else None
                    if not isinstance(content, str):
                        raise OllamaError("Ollama returned invalid message content.")
                    # Some models emit reasoning tags in content rather than message.thinking.
                    pending += content
                    while pending:
                        marker = "</think>" if reasoning else "<think>"
                        end = pending.find(marker)
                        if end >= 0:
                            if not reasoning and end:
                                yield {"type": "token", "text": pending[:end]}
                            pending = pending[end + len(marker):]
                            reasoning = not reasoning
                            continue
                        keep = next((size for size in range(min(len(pending), len(marker) - 1), 0, -1)
                                     if pending.endswith(marker[:size])), 0)
                        visible = pending[:-keep] if keep else pending
                        pending = pending[-keep:] if keep else ""
                        if visible and not reasoning:
                            yield {"type": "token", "text": visible}
                        break
                    if event.get("done") is True:
                        if pending and not reasoning:
                            yield {"type": "token", "text": pending}
                        yield {"type": "done", "model": model, "startup": startup,
                               "metrics": inference_metrics(event), "reason": event.get("done_reason")}
                        return
            except requests.RequestException as exc:
                raise OllamaError("The Ollama stream timed out or disconnected.") from exc
        raise OllamaError("Ollama disconnected before finishing its response.")
