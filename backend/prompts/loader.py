"""Load versioned text prompts from this directory."""
from pathlib import Path

_PROMPTS_DIR = Path(__file__).parent


def prompt_names() -> list[str]:
    """List the versioned prompts packaged with the application."""
    return sorted(path.stem for path in _PROMPTS_DIR.glob("*.txt"))


def load_prompt(name: str) -> str:
    """Load a prompt file by name (without extension). Returns the file content as a string."""
    path = _PROMPTS_DIR / f"{name}.txt"
    if not path.exists():
        raise FileNotFoundError(f"Prompt file not found: {path}")
    return path.read_text(encoding="utf-8")
