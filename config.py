import os
from urllib.parse import urlsplit


class Config:
    OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434").rstrip("/")
    OLLAMA_CONNECT_TIMEOUT = float(os.getenv("OLLAMA_CONNECT_TIMEOUT", "3"))
    OLLAMA_READ_TIMEOUT = float(os.getenv("OLLAMA_READ_TIMEOUT", "120"))
    OLLAMA_CONTEXT = int(os.getenv("OLLAMA_CONTEXT", "4096"))
    TRUSTED_HOSTS = ["127.0.0.1", "localhost", "[::1]"]
    MAX_CONTENT_LENGTH = 256 * 1024

    @classmethod
    def validate(cls, config):
        url = urlsplit(config["OLLAMA_URL"])
        if (url.scheme != "http" or url.hostname not in {"localhost", "127.0.0.1", "::1"}
                or url.username or url.password or url.path or url.query or url.fragment):
            raise ValueError("OLLAMA_URL must be a loopback HTTP origin.")
        if config["OLLAMA_CONTEXT"] < 1024:
            raise ValueError("OLLAMA_CONTEXT must be at least 1024.")
