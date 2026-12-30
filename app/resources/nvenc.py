"""Captura autorizada pelo portal do Wayland. Só saem quadros comprimidos pelo stdout."""
import json
import os
import signal
import struct
import sys

import gi

for name in ("Gst", "GstApp", "GstVideo", "Xdp"):
    gi.require_version(name, "1.0")
from gi.repository import Gio, GLib, Gst, GstVideo, Xdp

try:
    from gi.repository.GLibUnix import signal_add
except ImportError:
    signal_add = GLib.unix_signal_add

Gst.init(None)
ENCODERS = {"H264": "nvh264enc", "AV1": "nvav1enc"}


def available(name):
    return Gst.ElementFactory.find(name) is not None


def shape(width, height, options):
    ratio = max(1, width / options["width"], height / options["height"])
    return tuple(max(2, 2 * int(n / ratio / 2)) for n in (width, height))


class Capture:
    def __init__(self, options):
        self.options = options
        self.loop = GLib.MainLoop()
        self.session = None
        self.pipe = None
        self.gl = all(available(n) for n in ("glupload", "glcolorconvert", "glcolorscale"))
        self.active = False
        self.blocked = False
        self.code = 2
        self.watchdog = None
        self.fd = -1

    def start(self):
        # Nenhum acesso a uma tela ou janela sem o seletor do sistema.
        self.portal = Xdp.Portal.new()
        self.portal.create_screencast_session(
            Xdp.OutputType.MONITOR | Xdp.OutputType.WINDOW, Xdp.ScreencastFlags(0),
            Xdp.CursorMode.EMBEDDED, Xdp.PersistMode.NONE, None, None, self.created)

    def created(self, portal, result, *_):
        try:
            self.session = portal.create_screencast_session_finish(result)
            self.session.connect("closed", lambda *_: self.quit())
            self.session.start(None, None, self.selected)
        except GLib.Error as err:
            self.cancel(err)

    def selected(self, session, result, *_):
        try:
            if not session.start_finish(result):
                return self.quit()
        except GLib.Error as err:
            return self.cancel(err)
        try:
            self.node, info = session.get_streams().unpack()[0]
            self.monitor = info.get("source_type") == 1
            self.build()
        except Exception as err:
            self.failed(err)

    def cancel(self, error):
        # Cancelar nunca abre um segundo seletor.
        print(error, file=sys.stderr)
        self.quit(2 if error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED) else 3)

    def source(self):
        self.fd = self.session.open_pipewire_remote()
        if self.fd < 0:
            raise RuntimeError("PipeWire indisponível")
        return (f"pipewiresrc fd={self.fd} path={int(self.node)} do-timestamp=true "
                "always-copy=false keepalive-time=250")

    def build(self):
        self.teardown()
        self.pipe = Gst.parse_launch(
            f"{self.source()} ! queue name=capture max-size-buffers=2 max-size-bytes=0 max-size-time=0 leaky=downstream")
        self.capture = self.pipe.get_by_name("capture")
        # O formato de entrada é do compositor. Mudar a válvula ou o tamanho de saída
        # não deve desconectar a captura. CAPS novos da fonte continuam passando.
        self.capture.get_static_pad("src").add_probe(
            Gst.PadProbeType.EVENT_UPSTREAM,
            lambda pad, info: Gst.PadProbeReturn.DROP if info.get_event().type == Gst.EventType.RECONFIGURE
            else Gst.PadProbeReturn.OK)
        self.bus = self.pipe.get_bus()
        self.bus.add_signal_watch()
        self.bus.connect("message::error", self.error)
        self.bus.connect("message::eos", lambda bus, msg: self.quit() if bus == self.bus else None)
        self.output = None
        self.switching = False
        self.attach()
        if self.pipe.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            raise RuntimeError("Falha ao iniciar NVENC")

    def attach(self):
        opts = self.options
        fps = opts["fps"]
        codec = opts["codec"]
        rate = opts["bitrate"] // 1000
        encoder = ENCODERS[codec]
        caps = ("repeat-sequence-header=true ! video/x-h264,stream-format=byte-stream,"
                "alignment=au,profile=constrained-baseline" if codec == "H264" else
                "! video/x-av1,stream-format=obu-stream,alignment=tu")
        # DMA-BUF -> textura GL -> NVENC quando a combinação de compositor e driver permite.
        # O caminho alternativo ainda codifica em NVENC, com conversão de cor em memória comum.
        convert = ("glupload ! glcolorconvert ! glcolorscale" if self.gl else
                   "videoconvertscale n-threads=2 add-borders=false")
        # Com taxa variável (0/1), prefira o teto escolhido. Uma fonte fixa mais lenta
        # também é válida e não deve ganhar quadros duplicados para alcançar o teto.
        rate_caps = (f"video/x-raw(ANY),framerate={fps}/1,pixel-aspect-ratio=1/1;"
                     f"video/x-raw(ANY),framerate=(fraction)[1/1,{fps}/1],pixel-aspect-ratio=1/1")
        self.output = Gst.parse_bin_from_description(
            f"videorate drop-only=true skip-to-first=true ! {rate_caps} ! valve name=gate "
            f"! {convert} ! capsfilter name=size ! {encoder} name=encoder preset=p2 "
            f"tune=ultra-low-latency rc-mode=cbr bitrate={rate} bframes=0 zerolatency=true gop-size={3*fps} "
            f"{caps} ! appsink name=sink sync=false emit-signals=true max-buffers=2 enable-last-sample=false", True)
        self.encoder = self.output.get_by_name("encoder")
        self.gate = self.output.get_by_name("gate")
        self.size = self.output.get_by_name("size")
        self.gate.get_static_pad("sink").add_probe(Gst.PadProbeType.EVENT_DOWNSTREAM, self.input_caps)
        sink = self.output.get_by_name("sink")
        sink.connect("new-sample", self.sample)
        self.pipe.add(self.output)
        if not self.capture.link(self.output):
            raise RuntimeError("Falha ao conectar a captura ao NVENC")
        if self.watchdog:
            GLib.source_remove(self.watchdog)
        self.watchdog = GLib.timeout_add_seconds(5, self.timeout)

    def switch(self):
        # A fila retém só os dois quadros mais novos enquanto troca a saída.
        # Desconectar o PipeWire aqui pode congelar o produtor mesmo após reconectar.
        if self.switching:
            return
        self.switching = True
        pad = self.capture.get_static_pad("src")

        def blocked(pad, info):
            GLib.idle_add(self.replace_output, self.pipe, pad, info.id)
            return Gst.PadProbeReturn.OK

        pad.add_probe(Gst.PadProbeType.BLOCK | Gst.PadProbeType.BUFFER, blocked)

    def replace_output(self, pipe, pad, probe):
        if pipe != self.pipe:
            return
        self.switching = False
        try:
            self.capture.unlink(self.output)
            self.output.set_state(Gst.State.NULL)
            pipe.remove(self.output)
            self.attach()
            if not self.output.sync_state_with_parent():
                raise RuntimeError("Falha ao mudar qualidade")
        except Exception as err:
            self.failed(err)
        finally:
            pad.remove_probe(probe)

    def input_caps(self, pad, info):
        event = info.get_event()
        if event.type == Gst.EventType.CAPS:
            fields = event.parse_caps().get_structure(0)
            width, height = shape(fields.get_value("width"), fields.get_value("height"), self.options)
            fmt = "(memory:GLMemory),format=RGBA" if self.gl else ",format=NV12"
            caps = f"video/x-raw{fmt},width={width},height={height},pixel-aspect-ratio=1/1"
            self.size.set_property("caps", Gst.Caps.from_string(caps))
        return Gst.PadProbeReturn.OK

    def sample(self, sink):
        sample = sink.emit("pull-sample")
        if not sample:
            return Gst.FlowReturn.EOS
        buf = sample.get_buffer()
        if not 0 < buf.get_size() <= 2 * 1024 * 1024:
            return Gst.FlowReturn.ERROR
        if self.watchdog:
            GLib.idle_add(self.started, self.output)
        fields = sample.get_caps().get_structure(0)
        key = not buf.has_flags(Gst.BufferFlags.DELTA_UNIT)
        flags = int(key) | (2 if fields.get_name() == "video/x-av1" else 0) | (4 if self.monitor else 0)
        data = buf.extract_dup(0, buf.get_size())
        header = struct.pack(">IBHH", len(data), flags, fields.get_value("width"), fields.get_value("height"))
        try:
            sys.stdout.buffer.write(header + data)
            sys.stdout.buffer.flush()
        except BrokenPipeError:
            return Gst.FlowReturn.EOS
        return Gst.FlowReturn.OK

    def started(self, output):
        if output != self.output or not self.watchdog:
            return
        GLib.source_remove(self.watchdog)
        self.watchdog = None
        self.run_state()

    def run_state(self):
        # Pausar a fonte faria o portal renegociar a captura (ou perder o nó).
        # Fecha a válvula antes da conversão, escala e codificação.
        self.gate.set_property("drop", self.blocked or not self.active)

    def key(self):
        now = Gst.CLOCK_TIME_NONE
        self.encoder.get_static_pad("sink").send_event(
            GstVideo.video_event_new_downstream_force_key_unit(now, now, now, True, 0))

    def control(self, msg):
        if msg == "key":
            self.key()
        elif msg in ("play", "pause", "block", "resume"):
            if msg in ("play", "pause"):
                self.active = msg == "play"
            else:
                self.blocked = msg == "block"
            self.run_state()
            if msg == "play":
                self.key()
        else:
            new = json.loads(msg)
            old = self.options
            self.options = new
            if any(old[k] != new[k] for k in ("width", "height", "fps", "codec")):
                self.switch()
            else:
                self.encoder.set_property("bitrate", new["bitrate"] // 1000)
                self.key()

    def command(self, fd, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            return self.quit()
        try:
            data = os.read(fd, 4096)
            if not data:
                return self.quit()
            self.commands += data
            while b"\n" in self.commands:
                line, self.commands = self.commands.split(b"\n", 1)
                self.control(line.decode())
        except Exception as err:
            self.failed(err)
        return True

    def timeout(self):
        self.watchdog = None
        self.failed("sem quadros")

    def error(self, bus, message):
        if self.bus == bus:
            self.failed(message.parse_error())

    def failed(self, err):
        print("NVENC:", err, file=sys.stderr, flush=True)
        if self.gl and self.session:
            self.gl = False
            try:
                self.build()
                return
            except Exception as error:
                print(error, file=sys.stderr)
        self.quit(3)

    def teardown(self):
        if self.watchdog:
            GLib.source_remove(self.watchdog)
            self.watchdog = None
        if self.pipe:
            self.bus.remove_signal_watch()
            self.pipe.set_state(Gst.State.NULL)
            self.pipe = None
        if self.fd >= 0:
            os.close(self.fd)
            self.fd = -1

    def quit(self, code=2):
        self.code = code
        self.loop.quit()
        return False

    def run(self):
        self.commands = b""
        GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, self.command)
        signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, self.quit)
        try:
            self.start()
            self.loop.run()
        finally:
            self.teardown()
            if self.session:
                self.session.close()
        return self.code


if __name__ == "__main__":
    options = json.loads(sys.argv[1])
    if not all(available(n) for n in (ENCODERS[options["codec"]], "pipewiresrc", "appsink", "videorate")):
        sys.exit(3)
    sys.exit(Capture(options).run())
