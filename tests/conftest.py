import pytest

from flattour.config import load_config
from flattour.config import REPO_ROOT


@pytest.fixture
def cfg():
    return load_config(REPO_ROOT / "config.yaml")
