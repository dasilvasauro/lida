"""Entrada do executável Windows/Linux: Lida."""

import os
import sys

os.environ["LIDA_EDITION"] = "standard"

from lida_desktop.app import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(force_edition="standard"))
