"""Fonte sintética usada pelo teste de integração do NVENC. Nunca abre o portal."""
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "resources"))
from nvenc import Capture


class Synthetic(Capture):
    def start(self):
        self.monitor = True
        if os.getenv("TEST_NVENC_RAM"):
            self.gl = False
        self.build()

    def source(self):
        return ("videotestsrc pattern=ball is-live=true ! "
                "video/x-raw,format=BGRx,width=2560,height=1440,framerate=60/1")


sys.exit(Synthetic(json.loads(sys.argv[1])).run())
