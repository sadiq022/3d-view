"""Model providers behind one interface. Select with --provider or config.yaml."""
from __future__ import annotations

from pathlib import Path

from .base import InvalidJSON, PhotoMeta, Provider, ProviderError, ProviderUnavailable
from .mock import MockProvider

ALL_PROVIDERS = ("mock", "openai", "openrouter", "groq", "gemini", "mistral", "local")
# Providers that keep photos on this machine (no --confirm-send needed).
LOCAL_PROVIDERS = ("mock", "local")


def get_provider(name: str, cfg: dict, project_dir: Path | None = None) -> Provider:
    if name == "mock":
        return MockProvider(cfg, project_dir)
    if name in ALL_PROVIDERS:
        raise ProviderUnavailable(f"Provider '{name}' is not implemented yet (milestone 7). Use --provider mock.")
    raise ProviderUnavailable(f"Unknown provider '{name}'. Choose one of: {', '.join(ALL_PROVIDERS)}")


__all__ = [
    "ALL_PROVIDERS", "LOCAL_PROVIDERS", "get_provider", "Provider", "PhotoMeta",
    "ProviderError", "ProviderUnavailable", "InvalidJSON", "MockProvider",
]
