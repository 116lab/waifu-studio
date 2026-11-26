import pytest

pytest_plugins = ["pytester"]


@pytest.fixture(autouse=True)
def _use_an_empty_user_layer(tmp_path_factory, monkeypatch):
    """Keep every test's subprocesses away from the real, ignored local/ content."""
    local_dir = tmp_path_factory.mktemp("waifu-local-layer")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local_dir))
