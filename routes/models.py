from flask import Blueprint, current_app, jsonify

from services.ollama_service import OllamaError

models = Blueprint("models", __name__)


@models.get("/api/models")
def discover():
    service = current_app.extensions["ollama"]
    try:
        installed = service.installed()
    except OllamaError as exc:
        return jsonify(connected=False, models=[], loaded=[], error=str(exc)), 503
    try:
        loaded = service.loaded()
    except OllamaError as exc:
        return jsonify(connected=True, models=installed, loaded=[], warning=str(exc))
    return jsonify(connected=True, models=installed, loaded=loaded)
