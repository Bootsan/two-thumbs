#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Drives the vibration motor for the keyboard.

No option: reads "strength duration" lines (%, milliseconds) and vibrates once per line.
--status: tells whether the motor can be used.   --test STRENGTH DURATION: vibrates once.
--name:   gives the name of the motor, for the installer.
Answers with a word (ready, sent, no-motor, no-permission, error), a tab and a detail.
"""
import errno
import fcntl
import glob
import os
import select
import struct
import sys
import time

EV_KEY, EV_FF = 0x01, 0x15
FF_RUMBLE, FF_PERIODIC, FF_SINE = 0x50, 0x51, 0x5A
EVIOCSFF = 0x40304580  # _IOW('E', 0x80, struct ff_effect), 48 bytes on 64-bit systems
KNOWN_NAMES = ("haptic", "vibra", "aw86")


class Failure(Exception):
    def __init__(self, status, detail=""):
        super().__init__(f"{status}\t{detail}")


def bits(folder, name):
    try:
        with open(f"{folder}/capabilities/{name}", encoding="ascii") as f:
            parts = f.read().split()
    except OSError:
        return 0
    value = 0
    for part in parts:
        value = value << 64 | int(part, 16)
    return value


def find(root="/sys/class/input"):
    """Returns (node, name, capabilities) of the motor; a gamepad does not count."""
    found = []
    for path in sorted(glob.glob(f"{root}/event*")):
        folder = f"{path}/device"
        ff = bits(folder, "ff")
        if not ff & (1 << FF_RUMBLE | 1 << FF_PERIODIC) or bits(folder, "ev") >> EV_KEY & 1:
            continue
        try:
            with open(f"{folder}/name", encoding="utf-8", errors="replace") as f:
                name = f.read().strip()
        except OSError:
            continue
        known = any(word in name.lower() for word in KNOWN_NAMES)
        found.append((not known, f"/dev/input/{os.path.basename(path)}", name, ff))
    if not found:
        raise Failure("no-motor")
    return min(found)[1:]


class Motor:
    def __init__(self):
        node, self.name, self.ff = find()
        try:
            self.fd = os.open(node, os.O_RDWR | os.O_CLOEXEC | os.O_NONBLOCK)
        except PermissionError:
            raise Failure("no-permission", self.name) from None
        except OSError as error:
            raise Failure("error", f"{self.name}: {error.strerror}") from None
        self.effect = -1
        self.setting = None

    def _event(self, code, value):
        os.write(self.fd, struct.pack("@llHHi", 0, 0, EV_FF, code, value))

    def _upload(self, kind, body, duration):
        effect = bytearray(struct.pack("@HhHHHHH", kind, self.effect, 0, 0, 0, duration, 0).ljust(16, b"\0")
                           + body.ljust(32, b"\0"))
        fcntl.ioctl(self.fd, EVIOCSFF, effect)
        self.effect = struct.unpack_from("@h", effect, 2)[0]

    def set(self, strength, duration):
        if self.setting == (strength, duration):
            return
        if self.ff >> FF_RUMBLE & 1:
            level = 0xFFFF * strength // 100
            self._upload(FF_RUMBLE, struct.pack("@HH", level, level), duration)
        else:
            self._upload(FF_PERIODIC, struct.pack("@HHh", FF_SINE, 6, 0x7FFF * strength // 100), duration)
        self.setting = (strength, duration)

    def play(self):
        self._event(self.effect, 1)

    def stop(self):
        self._event(self.effect, 0)

    def close(self):
        os.close(self.fd)


def read_order(line):
    strength, duration = (int(word) for word in line.split())
    return max(1, min(strength, 100)), max(1, min(duration, 200))


def vibrate(motor, order):
    """Vibrates; the motor may have changed after a suspend, so it is opened again once."""
    for last in (False, True):
        try:
            motor.set(*order)
            motor.play()
            return motor
        except OSError as error:
            if last:
                raise Failure("error", f"{motor.name}: {error.strerror}") from None
            motor.close()
            motor = Motor()
    return motor


def serve():
    motor = Motor()
    end = None  # not every driver stops the vibration by itself
    rest = b""
    while True:
        wait = None if end is None else max(0, end - time.monotonic())
        if not select.select([0], [], [], wait)[0]:
            motor.stop()
            end = None
            continue
        data = os.read(0, 4096)
        if not data:
            break
        *lines, rest = (rest + data).split(b"\n")
        if lines:
            # Several late orders: one vibration is enough.
            order = read_order(lines[-1])
            motor = vibrate(motor, order)
            end = time.monotonic() + order[1] / 1000
    if end is not None:
        motor.stop()


def main(args):
    try:
        if args[:1] == ["--name"]:
            print(find()[1])
        elif args[:1] == ["--status"]:
            print(f"ready\t{Motor().name}")
        elif args[:1] == ["--test"]:
            order = read_order(" ".join(args[1:3]))
            motor = vibrate(Motor(), order)
            time.sleep(order[1] / 1000)
            motor.stop()
            print(f"sent\t{motor.name}")
        else:
            serve()
    except Failure as failure:
        print(failure)
        return 3
    except OSError as error:
        print(f"error\t{error.strerror or errno.errorcode.get(error.errno, '')}")
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
