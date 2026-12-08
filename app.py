from flask import Flask, jsonify, render_template

from config import Config
from routes.chat import chat
from routes.models import models
from services.ollama_service import OllamaService


def create_app(overrides=None):
    app = Flask(__name__)
    app.config.from_object(Config)
    if overrides:
        app.config.update(overrides)
    Config.validate(app.config)
    app.extensions["ollama"] = OllamaService(app.config)
    app.register_blueprint(chat)
    app.register_blueprint(models)

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.errorhandler(413)
    def too_large(_error):
        return jsonify(error="This request is too large. Shorten your message or instructions."), 413

    @app.after_request
    def secure(response):
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        response.headers["X-Content-Type-Options"] = "nosniff"
        if response.mimetype != "text/event-stream":
            response.headers["Cache-Control"] = "no-store"
        return response

    return app


if __name__ == "__main__":
    create_app().run(host="127.0.0.1", port=5050, debug=False, threaded=True)
