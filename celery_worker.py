"""
celery_worker.py — Celery entry point that binds the Flask application context.

Usage:
    celery -A celery_worker.celery_app worker --loglevel=info
    celery -A celery_worker.celery_app beat --loglevel=info

Importing only `wanderai.extensions` (the old Compose command) gave workers the
plain Celery Task class, so tasks using `current_app`, `db` or the AI pipeline
failed outside an application context. Importing this module builds the app
first, which installs the ContextTask wrapper and initialises the AI client.
"""

import os

from dotenv import load_dotenv

load_dotenv()

from wanderai.ai.pipeline import init_pipeline
from wanderai.app import create_app
from wanderai.extensions import cache, celery_app

app = create_app(os.getenv("FLASK_ENV", "development"))

with app.app_context():
    init_pipeline(app.config, cache=cache)

__all__ = ["app", "celery_app"]
