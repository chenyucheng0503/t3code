#!/usr/bin/python3 -I
"""Install as ~/.local/bin/t3-agent-plan-prices on the server host.

~/.config/t3code/agent-plan-prices.json maps model IDs to measured USD rates per
million tokens (input, output, cacheRead, cacheWrite), the display factor at
measurement (factor) and optional observed model aliases. Include the 1x model.
"""
import json
import math
import re
import subprocess
from pathlib import Path

BASE_MODEL = "doubao-seed-2.1-lite"
HOME_DIR = Path.home()


def ark(*args):
    result = subprocess.run(
        [str(HOME_DIR / ".local/bin/byted-arkcli"), *args],
        check=True, capture_output=True, timeout=2,
    )
    return json.loads(result.stdout)


def catalog():
    try:
        return ark("plans", "model-list", "--mode", "all")
    except (OSError, ValueError, subprocess.SubprocessError):
        seat = ark("plans", "get-seat-info")["seat_id"]
        tier = ark("usage", "plan", "--mode", "plan", "--seat-id", seat)["edition"]
        return ark("plans", "model-list", "--mode", "all", "--seat-id", seat, "--tier", tier)


def quote(sample, relative_factor):
    return {
        "source": "agentPlan",
        **{key: sample[key] * relative_factor for key in ("input", "cacheRead", "cacheWrite", "output")},
    }


def model_prices(samples, directory):
    prices = {model: quote(sample, 1) for model, sample in samples.items()}
    for model in directory.get("direct_models", []):
        name = model["model_name"]
        factor = re.fullmatch(r"(\d+(?:\.\d+)?)x", model.get("display_factor") or "")
        if not factor or name == "ark-code-latest" or "text" not in model.get("output_modalities", []):
            continue
        current = float(factor[1])
        sample = samples.get(name, samples[BASE_MODEL])
        if current > 0 and math.isfinite(current):
            prices[name] = quote(sample, current / sample["factor"])
    for model, sample in samples.items():
        for alias in sample.get("aliases", []):
            prices[alias] = prices[model]
    for model in directory.get("models", []):
        for key in ("model_name", "output_name", "model_id"):
            name = model.get(key)
            if name in prices:
                for alias in ("model_id", "output_name"):
                    if model.get(alias) and model[alias] not in ("auto", "ark-code-latest"):
                        prices[model[alias]] = prices[name]
                break
    return prices


if __name__ == "__main__":
    with (HOME_DIR / ".config/t3code/agent-plan-prices.json").open() as source:
        calibration = json.load(source)
    try:
        directory = catalog()
    except (KeyError, OSError, ValueError, subprocess.SubprocessError):
        directory = {}
    print(json.dumps(model_prices(calibration, directory), allow_nan=False))
