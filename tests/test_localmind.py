import json
import unittest
from threading import Event
from unittest.mock import MagicMock, patch
from uuid import uuid4

from app import create_app
from routes.chat import validate
from services.ollama_service import OllamaError, inference_metrics


class LocalMindTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app({"TESTING": True})
        self.client = self.app.test_client()
        self.service = self.app.extensions["ollama"]
        self.payload = {"id": str(uuid4()), "model": "gemma3:1b",
                        "messages": [{"role": "user", "content": "Hello"}]}

    def test_model_discovery(self):
        def response(data):
            value = MagicMock()
            value.__enter__.return_value.json.return_value = {"models": data}
            return value

        with patch.object(self.service, "request", side_effect=[
            response([{"name": "custom:latest", "size": 10}, {"name": "gemma3:1b"}]),
            response([{"name": "custom:latest", "size_vram": 10}]),
        ]) as call:
            result = self.client.get("/api/models").json
        self.assertTrue(result["connected"])
        self.assertEqual(result["models"][0]["name"], "custom:latest")
        self.assertEqual(result["loaded"][0]["size_vram"], 10)
        self.assertEqual([item.args[1] for item in call.call_args_list], ["/api/tags", "/api/ps"])

    def test_offline_and_invalid_request(self):
        with patch.object(self.service, "installed", side_effect=OllamaError("Ollama unavailable")):
            self.assertEqual(self.client.get("/api/models").status_code, 503)
        for invalid in ({}, {**self.payload, "system": 4}, {**self.payload, "messages": [
                {"role": "user", "content": "   "}]}, {**self.payload, "cold": "true"}):
            self.assertEqual(self.client.post("/api/chat", json=invalid).status_code, 400)
        self.assertEqual(self.client.post("/api/chat", data=b"x" * (257 * 1024)).status_code, 413)

    def test_context_omits_complete_old_turns(self):
        self.payload["system"] = "Respond concisely."
        self.payload["messages"] = [
            {"role": "user", "content": "x" * 2800},
            {"role": "assistant", "content": "y" * 2800},
            {"role": "user", "content": "What about this?"},
        ]
        _, _, messages, _, omitted = validate(self.payload, 1024)
        self.assertEqual(omitted, 2)
        self.assertEqual([item["role"] for item in messages], ["system", "user"])

    def test_metrics_missing_zero_and_valid(self):
        self.assertEqual(inference_metrics({"eval_count": 80, "eval_duration": 2_000_000_000})
                         ["tokens_per_second"], 40)
        self.assertIsNone(inference_metrics({"eval_count": 80, "eval_duration": 0})["tokens_per_second"])
        self.assertIsNone(inference_metrics({"eval_count": True})["eval_count"])

    def stream(self, lines, model="qwen3:1.7b", cold=False):
        response = MagicMock()
        response.__enter__.return_value = response
        response.iter_lines.return_value = iter(lines)
        with patch.object(self.service, "loaded", return_value=[{"name": model}]), \
                patch.object(self.service, "unload") as unload, \
                patch.object(self.service, "request", return_value=response) as request:
            events = list(self.service.stream(model, self.payload["messages"], cold=cold))
        self.assertEqual(unload.call_count, int(cold))
        if model.startswith("qwen3"):
            self.assertIs(request.call_args.kwargs["payload"]["think"], False)
        return events

    def test_stream_filters_reasoning_and_parses_metrics(self):
        events = self.stream([
            b"", b'{"message":{"thinking":"hidden","content":"Hel<th"}}',
            b'{"message":{"content":"ink>private</th"}}',
            b'{"message":{"content":"ink>lo"}}',
            b'{"done":true,"eval_count":12,"eval_duration":1000000000}',
        ], cold=True)
        self.assertEqual("".join(item["text"] for item in events[:-1]), "Hello")
        self.assertEqual(events[-1]["startup"], "cold")
        self.assertEqual(events[-1]["metrics"]["tokens_per_second"], 12)

    def test_upstream_stream_errors(self):
        for lines, message in [([b"invalid"], "malformed"), ([], "disconnected"),
                               ([b'{"error":"insufficient memory"}'], "insufficient memory")]:
            with self.subTest(message=message), self.assertRaisesRegex(OllamaError, message):
                self.stream(lines)

    def test_unavailable_model_rejected(self):
        with patch.object(self.service, "installed", return_value=[]):
            response = self.client.post("/api/chat", json=self.payload)
            event = json.loads(response.get_data().strip())
        self.assertEqual(event["type"], "error")
        self.assertIn("unavailable", event["message"])

    def test_generation_lock_and_cancel(self):
        released, closed = Event(), Event()

        def stream(_model, _messages, *, cold, started):
            started(released.set)
            try:
                yield {"type": "token", "text": "first"}
                released.wait(4)
            finally:
                closed.set()

        with patch.object(self.service, "installed", return_value=[{"name": self.payload["model"]}]), \
                patch.object(self.service, "stream", side_effect=stream):
            response = self.client.post("/api/chat", json=self.payload, buffered=False)
            try:
                self.assertEqual(json.loads(next(response.response))["text"], "first")
                self.assertEqual(self.client.post("/api/chat", json=self.payload).status_code, 409)
                result = self.client.post(f"/api/chat/{self.payload['id']}/cancel")
                self.assertEqual(result.status_code, 204)
                self.assertTrue(closed.wait(2))
            finally:
                response.close()

    def test_home_is_local_and_has_content_security_policy(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Your AI. Your Device. Your Data.", response.data)
        self.assertNotIn(b"https://", response.data)
        self.assertIn("default-src 'self'", response.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main()
