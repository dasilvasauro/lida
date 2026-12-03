"""Entrada da CLI: lida."""

import os
import sys

os.environ["LIDA_EDITION"] = "standard"

from lida_desktop.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
