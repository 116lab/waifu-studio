import pytest
from starlette.testclient import TestClient

from apps.api.tests.error_bodies import error_body_problem
from apps.api.tests.fakes.definitions import write_synthetic_repository
from apps.api.tests.fakes.fake_comfyui import FakeComfyUI


@pytest.fixture(autouse=True)
def _error_responses_carry_registered_codes(monkeypatch: pytest.MonkeyPatch):
    """Fail any test that observes an api error response without a registered code."""
    problems: list[str] = []
    request = TestClient.request

    def observed_request(self, method, url, *args, **kwargs):
        response = request(self, method, url, *args, **kwargs)
        problem = error_body_problem(response)
        if problem is not None:
            problems.append(f"{method} {url} -> {response.status_code}: {problem}")
        return response

    monkeypatch.setattr(TestClient, "request", observed_request)
    yield
    assert not problems, "\n".join(problems)


@pytest.fixture(autouse=True)
def _allow_testclient_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(
        "WAIFU_ADMIN_ALLOWED_HOSTS",
        "testserver,127.0.0.1:8000,localhost:8000",
    )


@pytest.fixture(autouse=True)
def _use_synthetic_repository_layer(tmp_path_factory, monkeypatch):
    """Give API tests explicit temporary model definitions instead of repo data."""
    root = tmp_path_factory.mktemp("synthetic-repository-layer")
    workflows, presets, lock = write_synthetic_repository(root)
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(workflows))
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(presets))
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock))
    monkeypatch.delenv("WAIFU_DEPLOY_CONFIG", raising=False)


@pytest.fixture
def fake_comfyui() -> FakeComfyUI:
    return FakeComfyUI()
