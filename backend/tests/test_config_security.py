"""Startup refuses a public API token; the sandbox routes can be switched off."""
import pytest
from pydantic import ValidationError

from app.config import Settings, get_settings


@pytest.mark.parametrize("token", ["", "change-me", "  change-me "])
def test_public_token_refused_outside_dev_mode(token):
    with pytest.raises(ValidationError, match="API_TOKEN"):
        Settings(api_token=token, dev_mode=False)


def test_public_token_allowed_in_dev_mode():
    assert Settings(api_token="change-me", dev_mode=True).api_token == "change-me"


def test_sandbox_routes_off(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "sandbox_enabled", False)
    assert client.post("/api/v1/sim/reset").status_code == 404
    assert client.get("/api/v1/sim/messages", params={"to_kind": "dealer"}).status_code == 404


def test_sandbox_routes_on_by_default(client):
    assert client.get("/api/v1/sim/messages", params={"to_kind": "dealer"}).status_code == 200
