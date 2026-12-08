import json
from queue import Empty, Full, Queue
from threading import Event, Lock, Thread
from uuid import UUID

from flask import Blueprint, Response, current_app, jsonify, request

from services.ollama_service import OllamaError

chat = Blueprint("chat", __name__)


def validate(data, context):
    if not isinstance(data, dict):
        raise ValueError("Send a JSON object.")
    model = data.get("model")
    if not isinstance(model, str) or not model or len(model) > 250:
        raise ValueError("Select an installed model.")
    try:
        request_id = str(UUID(data.get("id", "")))
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValueError("Invalid request ID.") from exc
    history = data.get("messages")
    if not isinstance(history, list) or not 1 <= len(history) <= 80:
        raise ValueError("Send between 1 and 80 conversation messages.")
    for index, message in enumerate(history):
        role = "user" if index % 2 == 0 else "assistant"
        if (not isinstance(message, dict) or message.get("role") != role
                or not isinstance(message.get("content"), str)
                or not message["content"].strip() or len(message["content"]) > 24000):
            raise ValueError("Conversation messages must alternate and contain valid text.")
    if history[-1]["role"] != "user":
        raise ValueError("The final message must be from the user.")
    system = data.get("system", "")
    if not isinstance(system, str) or len(system) > 4000:
        raise ValueError("System instructions are limited to 4,000 characters.")
    cold = data.get("cold", False)
    if type(cold) is not bool:
        raise ValueError("Invalid cold-start setting.")
    # Estimate context usage, leaving space for output and model-specific formatting.
    budget = context - min(768, context // 4) - 64

    def estimate(value):
        return max(1, (len(value.encode("utf-8")) + 2) // 3) + 12

    remaining = budget - (estimate(system) if system.strip() else 0) - estimate(history[-1]["content"])
    if remaining < 0:
        raise ValueError("Your message and instructions exceed the estimated context budget.")
    first = len(history) - 1
    while first >= 2:
        cost = sum(estimate(message["content"]) for message in history[first - 2:first])
        if cost > remaining:
            break
        remaining -= cost
        first -= 2
    messages = [{"role": item["role"], "content": item["content"]} for item in history[first:]]
    if system.strip():
        messages.insert(0, {"role": "system", "content": system})
    return request_id, model, messages, cold, first


class Generation:
    def __init__(self):
        self.cancelled = Event()
        self.closer = None
        self.lock = Lock()

    def attach(self, closer):
        with self.lock:
            self.closer = closer
            cancelled = self.cancelled.is_set()
        if cancelled:
            closer()

    def cancel(self):
        with self.lock:
            self.cancelled.set()
            closer = self.closer
        if closer:
            # Closing a socket from a different thread can wait on an in-flight read.
            Thread(target=closer, daemon=True).start()


@chat.record_once
def initialize(state):
    state.app.extensions["generation"] = {"lock": Lock(), "jobs": {}}


@chat.post("/api/chat/<uuid:request_id>/cancel")
def cancel(request_id):
    state = current_app.extensions["generation"]
    with state["lock"]:
        job = state["jobs"].get(str(request_id))
    if job:
        job.cancel()
    return "", 204


@chat.post("/api/chat")
def generate():
    service = current_app.extensions["ollama"]
    if request.content_length is not None and request.content_length > current_app.config["MAX_CONTENT_LENGTH"]:
        return jsonify(error="This request is too large. Shorten your message or instructions."), 413
    try:
        request_id, model, messages, cold, trimmed = validate(request.get_json(silent=True), service.context)
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    state = current_app.extensions["generation"]
    job, queue, finished = Generation(), Queue(maxsize=64), Event()
    with state["lock"]:
        if state["jobs"]:
            return jsonify(error="A generation is already running. Wait a moment and try again."), 409
        state["jobs"][request_id] = job

    def publish(event):
        while not job.cancelled.is_set():
            try:
                queue.put(event, timeout=0.2)
                return
            except Full:
                continue

    def work():
        try:
            if model not in {item["name"] for item in service.installed()}:
                raise OllamaError("That model is unavailable. Refresh the installed models.")
            if job.cancelled.is_set():
                return
            if trimmed:
                publish({"type": "context", "omitted": trimmed})
            stream = service.stream(model, messages, cold=cold, started=job.attach)
            try:
                for event in stream:
                    if job.cancelled.is_set():
                        break
                    publish(event)
            finally:
                stream.close()
        except OllamaError as exc:
            publish({"type": "error", "message": str(exc)})
        except Exception:
            current_logger.exception("Unexpected generation failure")
            publish({"type": "error", "message": "Generation failed unexpectedly."})
        finally:
            with state["lock"]:
                state["jobs"].pop(request_id, None)
            finished.set()

    current_logger = current_app.logger
    Thread(target=work, daemon=True).start()

    def output():
        try:
            while not job.cancelled.is_set():
                try:
                    event = queue.get(timeout=0.25)
                except Empty:
                    if finished.is_set() and queue.empty():
                        return
                    yield "\n"
                    continue
                if event["type"] in {"done", "error"}:
                    # Release the generation slot before a comparison can submit its second request.
                    finished.wait()
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            if not finished.is_set():
                job.cancel()

    response = Response(output(), mimetype="application/x-ndjson",
                        headers={"X-Accel-Buffering": "no"})
    response.call_on_close(lambda: job.cancel() if not finished.is_set() else None)
    return response
