#!/usr/bin/env bash
# An LGPL FFmpeg for PyAV, with only what the voice server uses: AAC in MP4.
#
# PyAV's published wheels carry an FFmpeg built with x264 and x265, which are GPL. The image
# and CI build FFmpeg with this script and PyAV from source against it
# (`uv sync --no-binary-package av`). Without --enable-gpl and --enable-nonfree, and with
# nothing picked up from the system, FFmpeg is LGPL 2.1.
#
# Usage: build-ffmpeg.sh <prefix>
set -euo pipefail

prefix=${1:?usage: build-ffmpeg.sh <prefix>}
version=9.0.2
sha256=8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e

# A prefix restored from a cache is already built.
if [ -f "$prefix/lib/pkgconfig/libavcodec.pc" ]; then
	echo "FFmpeg already built in $prefix"
	exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" -o "$work/ffmpeg.tar.xz"
echo "$sha256  $work/ffmpeg.tar.xz" | sha256sum -c -
tar -xJf "$work/ffmpeg.tar.xz" -C "$work"
cd "$work/ffmpeg-$version"

# PyAV converts sample formats through a filter graph, hence the filters. The decoder and
# demuxer let the tests read the audio back. No assembler: AAC for speech is quick without.
./configure \
	--prefix="$prefix" \
	--enable-shared \
	--disable-static \
	--disable-programs \
	--disable-doc \
	--disable-autodetect \
	--disable-network \
	--disable-x86asm \
	--disable-everything \
	--enable-encoder=aac \
	--enable-decoder=aac \
	--enable-muxer=mp4 \
	--enable-demuxer=mov \
	--enable-parser=aac \
	--enable-protocol=file \
	--enable-filter=abuffer,abuffersink,aformat,anull,aresample >/dev/null
make -j"$(nproc)" >/dev/null
make install >/dev/null
