"""FastAPI entrypoint delegating to the 3-layer API/Inference/Decision architecture."""

from __future__ import annotations

from inference_system.backend.app.api.routes import (  # noqa: F401
    BACKEND_DIR,
    DEFAULT_CONFIG_PATH,
    create_app,
    default_firebase_token_verifier,
    load_backend_config,
)

app = create_app()
