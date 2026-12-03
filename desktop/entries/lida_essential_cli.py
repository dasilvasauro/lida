"""Entrada da CLI: lida-essential."""

import os
import sys

os.environ["LIDA_EDITION"] = "essential"

from lida_desktop.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
