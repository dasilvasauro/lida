"""Entrada do executável Windows/Linux: Lida Essential."""

import os
import sys

os.environ["LIDA_EDITION"] = "essential"

from lida_desktop.app import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(force_edition="essential"))
