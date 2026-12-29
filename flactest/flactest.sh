#!/bin/sh
# Runs the FLAC test once, before slot starts, if flactest-run is on the card.
# The flag goes first: if the test hangs or crashes, the next boot is a normal
# one.
SD="${1:-/mnt/SDCARD}"
[ -f "$SD/flactest-run" ] || exit 0
rm -f "$SD/flactest-run"
mkdir -p "$SD/Logs"
sync
/lib/ld-linux-armhf.so.3 "$SD/System/flactest" "$SD/Music/test" > "$SD/Logs/flactest.txt" 2>&1
echo "exit $?" >> "$SD/Logs/flactest.txt"
sync
exit 0
