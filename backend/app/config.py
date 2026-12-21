"""Application settings, loaded from environment variables / backend/.env."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env", env_file_encoding="utf-8", extra="ignore"
    )

    app_env: Literal["development", "test", "production"] = "development"

    mongodb_uri: str = ""
    mongodb_db: str = "expense_tracker_dev"
    mongodb_test_db: str = "expense_tracker_test"
    mongodb_max_pool_size: int = 50

    cors_allowed_origins: str = ""
    max_request_bytes: int = 1_000_000

    # Tokens / sessions
    access_token_ttl_seconds: int = 900
    refresh_token_ttl_days: int = 30
    refresh_reuse_grace_seconds: int = 30
    reauth_window_seconds: int = 600
    max_active_sessions_per_user: int = 20
    email_verification_ttl_hours: int = 24
    password_reset_ttl_minutes: int = 30
    deletion_confirm_ttl_minutes: int = 10
    require_verified_email_for_login: bool = True

    # Password hashing (argon2id). Test env may lower cost via env vars; production floor enforced below.
    argon2_time_cost: int = 3
    argon2_memory_cost_kib: int = 65536
    argon2_parallelism: int = 2

    # Rate limiting (fixed windows, persisted in MongoDB so it works across instances)
    login_max_failures_per_identity: int = 8
    login_failure_window_seconds: int = 900
    auth_requests_per_ip_per_minute: int = 30

    # Email. "disabled" (default): no email is sent, new accounts are verified at sign-up and
    # password reset by email is unavailable. "smtp": real delivery. "dev_outbox": .eml files (dev/tests).
    email_backend: Literal["disabled", "dev_outbox", "smtp"] = "disabled"
    email_from: str = "no-reply@example.com"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_starttls: bool = True
    app_link_base: str = "expensetracker://"
    dev_outbox_dir: Path = Field(default=BACKEND_DIR / "var" / "outbox")

    # AI assistant: NVIDIA NIM (OpenAI-compatible chat completions with tool calling).
    # NVIDIA_API_KEY lives in backend/.env (git-ignored) or the environment. Never commit a key.
    nvidia_api_key: str = ""
    ai_base_url: str = "https://integrate.api.nvidia.com/v1"
    ai_model: str = "qwen/qwen4-35b-a3b"
    ai_temperature: float = 0.2
    ai_max_output_tokens: int = 1500
    ai_max_tool_rounds: int = 6           # hard cap on model<->tool round trips per chat message
    ai_history_messages: int = 12         # recent conversation messages sent as context
    ai_request_timeout_seconds: float = 60.0
    ai_messages_per_user_per_minute: int = 20
    # Receipt / invoice reading (POST /ai/extract). Images go to a vision model; PDF text to ai_model.
    ai_vision_model: str = "nvidia/nemotron-3.5-super-vl-120b-a12b"
    ai_extract_per_user_per_minute: int = 10
    ai_extract_max_file_bytes: int = 6_000_000           # decoded file size limit
    ai_extract_max_request_bytes: int = 8_388_608        # body limit for /ai/extract only (base64 + JSON)

    # Voice notes (POST /ai/transcribe): 16 kHz mono WAV from the browser, sent to an audio-capable model.
    ai_audio_model: str = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
    ai_transcribe_per_user_per_minute: int = 20
    ai_transcribe_max_seconds: int = 120
    ai_transcribe_max_file_bytes: int = 5_000_000        # 2 min of 16 kHz 16-bit mono is ~3.8 MB
    ai_transcribe_max_request_bytes: int = 7_000_000

    @model_validator(mode="after")
    def _production_guards(self) -> Settings:
        if self.app_env == "production":
            if self.email_backend == "dev_outbox":
                raise ValueError("EMAIL_BACKEND=dev_outbox is development-only; use 'smtp' or 'disabled' in production")
            if self.argon2_memory_cost_kib < 19456 or self.argon2_time_cost < 2:
                raise ValueError("argon2 parameters below OWASP minimum are not allowed in production")
            if self.email_enabled and not self.require_verified_email_for_login:
                raise ValueError("email verification cannot be disabled in production")
        return self

    @property
    def email_enabled(self) -> bool:
        return self.email_backend != "disabled"

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.cors_allowed_origins.split(",") if o.strip()]

    @property
    def active_db_name(self) -> str:
        return self.mongodb_test_db if self.app_env == "test" else self.mongodb_db


@lru_cache
def get_settings() -> Settings:
    return Settings()
